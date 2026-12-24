import os
import shutil
import time
from typing import Optional
from flask import Blueprint, current_app, request, send_file, session
from werkzeug.exceptions import HTTPException

from . import chunked, links
from .downloads import stream_attachment, without_buffering
from .errors import ApiError
from .storage import (
    check_free_space,
    check_hash_format,
    find_mac_metadata,
    find_missing_elements,
    get_disk_path,
    get_storage_size,
    is_mac_metadata,
    list_folder,
    read_blocks,
    split_path,
    temporary_path,
    write_blocks,
    zip_folder,
)

bp = Blueprint("api", __name__)


@bp.before_request
def require_login():
    if not session.get("logged_in"):
        raise ApiError("Unauthorized access.", 401)


@bp.errorhandler(ApiError)
def handle_api_error(error):
    return error.to_response()


@bp.errorhandler(HTTPException)
def handle_http_error(error):
    return {"error": error.description}, error.code


@bp.errorhandler(Exception)
def handle_unexpected_error(error):
    current_app.logger.exception("Error handling %s", request.path)
    return {"error": "Server error"}, 500


def get_json_field(name: str, expected_type: type, default=None):
    """Returns a field from the json body, making sure that it has the right type"""
    data = request.get_json()
    value = data.get(name, default) if isinstance(data, dict) else None

    # A bool is also an int for python
    if not isinstance(value, expected_type) or isinstance(value, bool):
        raise ApiError(f"Missing or invalid field: {name}")
    return value


def run_on_each(paths: list, action) -> dict:
    """Continues with the others if one can't be changed, and tells which ones failed"""
    elements = {tuple(split_path(path)) for path in paths if isinstance(path, str)}

    def follows_another(path) -> bool:
        """The "._name" files of Finder are changed together with their element"""
        if not isinstance(path, str):
            return False
        *folders, name = split_path(path) or [""]
        element = (*folders, name[2:])
        return (
            name.startswith("._")
            and element in elements
            and find_mac_metadata("/".join(element)) is not None
        )

    failed = []
    # The list is created before changing anything
    for path in [path for path in paths if not follows_another(path)]:
        try:
            if not isinstance(path, str):
                raise ApiError("Invalid path", type=1)
            action(path)
        except ApiError as error:
            failed.append({"path": path, "error": error.message, "type": error.type})
    return {"failed": failed}


# ---------------------------------------------------------------------------
# Files and folders
# ---------------------------------------------------------------------------


@bp.route("/list", methods=["GET"])
def list_files_and_folders():
    path = request.args.get("path", "")
    disk_path = get_disk_path(path, allow_root=True)

    if not os.path.exists(disk_path):
        # Does not return 404 because it's not an error
        return {"not_found": True}
    if not os.path.isdir(disk_path):
        raise ApiError("Invalid folder")

    elements = [
        {
            "name": name,
            "size": stats.st_size if entry.is_file() else None,
            "file": entry.is_file(),
            "hidden": entry.is_file() and is_mac_metadata(name),
            "creation_date": time.strftime(
                "%Y-%m-%d", time.localtime(stats.st_ctime)
            ),
            "sort_date": int(stats.st_ctime),
            "path": "/" + "/".join([*split_path(path), name]),
        }
        for name, entry, stats in list_folder(disk_path)
    ]
    elements.sort(key=lambda element: (element["file"], element["name"]))

    return {"files": elements}


@bp.route("/new/folder", methods=["POST"])
def create_folder():
    path = request.args.get("path", "")
    name = request.args.get("name", "")

    if not split_path(name):
        raise ApiError("Folder name is required", type=1)

    disk_path = get_disk_path(f"{path}/{name}")
    if os.path.exists(disk_path):
        raise ApiError("Folder already exists", 409, type=2)

    os.makedirs(disk_path)
    return {"message": "Folder created successfully"}


@bp.route("/new/file", methods=["POST"])
def create_file():
    path = request.args.get("path", "")
    name = request.args.get("name", "")

    if not split_path(name):
        raise ApiError("File name is required", type=1)

    try:
        open(get_disk_path(f"{path}/{name}"), "x").close()
    except FileExistsError:
        raise ApiError("A file or directory with this name already exists", 409, type=2)
    except (FileNotFoundError, NotADirectoryError):
        raise ApiError("Folder not found", 404)

    return {"message": "File created successfully"}


