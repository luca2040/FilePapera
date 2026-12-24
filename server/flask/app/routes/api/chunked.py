"""Uploads of large files, sent in many requests. Their state is on disk, in a folder for
each upload, because it's shared between the processes of the server."""

import fcntl
import json
import os
import re
import shutil
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator
from flask import current_app

from ...utils.shared_state import read_json
from .errors import ApiError
from .storage import get_disk_path, read_blocks, temporary_path, write_blocks

PARTIAL_DIR_NAME = ".partial"
CHUNK_SIZE_DEFAULT = 5 * 1024 * 1024
PARTIAL_TTL_SECONDS = 24 * 60 * 60
UPLOAD_ID_PATTERN = re.compile(r"[0-9a-f]{16}")


class UploadNotFound(ApiError):
    """The upload never existed, expired or was cancelled"""

    def __init__(self):
        super().__init__("Upload not found", 404)


# ---------------------------------------------------------------------------
# State on disk
# ---------------------------------------------------------------------------


def _partial_root() -> Path:
    return Path(current_app.config["UPLOAD_FOLDER"]) / PARTIAL_DIR_NAME


def _upload_dir(upload_id: str) -> Path:
    # The id comes from the client and becomes part of a path
    if not UPLOAD_ID_PATTERN.fullmatch(upload_id):
        raise UploadNotFound()
    return _partial_root() / upload_id


def _metadata_path(upload_id: str) -> Path:
    return _upload_dir(upload_id) / "metadata.json"


def _chunk_path(upload_id: str, chunk_index: int) -> Path:
    return _upload_dir(upload_id) / f"chunk_{chunk_index:06d}"


def _lock_path(upload_id: str) -> Path:
    return _upload_dir(upload_id) / ".lock"


def _load_metadata(upload_id: str) -> dict:
    try:
        return read_json(_metadata_path(upload_id))
    except FileNotFoundError:
        raise UploadNotFound()


def _save_metadata(upload_id: str, meta: dict) -> None:
    meta["updated_at"] = time.time()

    path = _metadata_path(upload_id)
    tmp_path = path.with_suffix(".tmp")
    tmp_path.write_text(json.dumps(meta))
    os.replace(tmp_path, path)  # atomic on POSIX


@contextmanager
def _get_lock(upload_id: str) -> Iterator[None]:
    """To be held while reading and then changing the metadata. Not reentrant."""
    # The file is only created at the start of the upload. With Docker on a Mac the lock
    # doesn't work if many requests create it at once, and requests arriving after a
    # cancel must not bring it back
    try:
        lock_file = open(_lock_path(upload_id), "r+")
    except FileNotFoundError:
        raise UploadNotFound()

    with lock_file:
        fcntl.flock(lock_file, fcntl.LOCK_EX)  # released when the file is closed
        yield


def _missing_chunks(meta: dict) -> list[int]:
    return sorted(set(range(meta["total_chunks"])) - set(meta["uploaded_chunks"]))


# ---------------------------------------------------------------------------
# Upload
# ---------------------------------------------------------------------------


def initiate_upload(
    path: str, total_size: int, chunk_size: int, expected_hash: str = ""
) -> dict:
    upload_id = uuid.uuid4().hex[:16]
    total_chunks = (total_size + chunk_size - 1) // chunk_size

    _upload_dir(upload_id).mkdir(parents=True)
    _lock_path(upload_id).touch()
    _save_metadata(
        upload_id,
        {
            "path": path,
            "total_size": total_size,
            "expected_hash": expected_hash,
            "chunk_size": chunk_size,
            "total_chunks": total_chunks,
            "uploaded_chunks": [],
            "status": "in_progress",
        },
    )

    return {
        "upload_id": upload_id,
        "chunk_size": chunk_size,
        "total_chunks": total_chunks,
    }


def save_chunk(upload_id: str, chunk_index: int, data: bytes) -> dict:
    meta = _load_metadata(upload_id)

    if meta["status"] != "in_progress":
        raise ApiError(f"Upload status is {meta['status']}")
    if not 0 <= chunk_index < meta["total_chunks"]:
        raise ApiError("Invalid chunk index")
    if chunk_index in meta["uploaded_chunks"]:
        return {"chunk_index": chunk_index, "status": "already_uploaded"}

    expected_len = min(
        meta["chunk_size"], meta["total_size"] - chunk_index * meta["chunk_size"]
    )
    if len(data) != expected_len:
        raise ApiError(f"Chunk size mismatch: expected {expected_len}, got {len(data)}")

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
            _save_metadata(upload_id, meta)

    return {"chunk_index": chunk_index, "status": "uploaded"}


