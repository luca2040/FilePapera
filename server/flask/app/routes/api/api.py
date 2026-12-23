# Disable warnings:
# file deepcode ignore PT: Filepaths are always encoded, so there is no risk of path traversal

import os
import time
import hashlib
import uuid
import zipstream
import shutil
from flask import Blueprint, request, current_app, jsonify, Response
from urllib.parse import unquote_plus, quote

from app.routes.auth.auth_utils import login_required
from .api_utils import list_dir, check_valid_path, get_storage_size, generate_large_file
from .api_chunked import (
    initiate_upload,
    upload_chunk,
    get_upload_status,
    cancel_upload,
    cleanup_expired_uploads,
    upload_complete_route_handler,
)

bp = Blueprint("api", __name__)


@bp.route("/list", methods=["GET"])
@login_required(is_API=True)
def list_files_and_folders():
    folder = request.args.get("path", "")
    folder = folder.lstrip("/")

    try:
        os.sync()

        enc = current_app.config["FILENAME_ENCODER"]

        folder = unquote_plus(folder)
        folder_path = os.path.join(current_app.config["UPLOAD_FOLDER"], folder)

        folder_path = enc.encode(folder_path)

        if not os.path.exists(folder_path):
            # Does not return 404 because it's not an error
            return jsonify({"not_found": True}), 200

        if os.path.isdir(folder_path):
            files = list_dir(folder_path)
            file_details = []
            folder_details = []

            for f in files:
                # Skip internal directories that aren't valid encoded names (e.g., .partial)
                if f.startswith("."):
                    continue
                try:
                    decoded_file = enc.decode(f)
                except Exception:
                    continue
                full_path = os.path.join(folder_path, f)

                if os.path.isdir(full_path):
                    creation_time = os.path.getctime(full_path)
                    readable_creation_time = time.strftime(
                        "%Y-%m-%d", time.localtime(creation_time)
                    )

                    folder_details.append(
                        {
                            "name": decoded_file,
                            "size": None,
                            "file": False,
                            "creation_date": readable_creation_time,
                            "sort_date": int(creation_time),
                            "path": "/"
                            + enc.decode(full_path)
                            .replace(current_app.config["UPLOAD_FOLDER"], "", 1)
                            .lstrip("/"),
                        }
                    )
                else:
                    file_size = os.path.getsize(full_path)
                    creation_time = os.path.getctime(full_path)
                    readable_creation_time = time.strftime(
                        "%Y-%m-%d", time.localtime(creation_time)
                    )
                    file_details.append(
                        {
                            "name": decoded_file,
                            "size": file_size,
                            "file": True,
                            "creation_date": readable_creation_time,
                            "sort_date": int(creation_time),
                            "path": "/"
                            + enc.decode(full_path)
                            .replace(current_app.config["UPLOAD_FOLDER"], "", 1)
                            .lstrip("/"),
                        }
                    )

            folder_details.sort(key=lambda x: x["name"])
            file_details.sort(key=lambda x: x["name"])

            return jsonify({"files": (folder_details + file_details)}), 200

        return jsonify({"error": "Invalid folder"}), 400
    except Exception as _:
        return jsonify({"error": "Exception listing elements"}), 500


@bp.route("/new/folder", methods=["POST"])
@login_required(is_API=True)
def create_folder():
    path = request.args.get("path", "")
    folder_name = request.args.get("name", None)

    if not folder_name:
        return jsonify({"error": "Folder name is required", "type": 1}), 400

    try:
        enc = current_app.config["FILENAME_ENCODER"]

        path = unquote_plus(path).lstrip("/")
        folder_name = unquote_plus(folder_name).lstrip("/")

        full_path = os.path.join(current_app.config["UPLOAD_FOLDER"], path, folder_name)
        full_path = enc.encode(full_path)

        if os.path.exists(full_path) and os.path.isdir(full_path):
            return jsonify({"error": "Folder already exists", "type": 2}), 409

        os.makedirs(full_path, exist_ok=False)
        return jsonify({"message": "Folder created successfully"}), 200
    except Exception as _:
        return jsonify({"error": "Exception creating folder", "type": 3}), 500