@bp.route("/edit", methods=["POST"])
def edit_file():
    """Replaces the content of a file with the body of the request"""
    target = get_disk_path(request.args.get("path", ""))
    content = request.get_data()

    if not os.path.isfile(target):
        raise ApiError("File not found", 404, type=2)

    added_size = len(content) - os.path.getsize(target)
    if added_size > 0:
        check_free_space(added_size)

    with temporary_path(target) as tmp_path:
        write_blocks(tmp_path, [content])
        os.replace(tmp_path, target)

    return {"size": len(content)}


@bp.route("/reformat", methods=["POST"])
def rename():
    change_path(request.args.get("old_path", ""), request.args.get("new_path", ""))
    return {"message": "File or directory renamed/moved"}


@bp.route("/move", methods=["POST"])
def move():
    folder = get_json_field("folder", str)
    if not os.path.isdir(get_disk_path(folder, allow_root=True)):
        raise ApiError("Folder not found", 404)

    def move_into_folder(path):
        name = split_path(path)[-1] if split_path(path) else ""
        change_path(path, f"{folder}/{name}")

    return run_on_each(get_json_field("paths", list), move_into_folder)


def change_path(old_path: str, new_path: str) -> None:
    old_disk_path = get_disk_path(old_path)
    new_disk_path = get_disk_path(new_path)

    if old_disk_path == new_disk_path:
        return
    if not os.path.exists(old_disk_path):
        raise ApiError("File not found", 404, type=2)
    if os.path.exists(new_disk_path):
        raise ApiError(
            "A file or directory with the new name already exists", type=3
        )
    if new_disk_path.startswith(old_disk_path + os.sep):
        raise ApiError("A folder can't be moved inside of itself", type=1)

    metadata = find_mac_metadata(old_path)
    os.rename(old_disk_path, new_disk_path)
    links.on_path_moved(old_path, new_path)
    move_mac_metadata(metadata, new_path)


def move_mac_metadata(metadata: Optional[str], new_path: str) -> None:
    """These files are hidden on the site, so they have to follow their element"""
    # Left by another element that had this name
    if old_metadata := find_mac_metadata(new_path):
        os.remove(old_metadata)

    if metadata:
        *folders, name = split_path(new_path)
        try:
            os.rename(metadata, get_disk_path("/".join([*folders, f"._{name}"])))
        except (ApiError, OSError):  # Not worth failing, the element was already moved
            os.remove(metadata)


@bp.route("/delete", methods=["POST"])
def delete():
    return run_on_each(get_json_field("paths", list), delete_path)


def delete_path(path: str) -> None:
    disk_path = get_disk_path(path)

    if not os.path.exists(disk_path):
        raise ApiError("File or folder not found", 404)

    if os.path.isdir(disk_path):
        shutil.rmtree(disk_path)
    else:
        os.remove(disk_path)
    if metadata := find_mac_metadata(path):
        os.remove(metadata)

    links.on_path_deleted(path)


@bp.route("/download", methods=["GET"])
def download_file():
    path = request.args.get("filepath", "")
    show_pdf = bool(request.args.get("pdf"))

    disk_path = get_disk_path(path)
    name = split_path(path)[-1]

    if os.path.isdir(disk_path):
        archive = zip_folder(disk_path)
        return stream_attachment(archive, len(archive), f"{name}.zip", "application/zip")

    if not os.path.isfile(disk_path):
        raise ApiError("File not found", 404)

    # Always sent as an attachment, because an uploaded html page opened directly in the
    # browser would run as part of this site. Previews work anyway
    response = send_file(
        disk_path,
        as_attachment=not show_pdf,
        download_name=name,
        mimetype="application/pdf" if show_pdf else None,
    )
    return without_buffering(response)


@bp.route("/storage", methods=["GET"])
def get_storage():
    max_size, used_size = get_storage_size()
    return {"used_size": used_size, "max_size": max_size}


# ---------------------------------------------------------------------------
# Public links, used in share.py
# ---------------------------------------------------------------------------


@bp.route("/links", methods=["GET"])
def get_links():
    return {"links": links.list_links()}


@bp.route("/links", methods=["POST"])
def create_link():
    return links.create_link(get_json_field("path", str))


@bp.route("/links", methods=["DELETE"])
def delete_link():
    links.delete_link(request.args.get("token", ""))
    return {"message": "Link deleted"}


# ---------------------------------------------------------------------------
# Uploads
# ---------------------------------------------------------------------------


