"""Public links: each one lets anybody download a file or folder, only once. They are saved
in the uploads folder, to not lose them when the server is updated."""

import os
import secrets
import time
from pathlib import Path
from typing import Optional
from flask import current_app

from app.utils.shared_state import SharedState
from .errors import ApiError
from .storage import get_disk_path, split_path

# Encoded names never start with a dot, so it can't collide with a file of the user
LINKS_FILE_NAME = ".links.json"


def _get_state() -> SharedState:
    return SharedState(Path(current_app.config["UPLOAD_FOLDER"]) / LINKS_FILE_NAME)


def _normalize(path: str) -> str:
    return "/" + "/".join(split_path(path))


def _is_inside(path: str, folder: str) -> bool:
    return path == folder or path.startswith(folder + "/")


def _describe(token: str, link: dict) -> dict:
    return {
        "token": token,
        "path": link["path"],
        "name": split_path(link["path"])[-1],
        "file": not os.path.isdir(get_disk_path(link["path"])),
        "creation_date": time.strftime("%Y-%m-%d", time.localtime(link["created_at"])),
        "downloading": link["downloading"],
    }


def create_link(path: str) -> dict:
    if not os.path.exists(get_disk_path(path)):
        raise ApiError("File or folder not found", 404)

    token = secrets.token_urlsafe(24)
    link = {"path": _normalize(path), "created_at": time.time(), "downloading": False}
    with _get_state().update() as links:
        links[token] = link
    return _describe(token, link)


def list_links() -> list[dict]:
    """The newest first"""
    links = sorted(
        _get_state().read().items(), key=lambda item: item[1]["created_at"], reverse=True
    )
    return [_describe(token, link) for token, link in links]


def delete_link(token: str) -> None:
    with _get_state().update() as links:
        if links.pop(token, None) is None:
            raise ApiError("Link not found", 404)


# ---------------------------------------------------------------------------
# Download
# ---------------------------------------------------------------------------


def get_available_path(token: str) -> Optional[str]:
    """What can be downloaded with the link. None if it was already used, or if somebody is
    using it"""
    link = _get_state().read().get(token)
    if link is None or link["downloading"]:
        return None
    return link["path"] if os.path.exists(get_disk_path(link["path"])) else None


def start_download(token: str) -> bool:
    """Returns False if another request was faster"""
    with _get_state().update() as links:
        if token not in links or links[token]["downloading"]:
            return False
        links[token]["downloading"] = True
        return True


def end_download(token: str, completed: bool) -> None:
    """If the download was interrupted, the link can be used again"""
    with _get_state().update() as links:
        if completed:
            links.pop(token, None)
        elif token in links:
            links[token]["downloading"] = False


def reset_downloads() -> None:
    """The downloads that were running when the server stopped were interrupted.
    To be used only before the server starts to accept requests."""
    with _get_state().update() as links:
        for link in links.values():
            link["downloading"] = False


# ---------------------------------------------------------------------------
# Changes to the files. To be called after each of them, or a link could end up giving
# something else that was later saved with the same name
# ---------------------------------------------------------------------------


def on_path_deleted(path: str) -> None:
    path = _normalize(path)
    with _get_state().update() as links:
        for token in [t for t, link in links.items() if _is_inside(link["path"], path)]:
            del links[token]


def on_path_moved(old_path: str, new_path: str) -> None:
    old_path, new_path = _normalize(old_path), _normalize(new_path)
    with _get_state().update() as links:
        for link in links.values():
            if _is_inside(link["path"], old_path):
                link["path"] = new_path + link["path"][len(old_path) :]
