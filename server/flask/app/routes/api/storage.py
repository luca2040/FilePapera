"""Everything that deals with where and how files are stored on disk"""

import hashlib
import os
import uuid
import zipstream
from contextlib import contextmanager, suppress
from typing import BinaryIO, Iterable, Iterator, Optional
from flask import current_app

from app.utils.filenames import decode_name, encode_name
from .errors import ApiError

READ_SIZE = 256 * 1024
MAX_NAME_LENGTH = 255  # Limit of the filesystem, for encoded names

# Encoded names never start with a dot, so these can't collide with a file of the user
TMP_PREFIX = ".upload-"

MAC_METADATA_SIGNATURE = b"\x00\x05\x16\x07"


def split_path(path: str) -> list[str]:
    return [part for part in path.replace("\\", "/").split("/") if part]


def get_disk_path(path: str, allow_root: bool = False) -> str:
    """Converts a path sent by the client to where it is stored on disk.
    Any path used on disk has to come from here."""
    parts = split_path(path)

    if not parts and not allow_root:
        raise ApiError("Invalid path", type=1)
    if "." in parts or ".." in parts:
        raise ApiError("Invalid path", type=1)

    try:
        encoded_parts = [encode_name(part) for part in parts]
    except UnicodeEncodeError:
        raise ApiError("Invalid path", type=1)

    if any(len(part) > MAX_NAME_LENGTH for part in encoded_parts):
        raise ApiError("The name is too long", type=1)

    return os.path.join(current_app.config["UPLOAD_FOLDER"], *encoded_parts)


def is_mac_metadata(name: str) -> bool:
    """Finder saves tags and other details of "name" in a file called "._name", and how a
    folder is shown in ".DS_Store". It never shows them."""
    return name == ".DS_Store" or name.startswith("._")


def find_mac_metadata(path: str) -> Optional[str]:
    """Where the "._name" file of an element is on disk, if it has one"""
    *folders, name = split_path(path)
    try:
        disk_path = get_disk_path("/".join([*folders, f"._{name}"]))
        with open(disk_path, "rb") as file:
            signature = file.read(len(MAC_METADATA_SIGNATURE))
    except (ApiError, OSError):  # Also if the name is too long with the prefix
        return None

    # It could also be a file of the user with such a name, that must not be lost. Finder
    # creates its files empty, and then writes them
    return disk_path if signature in (MAC_METADATA_SIGNATURE, b"") else None


def list_folder(
    path: str, with_mac_metadata: bool = True
) -> list[tuple[str, os.DirEntry, os.stat_result]]:
    """Returns the name, entry and stats of the elements of a folder on disk"""
    elements = []

    for entry in os.scandir(path):
        # Skip files that are not from the user, or that were deleted in the meantime
        with suppress(ValueError, FileNotFoundError):
            name = decode_name(entry.name)
            if with_mac_metadata or not (is_mac_metadata(name) and entry.is_file()):
                elements.append((name, entry, entry.stat()))

    return elements


def find_missing_elements(
    path: str, files: set[str], folders: set[str]
) -> Iterator[tuple[str, bool]]:
    """Compares a folder on the server with another one, given as the places on disk where
    its files and folders would be. Gives the path of what only the server has, and if it's
    a file. The content of a missing folder is not listed."""
    for name, entry, _ in list_folder(get_disk_path(path)):
        entry_path = f"{path}/{name}"
        if entry.is_file():
            if entry.path not in files:
                yield entry_path, True
        elif entry.path in folders:
            yield from find_missing_elements(entry_path, files, folders)
        else:
            yield entry_path, False


def get_storage_size() -> tuple[int, int]:
    """
    Returns:
        int: Max size in bytes
        int: Used storage in bytes
    """
    used_size = 0

    for root, _, files in os.walk(current_app.config["UPLOAD_FOLDER"]):
        for file in files:
            with suppress(FileNotFoundError):
                used_size += os.path.getsize(os.path.join(root, file))

    return current_app.config["MAX_STORAGE"], used_size


def check_free_space(size: int) -> None:
    max_size, used_size = get_storage_size()
    if size > max_size - used_size:
        raise ApiError("Insufficient storage", 507)


@contextmanager
def temporary_path(target: str) -> Iterator[str]:
    """Where to write a file before moving it to target with os.replace. A file that
    is being replaced is then never damaged by a failed upload."""
    if os.path.isdir(target):
        raise ApiError("A folder with this name already exists", 409)

    folder = os.path.dirname(target)
    try:
        os.makedirs(folder, exist_ok=True)
    except (FileExistsError, NotADirectoryError):
        raise ApiError("A file with the name of the folder already exists", 409)

    tmp_path = os.path.join(folder, f"{TMP_PREFIX}{uuid.uuid4().hex}.tmp")
    try:
        yield tmp_path
    finally:
        with suppress(FileNotFoundError):
            os.remove(tmp_path)


def remove_temporary_files() -> None:
    """Removes what is left of the uploads that were interrupted by a server stop.
    To be used only before the server starts to accept requests."""
    for root, _, files in os.walk(current_app.config["UPLOAD_FOLDER"]):
        for file in files:
            if file.startswith(TMP_PREFIX):
                os.remove(os.path.join(root, file))


def read_blocks(file: BinaryIO) -> Iterator[bytes]:
    while block := file.read(READ_SIZE):
        yield block


def write_blocks(path: str, blocks: Iterable[bytes]) -> str:
    """Returns the SHA-256 of what was written"""
    sha256_hash = hashlib.sha256()

    with open(path, "wb") as f:
        for block in blocks:
            f.write(block)
            sha256_hash.update(block)

    return sha256_hash.hexdigest()


def check_hash_format(expected_hash: Optional[str]) -> None:
    if expected_hash and len(expected_hash) != 64:
        raise ApiError("Invalid hash format")


def zip_folder(path: str) -> zipstream.ZipStream:
    """Creates the zip while it is being sent, without saving it. The files are not
    compressed: this way the size is known from the start, and the browser can show the
    progress and notice if a part is missing."""
    archive = zipstream.ZipStream(sized=True)
    _add_to_zip(archive, path)
    return archive


def _add_to_zip(archive: zipstream.ZipStream, path: str, zip_path: str = "") -> None:
    for name, entry, _ in list_folder(path, with_mac_metadata=False):
        # Files can be deleted in the meantime
        with suppress(FileNotFoundError):
            if entry.is_dir():
                archive.mkdir(zip_path + name)
                _add_to_zip(archive, entry.path, f"{zip_path}{name}/")
            else:
                archive.add_path(entry.path, zip_path + name)