@bp.route("/upload/file", methods=["POST"])
@login_required(is_API=True)
def upload_file():
    path = request.args.get("path", "")
    expected_hash = request.args.get("expected_hash")
    tmp_file_path = None

    try:
        enc = current_app.config["FILENAME_ENCODER"]

        path = unquote_plus(path).lstrip("/")
        full_path = os.path.join(current_app.config["UPLOAD_FOLDER"], path)

        if "file" not in request.files:
            return jsonify({"error": "No file part"}), 400

        file = request.files["file"]
        if not file:
            return jsonify({"error": "No file part"}), 400
        filename = file.filename

        final_file_path = os.path.join(full_path, filename)
        final_file_path = enc.encode(final_file_path)

        if check_valid_path(final_file_path):
            return jsonify({"message": "Invalid path"}), 403

        os.makedirs(enc.encode(full_path), exist_ok=True)

        if expected_hash and len(expected_hash) != 64:
            return jsonify({"error": "Invalid hash format"}), 400

        sha256_hash = hashlib.sha256()

        target_dir = os.path.dirname(final_file_path)
        os.makedirs(target_dir, exist_ok=True)

        # Write next to the target and rename at the end, so that a failed upload
        # never damages a file that is being replaced
        tmp_file_path = os.path.join(target_dir, f".upload-{uuid.uuid4().hex}.tmp")

        with open(tmp_file_path, "wb") as f:
            while chunk := file.stream.read(262144):
                f.write(chunk)
                sha256_hash.update(chunk)

        received_hash = sha256_hash.hexdigest()

        if expected_hash and expected_hash != received_hash:
            os.remove(tmp_file_path)
            return (
                jsonify(
                    {
                        "error": "Hash mismatch",
                        "expected": expected_hash,
                        "got": received_hash,
                    }
                ),
                400,
            )

        os.replace(tmp_file_path, final_file_path)

        return (
            jsonify(
                {"message": "File uploaded successfully.", "sha256": received_hash}
            ),
            200,
        )
    except Exception as _:
        if tmp_file_path and os.path.exists(tmp_file_path):
            os.remove(tmp_file_path)
        return jsonify({"error": "Exception uploading file"}), 500


@bp.route("/upload/available-files", methods=["POST"])
@login_required(is_API=True)
def available_files():
    try:
        enc = current_app.config["FILENAME_ENCODER"]

        data = request.get_json()
        # {data: [{id: int, filepath: str}, ...]}, size: int (Total bytes)}

        responseList = []
        # [{id: int, isfolder: boolean, isfile: boolean}]
        size_error = False

        new_files_size = data["size"]
        max_size, used_size = get_storage_size()
        free_size = max_size - used_size

        if new_files_size >= free_size:
            size_error = True
        else:
            for element in data["data"]:
                remotePath = element["filepath"]
                serverPath = os.path.join(
                    current_app.config["UPLOAD_FOLDER"], remotePath.lstrip("/")
                )
                serverPath = enc.encode(serverPath)

                if os.path.exists(serverPath):
                    if os.path.isfile(serverPath):
                        responseList.append(
                            {"id": element["id"], "isfolder": False, "isfile": True}
                        )
                    else:
                        responseList.append(
                            {"id": element["id"], "isfolder": True, "isfile": False}
                        )

        response = {
            "message": "done",
            "storageError": size_error,
            "responseJSON": responseList,
        }

        return jsonify(response), 200

    except Exception as _:
        return jsonify({"error": "Exception checking files"}), 500


