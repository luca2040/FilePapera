import os
import re
import json
import hashlib
import uuid
import time
import shutil
import threading
import fcntl
from pathlib import Path
from typing import Optional
from flask import current_app
from urllib.parse import unquote_plus
from contextlib import contextmanager
from functools import wraps

from .api_utils import check_valid_path

PARTIAL_DIR_NAME = ".partial"
CHUNK_SIZE_DEFAULT = 5 * 1024 * 1024
PARTIAL_TTL_SECONDS = 24 * 60 * 60
UPLOAD_ID_PATTERN = re.compile(r"[0-9a-f]{16}")


class UploadNotFound(Exception):
    """The upload never existed, expired or was cancelled."""


def _not_found_as_404(f):
    @wraps(f)
    def decorated_func(*args, **kwargs):
        try:
            return f(*args, **kwargs)
        except UploadNotFound:
            return {"error": "Upload not found"}, 404

    return decorated_func


def _partial_root() -> Path:
    return Path(current_app.config["UPLOAD_FOLDER"]) / PARTIAL_DIR_NAME


def _upload_dir(upload_id: str) -> Path:
    # The id comes from the client and becomes part of a path
    if not isinstance(upload_id, str) or not UPLOAD_ID_PATTERN.fullmatch(upload_id):
        raise UploadNotFound()
    return _partial_root() / upload_id


def _metadata_path(upload_id: str) -> Path:
    return _upload_dir(upload_id) / "metadata.json"


def _chunk_path(upload_id: str, chunk_index: int) -> Path:
    return _upload_dir(upload_id) / f"chunk_{chunk_index:06d}"


def _load_metadata(upload_id: str) -> dict:
    path = _metadata_path(upload_id)
    if not path.exists():
        raise UploadNotFound()
    with open(path, "r") as f:
        return json.load(f)


def _save_metadata(upload_id: str, meta: dict, sync: bool = False) -> None:
    path = _metadata_path(upload_id)
    tmp_path = path.with_suffix(f".tmp.{os.getpid()}.{threading.get_ident()}")
    with open(tmp_path, "w") as f:
        json.dump(meta, f)
        if sync:
            f.flush()
            os.fsync(f.fileno())
    os.replace(tmp_path, path)  # atomic on POSIX


@contextmanager
def _get_lock(upload_id: str):
    # Never creates the folder, or requests arriving after a cancel would bring
    # it back
    try:
        lock_file = open(_upload_dir(upload_id) / ".lock", "w")
    except FileNotFoundError:
        raise UploadNotFound()
    with lock_file as f:
        fcntl.flock(f, fcntl.LOCK_EX)  # blocks until acquired, released on close
        try:
            yield
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def initiate_upload(
    filename: str,
    total_size: int,
    target_path: str,
    expected_hash: Optional[str] = None,
    chunk_size: int = CHUNK_SIZE_DEFAULT,
) -> dict:
    upload_id = uuid.uuid4().hex[:16]
    total_chunks = (total_size + chunk_size - 1) // chunk_size

    meta = {
        "upload_id": upload_id,
        "filename": filename,
        "total_size": total_size,
        "target_path": target_path,
        "expected_hash": expected_hash,
        "chunk_size": chunk_size,
        "total_chunks": total_chunks,
        "uploaded_chunks": [],
        "status": "in_progress",
        "created_at": time.time(),
        "updated_at": time.time(),
    }

    _upload_dir(upload_id).mkdir(parents=True)
    with _get_lock(upload_id):
        _save_metadata(upload_id, meta)

    return {
        "upload_id": upload_id,
        "chunk_size": chunk_size,
        "total_chunks": total_chunks,
    }