@bp.route("/upload/available-files", methods=["POST"])
def available_files():
    # {data: [{id: int, filepath: str}, ...], size: int (Total bytes)}
    files = get_json_field("data", list)
    max_size, used_size = get_storage_size()

    existing_files = []

    for file in files:
        disk_path = get_disk_path(file["filepath"])
        if os.path.exists(disk_path):
            is_file = os.path.isfile(disk_path)
            if is_file:
                used_size -= os.path.getsize(disk_path)  # It would be replaced
            existing_files.append(
                {"id": file["id"], "isfolder": not is_file, "isfile": is_file}
            )

    return {
        "storageError": get_json_field("size", int) > max_size - used_size,
        "responseJSON": existing_files,
    }


@bp.route("/upload/compare-folders", methods=["POST"])
def compare_folders():
    """Before uploading folders to "path": which ones are already there, and what they have
    that the new ones don't. "folders" and "files" are everything that is going to be
    uploaded, with paths relative to it."""
    path = "/" + "/".join(split_path(get_json_field("path", str)))
    folders = get_json_field("folders", list)
    files = {get_disk_path(f"{path}/{file}") for file in get_json_field("files", list)}

    # Also the folders of each file: they must never be considered missing
    disk_folders = {get_disk_path(f"{path}/{folder}") for folder in folders}
    for folder in [os.path.dirname(file) for file in files]:
        while folder not in disk_folders and folder != current_app.config["UPLOAD_FOLDER"]:
            disk_folders.add(folder)
            folder = os.path.dirname(folder)

    existing = [
        folder
        for folder in folders
        if len(split_path(folder)) == 1 and os.path.isdir(get_disk_path(f"{path}/{folder}"))
    ]
    missing = [
        {
            "path": missing_path,
            "file": is_file,
            "hidden": is_file and is_mac_metadata(split_path(missing_path)[-1]),
        }
        for folder in existing
        for missing_path, is_file in find_missing_elements(
            f"{path.rstrip('/')}/{folder}", files, disk_folders
        )
    ]
    return {"existing": existing, "missing": sorted(missing, key=lambda item: item["path"])}


@bp.route("/upload/file", methods=["POST"])
def upload_file():
    path = request.args.get("path", "")
    expected_hash = request.args.get("expected_hash")
    check_hash_format(expected_hash)

    file = request.files.get("file")
    if not file:
        raise ApiError("No file part")

    target = get_disk_path(f"{path}/{file.filename}")

    with temporary_path(target) as tmp_path:
        received_hash = write_blocks(tmp_path, read_blocks(file.stream))

        if expected_hash and expected_hash != received_hash:
            raise ApiError("Hash mismatch")

        os.replace(tmp_path, target)

    return {"message": "File uploaded successfully.", "sha256": received_hash}


@bp.route("/upload/initiate", methods=["POST"])
def upload_initiate():
    filename = get_json_field("filename", str)
    target_path = get_json_field("target_path", str, "")
    total_size = get_json_field("total_size", int)
    chunk_size = get_json_field("chunk_size", int, chunked.CHUNK_SIZE_DEFAULT)
    expected_hash = get_json_field("expected_hash", str, "")
    check_hash_format(expected_hash)

    path = f"{target_path}/{filename}"
    get_disk_path(path)  # Better to fail now than after uploading the whole file

    if total_size <= 0 or chunk_size <= 0:
        raise ApiError("Invalid size")
    check_free_space(total_size)

    return chunked.initiate_upload(path, total_size, chunk_size, expected_hash)


@bp.route("/upload/chunk", methods=["POST"])
def upload_chunk():
    upload_id = request.args.get("upload_id", "")
    chunk_index = request.args.get("chunk_index", type=int)
    if chunk_index is None:
        raise ApiError("chunk_index required")

    return chunked.save_chunk(upload_id, chunk_index, request.get_data())


@bp.route("/upload/status", methods=["GET"])
def upload_status():
    return chunked.get_upload_status(request.args.get("upload_id", ""))


@bp.route("/upload/complete", methods=["POST"])
def upload_complete():
    # The merge continues in the background
    return chunked.complete_upload(get_json_field("upload_id", str)), 202


@bp.route("/upload/cancel", methods=["POST"])
def upload_cancel():
    chunked.cancel_upload(get_json_field("upload_id", str))
    return {"message": "Upload cancelled"}