@bp.route("/upload/initiate", methods=["POST"])
@login_required(is_API=True)
def upload_initiate():
    try:
        data = request.get_json()
        filename = data.get("filename")
        total_size = data.get("total_size")
        target_path = data.get("target_path", "")
        expected_hash = data.get("expected_hash")
        chunk_size = data.get("chunk_size", 5 * 1024 * 1024)

        if not filename or total_size is None:
            return jsonify({"error": "filename and total_size required"}), 400

        if expected_hash and len(expected_hash) != 64:
            return jsonify({"error": "Invalid hash format"}), 400

        max_size, used_size = get_storage_size()
        free_size = max_size - used_size
        if total_size > free_size:
            return jsonify({"error": "Insufficient storage", "storageError": True}), 507

        result = initiate_upload(
            filename, total_size, target_path, expected_hash, chunk_size
        )
        return jsonify(result), 200
    except Exception as _:
        return jsonify({"error": "Exception initiating upload"}), 500


@bp.route("/upload/chunk", methods=["POST"])
@login_required(is_API=True)
def upload_chunk_route():
    try:
        upload_id = request.args.get("upload_id")
        chunk_index = request.args.get("chunk_index", type=int)

        if not upload_id or chunk_index is None:
            return jsonify({"error": "upload_id and chunk_index required"}), 400

        data = request.get_data()
        if not data:
            return jsonify({"error": "Empty chunk"}), 400

        result, code = upload_chunk(upload_id, chunk_index, data)
        return jsonify(result), code
    except Exception as _:
        return jsonify({"error": "Exception uploading chunk"}), 500


@bp.route("/upload/status", methods=["GET"])
@login_required(is_API=True)
def upload_status():
    try:
        upload_id = request.args.get("upload_id")
        if not upload_id:
            return jsonify({"error": "upload_id required"}), 400
        result, code = get_upload_status(upload_id)
        return jsonify(result), code
    except Exception as _:
        return jsonify({"error": "Exception getting status"}), 500


@bp.route("/upload/complete", methods=["POST"])
@login_required(is_API=True)
def upload_complete():
    try:
        data = request.get_json()
        upload_id = data.get("upload_id")
        if not upload_id:
            return jsonify({"error": "upload_id required"}), 400
        result, code = upload_complete_route_handler(upload_id)
        return jsonify(result), code
    except Exception as _:
        return jsonify({"error": "Exception completing upload"}), 500


@bp.route("/upload/cancel", methods=["POST"])
@login_required(is_API=True)
def upload_cancel():
    try:
        data = request.get_json()
        upload_id = data.get("upload_id")
        if not upload_id:
            return jsonify({"error": "upload_id required"}), 400
        result, code = cancel_upload(upload_id)
        return jsonify(result), code
    except Exception as _:
        return jsonify({"error": "Exception cancelling upload"}), 500


@bp.route("/reformat", methods=["GET"])
@login_required(is_API=True)
def rename_or_move():
    old_path = request.args.get("old_path", None)
    new_path = request.args.get("new_path", None)

    if not old_path or not new_path:
        return (
            jsonify({"error": "'old_path' and/or 'new_path' missing", "type": 1}),
            400,
        )

    if new_path == old_path:
        return jsonify({"message": "Same path"}), 200

    try:
        enc = current_app.config["FILENAME_ENCODER"]

        old_path = unquote_plus(old_path)
        new_path = unquote_plus(new_path)
        old_path = os.path.join(
            current_app.config["UPLOAD_FOLDER"], old_path.lstrip("/")
        )
        new_path = os.path.join(
            current_app.config["UPLOAD_FOLDER"], new_path.lstrip("/")
        )
        old_path = enc.encode(old_path)
        new_path = enc.encode(new_path)

        if check_valid_path(old_path) or check_valid_path(new_path):
            return jsonify({"message": "Invalid path"}), 403

        if not os.path.exists(old_path):
            return jsonify({"error": "File not found", "type": 2}), 404

        if os.path.exists(new_path):
            return (
                jsonify(
                    {
                        "error": "A file or directory with the new name already exists",
                        "type": 3,
                    }
                ),
                400,
            )

        os.rename(old_path, new_path)

        return jsonify({"message": "File or directory renamed/moved"}), 200

    except Exception as e:
        return (
            jsonify({"error": f"Exception moving/renaming folder/file", "type": 4}),
            500,
        )