@_not_found_as_404
def upload_chunk(upload_id: str, chunk_index: int, data: bytes) -> tuple[dict, int]:
    with _get_lock(upload_id):
        meta = _load_metadata(upload_id)

    if meta["status"] != "in_progress":
        return {"error": f"Upload status is {meta['status']}"}, 400
    if chunk_index < 0 or chunk_index >= meta["total_chunks"]:
        return {"error": "Invalid chunk index"}, 400
    if chunk_index in meta["uploaded_chunks"]:
        return {"chunk_index": chunk_index, "status": "already_uploaded"}, 200

    expected_len = meta["chunk_size"]
    if chunk_index == meta["total_chunks"] - 1:
        expected_len = meta["total_size"] - chunk_index * meta["chunk_size"]
    if len(data) != expected_len:
        return {
            "error": f"Chunk size mismatch: expected {expected_len}, got {len(data)}"
        }, 400

    # The client may resend a chunk while its first copy is still being handled, so
    # each copy goes to its own file and the chunk is only counted once
    chunk_path = _chunk_path(upload_id, chunk_index)
    tmp_path = chunk_path.with_suffix(f".tmp.{uuid.uuid4().hex}")
    try:
        with open(tmp_path, "wb") as f:
            f.write(data)
        os.replace(tmp_path, chunk_path)
    except FileNotFoundError:
        raise UploadNotFound()

    with _get_lock(upload_id):
        meta = _load_metadata(upload_id)
        if chunk_index not in meta["uploaded_chunks"]:
            meta["uploaded_chunks"].append(chunk_index)
            meta["uploaded_chunks"].sort()
        meta["updated_at"] = time.time()
        _save_metadata(upload_id, meta)

    return {"chunk_index": chunk_index, "status": "uploaded"}, 200


@_not_found_as_404
def get_upload_status(upload_id: str) -> tuple[dict, int]:
    with _get_lock(upload_id):
        meta = _load_metadata(upload_id)

    return {
        "upload_id": upload_id,
        "filename": meta["filename"],
        "total_size": meta["total_size"],
        "total_chunks": meta["total_chunks"],
        "uploaded_chunks": meta["uploaded_chunks"],
        "final_hash": meta.get("final_hash", ""),  # this may not exist. get is safer
        "error": meta.get("error", ""),  # same as before
        "missing_chunks": [
            i for i in range(meta["total_chunks"]) if i not in meta["uploaded_chunks"]
        ],
        "status": meta["status"],
        "progress": len(meta["uploaded_chunks"]) / meta["total_chunks"] * 100,
    }, 200


@_not_found_as_404
def upload_complete_route_handler(upload_id: str) -> tuple[dict, int]:
    """Validates and kicks off the merge in the background. Returns immediately."""

    # One lock for check and update, so that concurrent completes start one merge
    with _get_lock(upload_id):
        meta = _load_metadata(upload_id)

        if meta["status"] == "merging":
            return {"message": "Merge already in progress"}, 202
        if meta["status"] == "completed":
            return {
                "message": "Upload completed",
                "sha256": meta.get("final_hash"),
            }, 200
        if meta["status"] != "in_progress":
            return {"error": f"Upload status is {meta['status']}"}, 400
        if len(meta["uploaded_chunks"]) != meta["total_chunks"]:
            missing = [
                i
                for i in range(meta["total_chunks"])
                if i not in meta["uploaded_chunks"]
            ]
            return {"error": "Missing chunks", "missing_chunks": missing}, 400

        meta["status"] = "merging"
        meta["updated_at"] = time.time()
        _save_metadata(upload_id, meta, sync=True)

    # Capture the real Flask app object (not the proxy) to build a context in the thread
    app = current_app._get_current_object()
    thread = threading.Thread(
        target=_merge_upload_worker, args=(app, upload_id), daemon=True
    )
    thread.start()

    return {"message": "Merge started", "status": "merging"}, 202


