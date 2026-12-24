"""The pages of the public links, the only ones that don't need the login"""

import os
from flask import Blueprint, current_app

from app.utils.pages import render_page
from .api import links
from .api.downloads import stream_attachment
from .api.storage import get_disk_path, read_blocks, split_path, zip_folder

bp = Blueprint("share", __name__)


def format_size(size: float) -> str:
    """Like formatFileSize() in files.js"""
    units = ["B", "KB", "MB", "GB"]
    while size >= 1024 and len(units) > 1:
        size /= 1024
        units.pop(0)
    return f"{size:.2f} {units[0]}" if units[0] != "B" else f"{size} B"


@bp.after_request
def keep_private(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Robots-Tag"] = "noindex"
    return response


# Opening the link doesn't use it: the apps where it's sent open it to show a preview
@bp.route("/share/<token>", methods=["GET"])
def share_page(token):
    path = links.get_available_path(token)
    if path is None:
        return _render_unavailable()

    disk_path = get_disk_path(path)
    is_file = os.path.isfile(disk_path)
    return render_page(
        "share.html",
        name=split_path(path)[-1],
        is_file=is_file,
        size=format_size(
            os.path.getsize(disk_path) if is_file else len(zip_folder(disk_path))
        ),
    )


@bp.route("/share/<token>", methods=["POST"])
def share_download(token):
    path = links.get_available_path(token)
    if path is None:
        return _render_unavailable()

    disk_path = get_disk_path(path)
    name = split_path(path)[-1]
    if os.path.isdir(disk_path):
        file = None
        content = zip_folder(disk_path)
        size, name, mimetype = len(content), f"{name}.zip", "application/zip"
    else:
        file = open(disk_path, "rb")
        content = read_blocks(file)
        size, mimetype = os.fstat(file.fileno()).st_size, "application/octet-stream"

    if not links.start_download(token):
        if file:
            file.close()
        return _render_unavailable()

    app = current_app._get_current_object()  # The proxy doesn't work after the request
    completed = False

    def send():
        nonlocal completed
        yield from content
        completed = True

    # Not in a finally of send(), which is skipped if the client leaves before it starts
    def on_close():
        if file:
            file.close()
        with app.app_context():
            links.end_download(token, completed)

    response = stream_attachment(send(), size, name, mimetype)
    response.call_on_close(on_close)
    return response


def _render_unavailable():
    return render_page("share.html", name=None), 404