@bp.route("/download", methods=["GET"])
@login_required(is_API=True)
def download_file():
    filepath = request.args.get("filepath", None)
    pdf = request.args.get("pdf", False)

    try:
        enc = current_app.config["FILENAME_ENCODER"]

        if not filepath:
            return jsonify({"error": "Filepath not provided"}), 400

        filepath = unquote_plus(filepath)
        filepath = filepath.lstrip("/")

        if os.path.dirname(filepath):
            file_dir, filename = os.path.split(filepath)
            full_dir_path = os.path.join(current_app.config["UPLOAD_FOLDER"], file_dir)
        else:
            filename = filepath
            full_dir_path = current_app.config["UPLOAD_FOLDER"]

        full_file_path = os.path.join(full_dir_path, filename)
        full_file_path = enc.encode(full_file_path)

        if check_valid_path(full_file_path):
            return jsonify({"message": "Invalid path"}), 403

        if os.path.isdir(full_file_path):

            def generator():
                z = zipstream.ZipFile(
                    mode="w", compression=zipstream.ZIP_DEFLATED, allowZip64=True
                )

                for root, dirs, files in os.walk(full_file_path):
                    for file in files:
                        file_path = os.path.join(root, file)
                        arcname = os.path.relpath(file_path, full_file_path)

                        z.write(file_path, arcname=enc.decode(arcname))

                for chunk in z:
                    yield chunk

            encoded_filename = quote(filename)

            return Response(
                generator(),
                headers={
                    "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_filename}.zip",
                },
                mimetype="application/zip",
            )

        if not os.path.isfile(full_file_path):
            return jsonify({"error": "File not found"}), 404

        file_size = os.path.getsize(full_file_path)

        encoded_filename = quote(filename)

        # This is bad but is the simplest thing.
        if not pdf:
            return Response(
                generate_large_file(full_file_path),
                headers={
                    "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_filename}",
                    "Content-Length": str(file_size),
                },
                mimetype="application/octet-stream",
            )
        else:
            return Response(
                generate_large_file(full_file_path),
                headers={
                    "Content-Disposition": f"inline; filename*=UTF-8''{encoded_filename}",
                    "Content-Length": str(file_size),
                },
                mimetype="application/pdf",
            )

    except Exception as _:
        return jsonify({"error": "Exception downloading"}), 500


@bp.route("/delete", methods=["DELETE"])
@login_required(is_API=True)
def delete_file_or_folder():
    target = request.args.get("target", None)

    try:
        enc = current_app.config["FILENAME_ENCODER"]

        if not target:
            return jsonify({"error": "File or folder not found"}), 404

        target = unquote_plus(target).lstrip("/")

        target_path = os.path.join(current_app.config["UPLOAD_FOLDER"], target)
        target_path = enc.encode(target_path)

        if check_valid_path(target_path):
            return jsonify({"message": "Invalid path"}), 403

        if not os.path.exists(target_path):
            return jsonify({"error": "File or folder not found"}), 404

        if os.path.isfile(target_path):
            os.remove(target_path)
            return jsonify({"message": f"File deleted successfully"}), 200

        elif os.path.isdir(target_path):
            shutil.rmtree(target_path)
            return jsonify({"message": f"Folder deleted successfully"}), 200

        return jsonify({"error": "Unknown error"}), 400
    except Exception as _:
        return jsonify({"error": "Exception deleting file"}), 500


@bp.route("/storage", methods=["GET"])
@login_required(is_API=True)
def get_storage():
    try:
        max_size, size = get_storage_size()

        return jsonify({"used_size": size, "max_size": max_size}), 200
    except Exception as _:
        return jsonify({"error": "Exception getting used storage"}), 500
