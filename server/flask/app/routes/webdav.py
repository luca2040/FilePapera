"""The WebDAV server, that lets the computer open the uploaded files like a disk. The
protocol is handled by WsgiDAV: this tells it how the files are stored, and who can log in."""

import base64
import binascii
import hmac
import os
import secrets
import shutil
import tempfile
import threading
import time
from contextlib import contextmanager
from typing import Iterable, Iterator, Optional

from werkzeug.wsgi import get_input_stream
from wsgidav.dav_error import HTTP_BAD_REQUEST, HTTP_FORBIDDEN, DAVError
from wsgidav.error_printer import ErrorPrinter
from wsgidav.fs_dav_provider import FileResource, FilesystemProvider, FolderResource
from wsgidav.lock_man.lock_manager import (
    generate_lock_token,
    is_lock_expired,
    normalize_lock_root,
)
from wsgidav.request_resolver import RequestResolver
from wsgidav.util import is_child_uri
from wsgidav.wsgidav_app import WsgiDAVApp

from app.utils.shared_state import SharedState
from .api import links
from .api.errors import ApiError
from .api.storage import (
    READ_SIZE,
    get_disk_path,
    get_storage_size,
    list_folder,
    read_blocks,
    temporary_path,
    write_blocks,
)
from .auth.auth_utils import check_credentials

MOUNT_PATH = "/dav"

RESPONSE_HEADERS = [
    # See without_buffering()
    ("X-Accel-Buffering", "no"),
    # An uploaded html page opened directly in the browser would run as part of this site
    ("Content-Disposition", "attachment"),
    ("X-Content-Type-Options", "nosniff"),
]


@contextmanager
def _converted_errors() -> Iterator[None]:
    try:
        yield
    except ApiError as error:
        raise DAVError(error.status, error.message)


# ---------------------------------------------------------------------------
# Files
# ---------------------------------------------------------------------------


class Storage:
    """The space on the server. It's calculated only once for each request, because it has
    to read the size of every file"""

    def __init__(self):
        self.max_size, self.used_size = get_storage_size()

    @classmethod
    def of_request(cls, environ: dict) -> "Storage":
        if "filepapera.storage" not in environ:
            environ["filepapera.storage"] = cls()
        return environ["filepapera.storage"]

    @property
    def free_size(self) -> int:
        return max(0, self.max_size - self.used_size)

    def add(self, size: int) -> None:
        if size > self.free_size:
            raise ApiError("Insufficient storage", 507)
        self.used_size += size


class FileWriter:
    """Receives the content of a file from WsgiDAV"""

    def __init__(self, target: str, storage: Storage, expected_size: Optional[int]):
        self._target = target
        self._storage = storage
        self._expected_size = expected_size

    def writelines(self, blocks: Iterable[bytes]) -> None:
        with _converted_errors(), temporary_path(self._target) as tmp_path:
            if self._expected_size is not None:
                # Better to fail now than after writing the whole file
                self._storage.add(self._expected_size)
                write_blocks(tmp_path, blocks)
                if os.path.getsize(tmp_path) != self._expected_size:
                    raise ApiError("The file was not received completely")
            else:
                write_blocks(tmp_path, self._count(blocks))
            os.replace(tmp_path, self._target)

    def _count(self, blocks: Iterable[bytes]) -> Iterator[bytes]:
        for block in blocks:
            self._storage.add(len(block))
            yield block

    def close(self) -> None:
        pass


class StoredFile(FileResource):
    # Set when it's created by the current request
    is_new = False

    def __init__(self, path, environ, file_path):
        super().__init__(path, environ, file_path)
        self.name = path.rpartition("/")[2]

    def begin_write(self, *, content_type=None):
        size = self.environ.get("CONTENT_LENGTH")
        storage = Storage.of_request(self.environ)
        storage.used_size -= self.get_content_length()  # It's going to be replaced
        return FileWriter(self._file_path, storage, int(size) if size else None)

    def end_write(self, *, with_errors):
        if with_errors and self.is_new:
            os.remove(self._file_path)

    def delete(self):
        super().delete()
        links.on_path_deleted(self.path)

    def copy_move_single(self, dest_path, *, is_move):
        target = self.provider._loc_to_file_path(dest_path, self.environ)
        with _converted_errors(), temporary_path(target) as tmp_path:
            Storage.of_request(self.environ).add(self.get_content_length())
            with open(self._file_path, "rb") as file:
                write_blocks(tmp_path, read_blocks(file))
            shutil.copystat(self._file_path, tmp_path)
            os.replace(tmp_path, target)

    def move_recursive(self, dest_path):
        super().move_recursive(dest_path)
        links.on_path_moved(self.path, dest_path)