def _merge_upload_worker(app, upload_id: str) -> None:
    """Runs in a background thread. Needs its own app context for current_app.config."""
    with app.app_context():
        try:
            with _get_lock(upload_id):
                meta = _load_metadata(upload_id)

            enc = current_app.config["FILENAME_ENCODER"]
            target_path = unquote_plus(meta["target_path"]).lstrip("/")
            full_target = os.path.join(
                current_app.config["UPLOAD_FOLDER"], target_path, meta["filename"]
            )
            full_target = enc.encode(full_target)

            if check_valid_path(full_target):
                _cleanup_upload_chunks(upload_id)
                _set_merge_error(upload_id, "Invalid path")
                return

            target_dir = os.path.dirname(full_target)
            os.makedirs(target_dir, exist_ok=True)

            # Write to a temp file IN THE SAME DIRECTORY as the target, so the final
            # os.replace() is a same-filesystem atomic rename (no partial-file window).
            tmp_target = os.path.join(
                target_dir, f".upload-{upload_id}-{uuid.uuid4().hex}.tmp"
            )

            sha256_hash = hashlib.sha256()
            try:
                with open(tmp_target, "wb") as out:
                    for i in range(meta["total_chunks"]):
                        chunk_file = _chunk_path(upload_id, i)
                        with open(chunk_file, "rb") as f:
                            while chunk := f.read(262144):
                                out.write(chunk)
                                sha256_hash.update(chunk)

                received_hash = sha256_hash.hexdigest()
                if meta["expected_hash"] and meta["expected_hash"] != received_hash:
                    os.remove(tmp_target)
                    _cleanup_upload_chunks(upload_id)
                    _set_merge_error(
                        upload_id,
                        "Hash mismatch",
                        expected=meta["expected_hash"],
                        got=received_hash,
                    )
                    return

                # Loading the metadata fails if the upload was cancelled during the
                # merge. Holding the lock means it can't be cancelled past this point.
                with _get_lock(upload_id):
                    meta = _load_metadata(upload_id)

                    # Atomic — other processes/UIs either see nothing, or the complete
                    # file. Never a partially-written one.
                    os.replace(tmp_target, full_target)

                    meta["status"] = "completed"
                    meta["final_hash"] = received_hash
                    meta["updated_at"] = time.time()
                    _save_metadata(upload_id, meta, sync=True)

            except Exception:
                if os.path.exists(tmp_target):
                    os.remove(tmp_target)
                raise

            _cleanup_upload_chunks(upload_id)

        except Exception as e:
            _set_merge_error(upload_id, f"Merge failed: {e}")


def _set_merge_error(upload_id: str, error: str, **extra) -> None:
    try:
        with _get_lock(upload_id):
            meta = _load_metadata(upload_id)
            meta["status"] = "error"
            meta["error"] = error
            meta["error_details"] = extra
            meta["updated_at"] = time.time()
            _save_metadata(upload_id, meta, sync=True)
    except UploadNotFound:
        pass  # Cancelled during the merge, there is nobody left to tell


@_not_found_as_404
def cancel_upload(upload_id: str) -> tuple[dict, int]:
    with _get_lock(upload_id):
        _load_metadata(upload_id)
        _cleanup_upload(upload_id)
    return {"message": "Upload cancelled"}, 200


def _cleanup_upload(upload_id: str) -> None:
    upload_dir = _upload_dir(upload_id)
    if upload_dir.exists():
        shutil.rmtree(upload_dir, ignore_errors=True)


def _cleanup_upload_chunks(upload_id: str) -> None:
    upload_dir = _upload_dir(upload_id)
    if not upload_dir.exists():
        return
    for entry in upload_dir.iterdir():
        if entry.name in ("metadata.json", ".lock"):
            continue
        try:
            if entry.is_file():
                entry.unlink()
        except OSError:
            pass


def cleanup_expired_uploads() -> int:
    root = _partial_root()
    if not root.exists():
        return 0
    now = time.time()
    cleaned = 0
    for entry in root.iterdir():
        if not entry.is_dir():
            continue
        meta_path = entry / "metadata.json"
        if not meta_path.exists():
            shutil.rmtree(entry, ignore_errors=True)
            cleaned += 1
            continue
        try:
            with open(meta_path, "r") as f:
                meta = json.load(f)
            if now - meta.get("updated_at", 0) > PARTIAL_TTL_SECONDS:
                shutil.rmtree(entry, ignore_errors=True)
                cleaned += 1
        except (json.JSONDecodeError, OSError):
            shutil.rmtree(entry, ignore_errors=True)
            cleaned += 1
    return cleaned