def get_upload_status(upload_id: str) -> dict:
    meta = _load_metadata(upload_id)

    return {
        "status": meta["status"],
        "progress": len(meta["uploaded_chunks"]) / meta["total_chunks"] * 100,
        "missing_chunks": _missing_chunks(meta),
        "final_hash": meta.get("final_hash", ""),
        "error": meta.get("error", ""),
    }


def cancel_upload(upload_id: str) -> None:
    with _get_lock(upload_id):
        shutil.rmtree(_upload_dir(upload_id), ignore_errors=True)


# ---------------------------------------------------------------------------
# Merge
# ---------------------------------------------------------------------------


def complete_upload(upload_id: str) -> dict:
    """Starts the merge of the chunks in the background. Can be called more than once."""
    # One lock for check and update, so that concurrent completes start one merge
    with _get_lock(upload_id):
        meta = _load_metadata(upload_id)

        if meta["status"] in ("merging", "completed"):
            return {"status": meta["status"]}
        if meta["status"] != "in_progress":
            raise ApiError(f"Upload status is {meta['status']}")
        if _missing_chunks(meta):
            raise ApiError("Missing chunks")

        meta["status"] = "merging"
        _save_metadata(upload_id, meta)

    # The thread needs the real app object, not the proxy
    app = current_app._get_current_object()
    threading.Thread(target=_merge_worker, args=(app, upload_id), daemon=True).start()

    return {"status": "merging"}


def _merge_worker(app, upload_id: str) -> None:
    with app.app_context():
        try:
            _merge(upload_id)
        except UploadNotFound:
            pass  # Cancelled during the merge, there is nobody left to tell
        except ApiError as error:
            _finish(upload_id, status="error", error=error.message)
        except Exception:
            app.logger.exception("Merge of upload %s failed", upload_id)
            _finish(upload_id, status="error", error="Server error")


def _merge(upload_id: str) -> None:
    meta = _load_metadata(upload_id)
    target = get_disk_path(meta["path"])

    with temporary_path(target) as tmp_path:
        received_hash = write_blocks(tmp_path, _read_chunks(upload_id, meta))

        if meta["expected_hash"] and meta["expected_hash"] != received_hash:
            raise ApiError("Hash mismatch")

        # Loading the metadata fails if the upload was cancelled during the merge.
        # Holding the lock means it can't be cancelled past this point.
        with _get_lock(upload_id):
            _load_metadata(upload_id)
            os.replace(tmp_path, target)
            _update_status(upload_id, status="completed", final_hash=received_hash)

    _delete_chunks(upload_id)


def _read_chunks(upload_id: str, meta: dict) -> Iterator[bytes]:
    for index in range(meta["total_chunks"]):
        try:
            chunk = open(_chunk_path(upload_id, index), "rb")
        except FileNotFoundError:
            raise UploadNotFound()
        with chunk:
            yield from read_blocks(chunk)


def _update_status(upload_id: str, **fields) -> None:
    meta = _load_metadata(upload_id)
    meta.update(fields)
    _save_metadata(upload_id, meta)


def _finish(upload_id: str, **fields) -> None:
    try:
        with _get_lock(upload_id):
            _update_status(upload_id, **fields)
        _delete_chunks(upload_id)
    except UploadNotFound:
        pass


def _delete_chunks(upload_id: str) -> None:
    for chunk in _upload_dir(upload_id).glob("chunk_*"):
        chunk.unlink(missing_ok=True)


# ---------------------------------------------------------------------------
# Cleanup
# ---------------------------------------------------------------------------


def cleanup_expired_uploads() -> int:
    cleaned = 0

    for folder in _partial_root().glob("*"):
        try:
            # The folder of an upload that has just started has no metadata yet
            metadata = folder / "metadata.json"
            updated_at = (metadata if metadata.exists() else folder).stat().st_mtime
        except FileNotFoundError:
            continue  # Cancelled in the meantime

        if time.time() - updated_at > PARTIAL_TTL_SECONDS:
            shutil.rmtree(folder, ignore_errors=True)
            cleaned += 1

    return cleaned


def fail_interrupted_merges() -> None:
    """The merges that were running when the server stopped will never finish.
    To be used only before the server starts to accept requests."""
    for metadata in _partial_root().glob("*/metadata.json"):
        upload_id = metadata.parent.name
        if _load_metadata(upload_id)["status"] == "merging":
            _finish(upload_id, status="error", error="Interrupted by a server restart")