class StoredFolder(FolderResource):
    def __init__(self, path, environ, file_path):
        super().__init__(path, environ, file_path)
        self.name = path.rstrip("/").rpartition("/")[2]

    def get_used_bytes(self):
        return Storage.of_request(self.environ).used_size

    def get_available_bytes(self):
        return Storage.of_request(self.environ).free_size

    def get_member_names(self):
        return [name for name, _, _ in list_folder(self._file_path)]

    def get_member_list(self):
        members = [self.get_member(name) for name in self.get_member_names()]
        return [member for member in members if member]  # Without the ones just deleted

    def create_empty_resource(self, name):
        file = super().create_empty_resource(name)
        file.is_new = True
        return file

    def support_recursive_delete(self):
        return True

    def delete(self):
        if self.path.strip("/") == "":
            raise DAVError(HTTP_FORBIDDEN)
        super().delete()
        links.on_path_deleted(self.path)

    def move_recursive(self, dest_path):
        super().move_recursive(dest_path)
        links.on_path_moved(self.path, dest_path)


class StorageProvider(FilesystemProvider):
    """Finds the files on disk, where their names are encoded"""

    def _loc_to_file_path(self, path, environ=None):
        # For the rest of the server it separates folders, like in the paths of Windows
        if "\\" in path:
            raise DAVError(HTTP_BAD_REQUEST, "Names can't contain a backslash")
        with _converted_errors():
            return get_disk_path(path, allow_root=True)

    def get_resource_inst(self, path, environ):
        if path is None:  # The parent of the main folder
            return None
        disk_path = self._loc_to_file_path(path)
        try:
            is_folder = os.path.isdir(disk_path)
            return (StoredFolder if is_folder else StoredFile)(path, environ, disk_path)
        except (FileNotFoundError, NotADirectoryError):
            return None


# ---------------------------------------------------------------------------
# Locks
# ---------------------------------------------------------------------------


class LockStorage:
    """The files locked by the programs that are changing them. Finder can't write without
    locks. The ones of WsgiDAV are in the memory of one process, and the server has more"""

    MAX_TIMEOUT = 24 * 60 * 60

    def __init__(self, path: str):
        self._state = SharedState(path)

    def open(self):
        pass

    def close(self):
        pass

    def cleanup(self):
        with self._state.update() as locks:
            self._remove_expired(locks)

    def clear(self):
        with self._state.update() as locks:
            locks.clear()

    def get(self, token):
        lock = self._state.read().get(token)
        return self._decode(lock) if lock and not is_lock_expired(lock) else None

    def create(self, path, lock):
        lock["root"] = normalize_lock_root(path)
        lock["token"] = generate_lock_token()
        self._set_timeout(lock, lock["timeout"])

        with self._state.update() as locks:
            self._remove_expired(locks)
            locks[lock["token"]] = {**lock, "owner": lock["owner"].decode("utf-8")}
        return lock

    def refresh(self, token, *, timeout):
        with self._state.update() as locks:
            self._set_timeout(locks[token], timeout)
            return self._decode(locks[token])

    def delete(self, token):
        with self._state.update() as locks:
            return locks.pop(token, None) is not None

    def get_lock_list(self, path, *, include_root, include_children, token_only):
        path = normalize_lock_root(path)
        found = [
            self._decode(lock)
            for lock in self._state.read().values()
            if not is_lock_expired(lock)
            and (
                (include_root and lock["root"] == path)
                or (include_children and is_child_uri(path, lock["root"]))
            )
        ]
        return [lock["token"] for lock in found] if token_only else found

    def _set_timeout(self, lock, timeout):
        is_valid = timeout is not None and 0 <= timeout <= self.MAX_TIMEOUT
        lock["timeout"] = timeout if is_valid else self.MAX_TIMEOUT
        lock["expire"] = time.time() + lock["timeout"]

    @staticmethod
    def _decode(lock):
        return {**lock, "owner": lock["owner"].encode("utf-8")}

    @staticmethod
    def _remove_expired(locks):
        for token in [t for t, lock in locks.items() if is_lock_expired(lock)]:
            del locks[token]


# ---------------------------------------------------------------------------
# Login
# ---------------------------------------------------------------------------


class Login:
    """Checks the credentials, which are sent with every request"""

    MAX_FAILURES = 10
    FAILURES_SECONDS = 60

    def __init__(self):
        self._lock = threading.Lock()
        self._failures: dict[str, list[float]] = {}
        # Checking a password is slow on purpose, so the right one is remembered, in a form
        # that is useless outside of this process
        self._key = secrets.token_bytes(32)
        self._valid_digest = b""

    def get_error(self, environ: dict) -> Optional[str]:
        """Returns the status of the response if the user can't log in"""
        credentials = self._read_header(environ.get("HTTP_AUTHORIZATION", ""))
        if credentials is None:
            return "401 Unauthorized"
        if self._is_remembered(credentials):
            return None

        # One at a time, or many attempts could start before the first one fails
        with self._lock:
            if self._is_remembered(credentials):
                return None

            failures = self._get_recent_failures(environ.get("REMOTE_ADDR", ""))
            if len(failures) >= self.MAX_FAILURES:
                return "429 Too Many Requests"
            if not check_credentials(*credentials):
                failures.append(time.monotonic())
                return "401 Unauthorized"

            self._valid_digest = self._digest(credentials)
            return None

    @staticmethod
    def _read_header(header: str) -> Optional[tuple[str, str]]:
        method, _, value = header.partition(" ")
        if method.lower() != "basic":
            return None
        try:
            decoded = base64.b64decode(value, validate=True).decode("utf-8")
        except (binascii.Error, ValueError):
            return None
        username, separator, password = decoded.partition(":")
        return (username, password) if separator else None

    def _digest(self, credentials: tuple[str, str]) -> bytes:
        return hmac.digest(self._key, "\0".join(credentials).encode("utf-8"), "sha256")

    def _is_remembered(self, credentials: tuple[str, str]) -> bool:
        return hmac.compare_digest(self._digest(credentials), self._valid_digest)

    def _get_recent_failures(self, client: str) -> list[float]:
        start = time.monotonic() - self.FAILURES_SECONDS
        self._failures = {
            address: recent
            for address, times in self._failures.items()
            if (recent := [moment for moment in times if moment > start])
        }
        return self._failures.setdefault(client, [])


def _send_login_error(status: str, start_response) -> list[bytes]:
    headers = [("Content-Type", "text/plain"), ("Content-Length", "0")]
    if status.startswith("401"):
        headers.append(("WWW-Authenticate", 'Basic realm="FilePapera", charset="UTF-8"'))
    else:
        headers.append(("Retry-After", str(Login.FAILURES_SECONDS)))
    start_response(status, headers)
    return [b""]


# ---------------------------------------------------------------------------


def _run_in_context(app, blocks: Iterator[bytes]) -> Iterator[bytes]:
    """The app context can't remain open while a block is being sent"""
    try:
        while True:
            with app.app_context():
                block = next(blocks, None)
            if block is None:
                return
            yield block
    finally:
        blocks.close()


def add_webdav(app) -> None:
    """Makes the app answer to the requests under MOUNT_PATH with the WebDAV server"""
    provider = StorageProvider(app.config["UPLOAD_FOLDER"], fs_opts={})
    locks_path = os.path.join(tempfile.gettempdir(), "filepapera-webdav-locks.json")
    dav_app = WsgiDAVApp(
        {
            "provider_mapping": {"/": provider},
            "mount_path": MOUNT_PATH,
            "middleware_stack": [ErrorPrinter, RequestResolver],
            "http_authenticator": {"accept_basic": False},  # The login is checked below
            "lock_storage": LockStorage(locks_path),
            "block_size": READ_SIZE,
            # The date of the files copied from a computer is kept
            "mutable_live_props": ["{DAV:}getlastmodified"],
            "hotfixes": {"emulate_win32_lastmod": True},
            "suppress_version_info": True,
            "logging": {"enable": True},
            "verbose": 1,  # Only the errors
        }
    )
    login = Login()
    flask_app = app.wsgi_app

    def answer(environ, start_response):
        path = environ.get("PATH_INFO", "")
        if path != MOUNT_PATH and not path.startswith(MOUNT_PATH + "/"):
            return flask_app(environ, start_response)
        return answer_webdav(environ, start_response)

    def answer_webdav(environ, start_response):
        with app.app_context():
            error = login.get_error(environ)
        if error:
            return _send_login_error(error, start_response)

        environ["SCRIPT_NAME"] = environ.get("SCRIPT_NAME", "") + MOUNT_PATH
        environ["PATH_INFO"] = environ["PATH_INFO"][len(MOUNT_PATH) :] or "/"
        environ["wsgidav.auth.user_name"] = app.config["USERNAME"]
        # WsgiDAV reads until the end, but the stream of the development server doesn't end
        # with the request, and would wait until the client closes the connection
        if environ.get("CONTENT_LENGTH"):
            # nginx receives the whole of a chunked request, like the ones of Finder, and then
            # gives its size. With this header the size would be ignored, and nothing read
            environ.pop("HTTP_TRANSFER_ENCODING", None)
        environ["wsgi.input"] = get_input_stream(environ)

        def start(status, headers, exc_info=None):
            return start_response(status, headers + RESPONSE_HEADERS, exc_info)

        return _run_in_context(app, dav_app(environ, start))

    app.wsgi_app = answer
