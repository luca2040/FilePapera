import hashlib
import io
import os
import threading
import zipfile
import time

import pytest

MAX_STORAGE = 10 * 1024 * 1024


def _upload(client, name="test.txt", content=b"hello world"):
    return client.post(
        "/upload/file?path=/",
        data={"file": (io.BytesIO(content), name)},
        content_type="multipart/form-data",
    )


def _file_names(listing):
    return [element["name"] for element in listing["files"]]


def _wait_for_upload_complete(auth_client, upload_id, timeout=5):
    """Polls /upload/status until the background merge finishes or errors."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        response = auth_client.get(f"/upload/status?upload_id={upload_id}")
        assert response.status_code == 200
        data = response.get_json()
        if data["status"] in ("completed", "error"):
            return data
        time.sleep(0.05)
    raise AssertionError(f"Upload {upload_id} did not finish merging within {timeout}s")


# ---------------------------------------------------------------------------
# /list
# ---------------------------------------------------------------------------


def test_list_root_empty(auth_client):
    response = auth_client.get("/list?path=/")
    assert response.status_code == 200
    assert response.get_json() == {"files": []}


def test_list_not_found_returns_flag(auth_client):
    response = auth_client.get("/list?path=/does-not-exist")
    assert response.status_code == 200
    assert response.get_json() == {"not_found": True}


def test_list_sorts_folders_first(auth_client):
    _upload(auth_client, "b.txt", b"x")
    auth_client.post("/new/folder?path=/&name=a-folder")

    listing = auth_client.get("/list?path=/").get_json()
    names = _file_names(listing)
    assert names == ["a-folder", "b.txt"]
    assert listing["files"][0]["file"] is False
    assert listing["files"][1]["file"] is True


# ---------------------------------------------------------------------------
# /new/folder
# ---------------------------------------------------------------------------


def test_create_folder_and_list(auth_client):
    response = auth_client.post("/new/folder?path=/&name=myfolder")
    assert response.status_code == 200

    listing = auth_client.get("/list?path=/").get_json()
    assert listing["files"][0]["name"] == "myfolder"
    assert listing["files"][0]["file"] is False


def test_create_folder_missing_name(auth_client):
    response = auth_client.post("/new/folder?path=/")
    assert response.status_code == 400


def test_create_folder_duplicate(auth_client):
    auth_client.post("/new/folder?path=/&name=dup")
    response = auth_client.post("/new/folder?path=/&name=dup")
    assert response.status_code == 409


# ---------------------------------------------------------------------------
# /new/file and /edit
# ---------------------------------------------------------------------------


def _content(client, path):
    return client.get("/download", query_string={"filepath": path}).data


def test_create_and_edit_file(auth_client):
    name = "a \"b\" + 100%22 è.txt"
    query = {"path": "/", "name": name}
    assert auth_client.post("/new/file", query_string=query).status_code == 200
    assert _content(auth_client, f"/{name}") == b""

    for content in ["è\r\n".encode(), b"", b"x" * 100]:
        response = auth_client.post("/edit", query_string={"path": f"/{name}"}, data=content)
        assert response.get_json() == {"size": len(content)}
        assert _content(auth_client, f"/{name}") == content

    assert _file_names(auth_client.get("/list?path=/").get_json()) == [name]


@pytest.mark.parametrize(
    "query, status, error_type",
    [
        ("path=/", 400, 1),
        ("path=/&name=..", 400, 1),
        ("path=/&name=old.txt", 409, 2),
        ("path=/&name=dir", 409, 2),
        ("path=/missing&name=a.txt", 404, None),
        ("path=/old.txt&name=a.txt", 404, None),
    ],
)
def test_create_file_errors(auth_client, query, status, error_type):
    _upload(auth_client, "old.txt", b"old")
    auth_client.post("/new/folder?path=/&name=dir")

    response = auth_client.post(f"/new/file?{query}")
    assert response.status_code == status
    assert response.get_json().get("type") == error_type
    assert _content(auth_client, "/old.txt") == b"old"


@pytest.mark.parametrize("path, status", [("/missing.txt", 404), ("/dir", 404), ("/../a", 400)])
def test_edit_only_existing_files(auth_client, path, status):
    auth_client.post("/new/folder?path=/&name=dir")
    assert auth_client.post(f"/edit?path={path}", data=b"x").status_code == status
    assert _file_names(auth_client.get("/list?path=/").get_json()) == ["dir"]


def test_edit_respects_the_storage_limit(app, auth_client):
    _upload(auth_client, "a.txt", b"x" * 50)
    app.config["MAX_STORAGE"] = 40

    assert auth_client.post("/edit?path=/a.txt", data=b"y" * 60).status_code == 507
    assert _content(auth_client, "/a.txt") == b"x" * 50
    # Making a file smaller is always possible
    assert auth_client.post("/edit?path=/a.txt", data=b"y" * 45).status_code == 200


# ---------------------------------------------------------------------------
# /upload/file
# ---------------------------------------------------------------------------


def test_upload_file(auth_client):
    content = b"hello world"
    response = _upload(auth_client, "hello.txt", content)
    assert response.status_code == 200
    assert response.get_json()["sha256"] == hashlib.sha256(content).hexdigest()

    listing = auth_client.get("/list?path=/").get_json()
    assert listing["files"][0]["name"] == "hello.txt"
    assert listing["files"][0]["file"] is True
    assert listing["files"][0]["size"] == len(content)


def test_upload_file_without_file(auth_client):
    response = auth_client.post("/upload/file?path=/")
    assert response.status_code == 400


def test_upload_file_into_subfolder(auth_client):
    auth_client.post("/new/folder?path=/&name=sub")
    response = _upload(auth_client, "sub/deep.txt", b"data")
    assert response.status_code == 200

    listing = auth_client.get("/list?path=/sub").get_json()
    assert listing["files"][0]["name"] == "deep.txt"


def test_upload_file_unicode_name(auth_client):
    response = _upload(auth_client, "café-ñ 1.txt", b"data")
    assert response.status_code == 200

    listing = auth_client.get("/list?path=/").get_json()
    assert listing["files"][0]["name"] == "café-ñ 1.txt"


def test_upload_file_hash_verification_correct(auth_client):
    content = b"data to hash"
    expected = hashlib.sha256(content).hexdigest()

    response = auth_client.post(
        f"/upload/file?path=/&expected_hash={expected}",
        data={"file": (io.BytesIO(content), "hash.txt")},
        content_type="multipart/form-data",
    )
    assert response.status_code == 200
    assert response.get_json()["sha256"] == expected

    # File should exist
    listing = auth_client.get("/list?path=/").get_json()
    assert any(
        f["name"] == "hash.txt" and f["size"] == len(content) for f in listing["files"]
    )


def test_upload_file_hash_verification_wrong(auth_client):
    content = b"data to hash"
    wrong_hash = "0" * 64

    response = auth_client.post(
        f"/upload/file?path=/&expected_hash={wrong_hash}",
        data={"file": (io.BytesIO(content), "hash2.txt")},
        content_type="multipart/form-data",
    )
    assert response.status_code == 400
    data = response.get_json()
    assert data["error"] == "Hash mismatch"

    # File should NOT exist (cleaned up on mismatch)
    listing = auth_client.get("/list?path=/").get_json()
    assert not any(f["name"] == "hash2.txt" for f in listing["files"])


def test_upload_file_hash_verification_invalid_format(auth_client):
    content = b"data"
    invalid_hash = "not-a-valid-hash"

    response = auth_client.post(
        f"/upload/file?path=/&expected_hash={invalid_hash}",
        data={"file": (io.BytesIO(content), "hash3.txt")},
        content_type="multipart/form-data",
    )
    assert response.status_code == 400
    assert response.get_json()["error"] == "Invalid hash format"

    # File should NOT exist
    listing = auth_client.get("/list?path=/").get_json()
    assert not any(f["name"] == "hash3.txt" for f in listing["files"])


# ---------------------------------------------------------------------------
# /upload/available-files
# ---------------------------------------------------------------------------


def test_available_files_detects_existing(auth_client):
    _upload(auth_client, "existing.txt", b"x")

    response = auth_client.post(
        "/upload/available-files",
        json={"data": [{"id": 1, "filepath": "/existing.txt"}], "size": 1},
    )
    data = response.get_json()
    assert data["storageError"] is False
    assert data["responseJSON"] == [{"id": 1, "isfolder": False, "isfile": True}]


def test_available_files_detects_existing_folder(auth_client):
    auth_client.post("/new/folder?path=/&name=existing-dir")

    response = auth_client.post(
        "/upload/available-files",
        json={"data": [{"id": 2, "filepath": "/existing-dir"}], "size": 1},
    )
    data = response.get_json()
    assert data["storageError"] is False
    assert data["responseJSON"] == [{"id": 2, "isfolder": True, "isfile": False}]


def test_available_files_reports_storage_error(auth_client):
    _upload(auth_client, "small.txt", b"x")  # uses 1 byte

    free_size = MAX_STORAGE - 1
    response = auth_client.post(
        "/upload/available-files", json={"data": [], "size": free_size + 1}
    )
    data = response.get_json()
    assert data["storageError"] is True


def test_available_files_does_not_count_what_is_replaced(auth_client):
    _upload(auth_client, "a", b"x" * 100)
    query = {"data": [{"id": 1, "filepath": "/a"}], "size": MAX_STORAGE}
    response = auth_client.post("/upload/available-files", json=query)
    assert response.get_json()["storageError"] is False
    response = auth_client.post(
        "/upload/available-files", json={**query, "size": MAX_STORAGE + 1}
    )
    assert response.get_json()["storageError"] is True


# ---------------------------------------------------------------------------
# /upload/compare-folders
# ---------------------------------------------------------------------------


def _compare(client, path, folders, files):
    response = client.post(
        "/upload/compare-folders", json={"path": path, "folders": folders, "files": files}
    )
    assert response.status_code == 200
    data = response.get_json()
    return data["existing"], [(item["path"], item["file"]) for item in data["missing"]]


@pytest.mark.parametrize("base", ["/", "/base", "base/"])
def test_compare_folders(auth_client, base):
    prefix = "" if base == "/" else "/base"
    for path in (
        "dir/same", "dir/only here", "dir/sub/same", "dir/sub/b+%20è", "dir/old/x",
        "dir/old/y/z", "dir/empty/x", "dir/became a folder", "dir/became a file/x",
        "dirty/x", "outside",
    ):
        _upload(auth_client, f"{prefix}/{path}")

    folders = ["dir", "dir/sub", "dir/empty", "dir/became a folder", "new", "outside"]
    files = [
        "dir/same", "dir/new", "dir/sub/same", "dir/became a folder/x",
        "dir/became a file", "new/x",
    ]
    existing, missing = _compare(auth_client, base, folders, files)
    assert existing == ["dir"]
    assert missing == [
        (f"{prefix}/dir/became a file", False),
        (f"{prefix}/dir/became a folder", True),
        (f"{prefix}/dir/empty/x", True),
        (f"{prefix}/dir/old", False),
        (f"{prefix}/dir/only here", True),
        (f"{prefix}/dir/sub/b+%20è", True),
    ]

    # The answer can be used to delete them
    response = auth_client.post("/delete", json={"paths": [path for path, _ in missing]})
    assert response.get_json() == {"failed": []}
    assert _compare(auth_client, base, folders, files) == (["dir"], [])


def test_compare_never_lists_a_folder_with_files_to_keep(auth_client):
    """Also if the page doesn't send it in the list of the folders"""
    _upload(auth_client, "dir/sub/deep/a")
    assert _compare(auth_client, "/", ["dir"], ["dir/sub/deep/a"]) == (["dir"], [])


def test_compare_includes_the_hidden_files(auth_client):
    for name in ("a", "._a", "b", "._b", ".DS_Store", ".env", ".kept"):
        _upload(auth_client, f"dir/{name}", b"")

    query = {"path": "/", "folders": ["dir"], "files": ["dir/a", "dir/.kept"]}
    missing = auth_client.post("/upload/compare-folders", json=query).get_json()["missing"]
    assert {item["path"]: item["hidden"] for item in missing} == {
        "/dir/._a": True,
        "/dir/._b": True,
        "/dir/.DS_Store": True,
        "/dir/.env": False,
        "/dir/b": False,
    }

    paths = [item["path"] for item in missing]
    response = auth_client.post("/delete", json={"paths": paths})
    assert response.get_json() == {"failed": []}
    files = auth_client.get("/list?path=/dir").get_json()["files"]
    assert [file["name"] for file in files] == [".kept", "a"]


@pytest.mark.parametrize("folders, files", [([".."], []), (["dir"], ["dir/../../x"])])
def test_compare_invalid_paths(auth_client, folders, files):
    response = auth_client.post(
        "/upload/compare-folders", json={"path": "/", "folders": folders, "files": files}
    )
    assert response.status_code == 400


# ---------------------------------------------------------------------------
# /reformat
# ---------------------------------------------------------------------------


def test_reformat_rename(auth_client):
    _upload(auth_client, "old.txt", b"x")

    response = auth_client.post("/reformat?old_path=/old.txt&new_path=/new.txt")
    assert response.status_code == 200

    listing = auth_client.get("/list?path=/").get_json()
    assert _file_names(listing) == ["new.txt"]


def test_reformat_move_into_folder(auth_client):
    _upload(auth_client, "file.txt", b"x")
    auth_client.post("/new/folder?path=/&name=dest")

    response = auth_client.post("/reformat?old_path=/file.txt&new_path=/dest/file.txt")
    assert response.status_code == 200

    listing = auth_client.get("/list?path=/dest").get_json()
    assert _file_names(listing) == ["file.txt"]


def test_reformat_same_path(auth_client):
    _upload(auth_client, "a.txt", b"x")

    response = auth_client.post("/reformat?old_path=/a.txt&new_path=/a.txt")
    assert response.status_code == 200


def test_reformat_target_already_exists(auth_client):
    _upload(auth_client, "a.txt", b"x")
    _upload(auth_client, "b.txt", b"y")

    response = auth_client.post("/reformat?old_path=/a.txt&new_path=/b.txt")
    assert response.status_code == 400


def test_reformat_missing_paths(auth_client):
    response = auth_client.post("/reformat")
    assert response.status_code == 400


# ---------------------------------------------------------------------------
# /download
# ---------------------------------------------------------------------------


def test_download_file(auth_client):
    content = b"download me"
    _upload(auth_client, "dl.txt", content)

    response = auth_client.get("/download?filepath=/dl.txt")
    assert response.status_code == 200
    assert response.data == content
    assert "attachment" in response.headers["Content-Disposition"]


def test_download_missing_file(auth_client):
    response = auth_client.get("/download?filepath=/missing.txt")
    assert response.status_code == 404


def test_download_folder_as_zip(auth_client):
    auth_client.post("/new/folder?path=/&name=zipfolder")
    _upload(auth_client, "zipfolder/inner.txt", b"inside")

    response = auth_client.get("/download?filepath=/zipfolder")
    assert response.status_code == 200
    assert response.mimetype == "application/zip"

    with zipfile.ZipFile(io.BytesIO(response.data)) as zf:
        assert zf.read("inner.txt") == b"inside"


# ---------------------------------------------------------------------------
# /delete
# ---------------------------------------------------------------------------


def test_delete_file(auth_client):
    _upload(auth_client, "gone.txt", b"x")

    response = auth_client.post("/delete", json={"paths": ["/gone.txt"]})
    assert response.get_json() == {"failed": []}

    listing = auth_client.get("/list?path=/").get_json()
    assert listing["files"] == []


def test_delete_folder(auth_client):
    auth_client.post("/new/folder?path=/&name=myfolder")
    _upload(auth_client, "myfolder/inside.txt", b"x")

    response = auth_client.post("/delete", json={"paths": ["/myfolder"]})
    assert response.get_json() == {"failed": []}

    listing = auth_client.get("/list?path=/").get_json()
    assert listing["files"] == []


def test_delete_many_continues_after_an_error(auth_client):
    for name in ("a", "b", "c"):
        _upload(auth_client, name)

    response = auth_client.post("/delete", json={"paths": ["/a", "/nope", 1, "/c"]})
    assert response.status_code == 200
    assert response.get_json() == {
        "failed": [
            {"path": "/nope", "error": "File or folder not found", "type": None},
            {"path": 1, "error": "Invalid path", "type": 1},
        ]
    }
    assert _file_names(auth_client.get("/list?path=/").get_json()) == ["b"]


@pytest.mark.parametrize("url", ["/delete", "/move"])
def test_paths_have_to_be_a_list(auth_client, url):
    response = auth_client.post(url, json={"paths": "/a", "folder": "/"})
    assert response.status_code == 400


# ---------------------------------------------------------------------------
# /move
# ---------------------------------------------------------------------------


def test_move_many(auth_client):
    for name in ("a", "b", "dir/b", "dir/sub/x", "c"):
        _upload(auth_client, name, name.encode())

    paths = ["/a", "/b", "/gone", "/c", "/dir", ""]
    response = auth_client.post("/move", json={"paths": paths, "folder": "/dir"})
    failed = {item["path"]: item["type"] for item in response.get_json()["failed"]}
    assert failed == {"/b": 3, "/gone": 2, "/dir": 1, "": 1}

    assert _file_names(auth_client.get("/list?path=/").get_json()) == ["dir", "b"]
    assert _file_names(auth_client.get("/list?path=/dir").get_json()) == [
        "sub",
        "a",
        "b",
        "c",
    ]
    assert auth_client.get("/download?filepath=/dir/b").data == b"dir/b"

    response = auth_client.post("/move", json={"paths": ["/dir/sub"], "folder": "/"})
    assert response.get_json() == {"failed": []}
    assert auth_client.get("/download?filepath=/sub/x").data == b"dir/sub/x"


@pytest.mark.parametrize("folder", ["/gone", "/a"])
def test_move_to_something_that_is_not_a_folder(auth_client, folder):
    _upload(auth_client, "a", b"a")
    _upload(auth_client, "b", b"b")
    response = auth_client.post("/move", json={"paths": ["/b"], "folder": folder})
    assert response.status_code == 404
    assert _file_names(auth_client.get("/list?path=/").get_json()) == ["a", "b"]


# ---------------------------------------------------------------------------
# /storage
# ---------------------------------------------------------------------------


def test_storage(auth_client):
    data = auth_client.get("/storage").get_json()
    assert data["max_size"] == MAX_STORAGE

    _upload(auth_client, "s.txt", b"12345")

    data = auth_client.get("/storage").get_json()
    assert data["used_size"] == 5


# ---------------------------------------------------------------------------
# Path traversal / security
# ---------------------------------------------------------------------------


def test_download_path_traversal_never_escapes(auth_client):
    for payload in ["../../etc/passwd", "..%2F..%2Fetc%2Fpasswd"]:
        response = auth_client.get(f"/download?filepath={payload}")
        assert response.status_code != 200
        assert b"root:" not in response.data


# ---------------------------------------------------------------------------
# Chunked upload
# ---------------------------------------------------------------------------


def _initiate(
    auth_client, filename="test.bin", total_size=100, target_path="", expected_hash=None
):
    payload = {
        "filename": filename,
        "total_size": total_size,
        "target_path": target_path,
    }
    if expected_hash is not None:
        payload["expected_hash"] = expected_hash
    response = auth_client.post("/upload/initiate", json=payload)
    assert response.status_code == 200
    return response.get_json()


def test_chunked_upload_initiate(auth_client):
    data = _initiate(auth_client, "test.txt", 100)
    assert "upload_id" in data
    assert data["total_chunks"] == 1
    assert data["chunk_size"] == 5 * 1024 * 1024


def test_chunked_upload_single_chunk(auth_client):
    initiate = _initiate(auth_client, "small.txt", 11)
    upload_id = initiate["upload_id"]

    response = auth_client.post(
        f"/upload/chunk?upload_id={upload_id}&chunk_index=0",
        data=b"hello world",
        content_type="application/octet-stream",
    )
    assert response.status_code == 200
    assert response.get_json()["status"] == "uploaded"

    response = auth_client.post("/upload/complete", json={"upload_id": upload_id})
    assert response.status_code == 202

    result = _wait_for_upload_complete(auth_client, upload_id)
    assert result["status"] == "completed"


def test_chunked_upload_multiple_chunks(auth_client):
    # Use 1 MB chunks to fit within 10 MB max storage
    response = auth_client.post(
        "/upload/initiate",
        json={
            "filename": "big.bin",
            "total_size": 3 * 1024 * 1024,
            "target_path": "",
            "chunk_size": 1024 * 1024,
        },
    )
    assert response.status_code == 200
    initiate = response.get_json()
    upload_id = initiate["upload_id"]
    assert initiate["total_chunks"] == 3

    chunk_size = initiate["chunk_size"]
    for i in range(3):
        start = i * chunk_size
        end = min(start + chunk_size, 3 * 1024 * 1024)
        chunk_data = os.urandom(end - start)
        response = auth_client.post(
            f"/upload/chunk?upload_id={upload_id}&chunk_index={i}",
            data=chunk_data,
            content_type="application/octet-stream",
        )
        assert response.status_code == 200

    response = auth_client.post("/upload/complete", json={"upload_id": upload_id})
    assert response.status_code == 202

    result = _wait_for_upload_complete(auth_client, upload_id)
    assert result["status"] == "completed"


def test_chunked_upload_status(auth_client):
    # Use a custom chunk size to force multiple chunks for a small file
    response = auth_client.post(
        "/upload/initiate",
        json={
            "filename": "status.txt",
            "total_size": 20,
            "target_path": "",
            "chunk_size": 10,
        },
    )
    assert response.status_code == 200
    upload_id = response.get_json()["upload_id"]

    response = auth_client.get(f"/upload/status?upload_id={upload_id}")
    assert response.status_code == 200
    data = response.get_json()
    assert data["status"] == "in_progress"
    assert data["progress"] == 0.0

    auth_client.post(
        f"/upload/chunk?upload_id={upload_id}&chunk_index=0",
        data=b"x" * 10,
        content_type="application/octet-stream",
    )

    response = auth_client.get(f"/upload/status?upload_id={upload_id}")
    data = response.get_json()
    assert data["progress"] == 50.0


def test_chunked_upload_cancel(auth_client):
    initiate = _initiate(auth_client, "cancel.txt", 100)
    upload_id = initiate["upload_id"]

    response = auth_client.post("/upload/cancel", json={"upload_id": upload_id})
    assert response.status_code == 200

    response = auth_client.get(f"/upload/status?upload_id={upload_id}")
    assert response.status_code == 404


def test_chunked_upload_hash_verification(auth_client):
    content = b"data to hash"
    expected = hashlib.sha256(content).hexdigest()
    initiate = _initiate(auth_client, "hash.txt", len(content), expected_hash=expected)
    upload_id = initiate["upload_id"]

    auth_client.post(
        f"/upload/chunk?upload_id={upload_id}&chunk_index=0",
        data=content,
        content_type="application/octet-stream",
    )

    response = auth_client.post("/upload/complete", json={"upload_id": upload_id})
    assert response.status_code == 202

    result = _wait_for_upload_complete(auth_client, upload_id)
    assert result["status"] == "completed"
    assert result["final_hash"] == expected

    # Wrong hash should fail
    wrong_hash = "0" * 64
    initiate2 = _initiate(
        auth_client, "hash2.txt", len(content), expected_hash=wrong_hash
    )
    upload_id2 = initiate2["upload_id"]
    auth_client.post(
        f"/upload/chunk?upload_id={upload_id2}&chunk_index=0",
        data=content,
        content_type="application/octet-stream",
    )
    response = auth_client.post("/upload/complete", json={"upload_id": upload_id2})
    assert response.status_code == 202

    result2 = _wait_for_upload_complete(auth_client, upload_id2)
    assert result2["status"] == "error"
    assert "Hash mismatch" in result2["error"]


def test_chunked_upload_hash_verification_invalid_format(auth_client):
    content = b"data"
    invalid_hash = "not-a-valid-hash"

    response = auth_client.post(
        "/upload/initiate",
        json={
            "filename": "hash3.txt",
            "total_size": len(content),
            "expected_hash": invalid_hash,
        },
    )
    assert response.status_code == 400
    assert response.get_json()["error"] == "Invalid hash format"


def test_chunked_upload_missing_chunks_fails(auth_client):
    initiate = _initiate(auth_client, "missing.txt", 30)
    upload_id = initiate["upload_id"]

    auth_client.post(
        f"/upload/chunk?upload_id={upload_id}&chunk_index=0",
        data=b"x" * 10,
        content_type="application/octet-stream",
    )
    # Skip chunk 1

    response = auth_client.post("/upload/complete", json={"upload_id": upload_id})
    assert response.status_code == 400
    assert "Missing chunks" in response.get_json()["error"]


def test_chunked_upload_storage_limit(auth_client):
    response = auth_client.post(
        "/upload/initiate",
        json={
            "filename": "huge.bin",
            "total_size": 10 * 1024 * 1024 + 1,
            "target_path": "",
        },
    )
    assert response.status_code == 507


def test_chunked_upload_large_file_default_chunks(auth_client):
    """Test multi-chunk upload with default 5MB chunk size (e.g., 8MB file = 2 chunks)"""
    total_size = 8 * 1024 * 1024  # 8MB - fits in 10MB storage
    chunk_size = 5 * 1024 * 1024  # 5MB default
    total_chunks = 2  # ceil(8/5) = 2

    response = auth_client.post(
        "/upload/initiate",
        json={"filename": "large.bin", "total_size": total_size, "target_path": ""},
    )
    assert response.status_code == 200
    initiate = response.get_json()
    upload_id = initiate["upload_id"]
    assert initiate["total_chunks"] == total_chunks
    assert initiate["chunk_size"] == chunk_size

    # Upload all chunks
    content = os.urandom(total_size)
    expected_hash = hashlib.sha256(content).hexdigest()

    for i in range(total_chunks):
        start = i * chunk_size
        end = min(start + chunk_size, total_size)
        chunk_data = content[start:end]
        response = auth_client.post(
            f"/upload/chunk?upload_id={upload_id}&chunk_index={i}",
            data=chunk_data,
            content_type="application/octet-stream",
        )
        assert response.status_code == 200
        assert response.get_json()["status"] == "uploaded"

    # Complete and verify
    response = auth_client.post("/upload/complete", json={"upload_id": upload_id})
    assert response.status_code == 202

    # Wait for background merge to finish, then check the hash
    result = _wait_for_upload_complete(auth_client, upload_id)
    assert result["status"] == "completed"
    assert result["final_hash"] == expected_hash

    # Verify file exists and has correct content
    listing = auth_client.get("/list?path=/").get_json()
    assert any(
        f["name"] == "large.bin" and f["size"] == total_size for f in listing["files"]
    )


def _upload_chunked(auth_client, filename, content, target_path=""):
    upload_id = _initiate(auth_client, filename, len(content), target_path)["upload_id"]
    response = auth_client.post(
        f"/upload/chunk?upload_id={upload_id}&chunk_index=0", data=content
    )
    assert response.status_code == 200
    response = auth_client.post("/upload/complete", json={"upload_id": upload_id})
    assert response.status_code == 202
    return _wait_for_upload_complete(auth_client, upload_id)


def _partial_dir(app, upload_id=""):
    return os.path.join(app.config["UPLOAD_FOLDER"], ".partial", upload_id)


def test_chunked_upload_keeps_subfolders(auth_client):
    """A file inside an uploaded folder must not end up in (or overwrite) the
    current folder."""
    _upload(auth_client, "big.bin", b"root file")

    result = _upload_chunked(auth_client, "folder/sub/big.bin", b"nested file")
    assert result["status"] == "completed"

    assert auth_client.get("/download?filepath=/big.bin").data == b"root file"
    nested = auth_client.get("/download?filepath=/folder/sub/big.bin")
    assert nested.data == b"nested file"


def test_chunked_upload_into_target_path_keeps_subfolders(auth_client):
    _upload_chunked(auth_client, "folder/a.bin", b"data", target_path="/dest")

    response = auth_client.get("/download?filepath=/dest/folder/a.bin")
    assert response.data == b"data"


@pytest.mark.parametrize(
    "fields",
    [
        {"filename": "../evil.bin"},
        {"filename": ""},
        {"filename": "\ud800"},  # Half of a character, that can't be encoded
        {"filename": None},
        {"filename": 5},
        {"target_path": ".."},
        {"total_size": 0},
        {"total_size": -1},
        {"total_size": "10"},
        {"total_size": True},
        {"chunk_size": 0},
    ],
)
def test_chunked_upload_initiate_checks_fields(auth_client, app, fields):
    payload = {"filename": "a.bin", "total_size": 10, "target_path": "", **fields}
    assert auth_client.post("/upload/initiate", json=payload).status_code == 400
    assert os.listdir(app.config["UPLOAD_FOLDER"]) == []


def test_chunked_upload_over_existing_folder_fails(auth_client):
    auth_client.post("/new/folder?path=/&name=taken")
    result = _upload_chunked(auth_client, "taken", b"data")
    assert result["status"] == "error"
    assert result["error"] == "A folder with this name already exists"


@pytest.mark.parametrize(
    "query, data",
    [
        ("", b"0123456789"),
        ("&chunk_index=x", b"0123456789"),
        ("&chunk_index=-1", b"0123456789"),
        ("&chunk_index=2", b"0123456789"),
        ("&chunk_index=0", b"short"),
        ("&chunk_index=0", b"0123456789 too long"),
        ("&chunk_index=1", b"0123456789"),
    ],
)
def test_chunked_upload_rejects_wrong_chunks(auth_client, query, data):
    """The upload has a chunk of 10 bytes and one of 5"""
    upload_id = auth_client.post(
        "/upload/initiate", json={"filename": "a", "total_size": 15, "chunk_size": 10}
    ).get_json()["upload_id"]

    response = auth_client.post(f"/upload/chunk?upload_id={upload_id}{query}", data=data)
    assert response.status_code == 400
    status = auth_client.get(f"/upload/status?upload_id={upload_id}").get_json()
    assert status["missing_chunks"] == [0, 1]


def test_chunked_upload_repeated_requests(auth_client):
    """The client sends a request again if it didn't receive the answer"""
    upload_id = _initiate(auth_client, "a.txt", 4)["upload_id"]
    chunk_url = f"/upload/chunk?upload_id={upload_id}&chunk_index=0"
    complete = {"json": {"upload_id": upload_id}}

    auth_client.post(chunk_url, data=b"data")
    response = auth_client.post(chunk_url, data=b"data")
    assert response.get_json()["status"] == "already_uploaded"

    auth_client.post("/upload/complete", **complete)
    _wait_for_upload_complete(auth_client, upload_id)
    response = auth_client.post("/upload/complete", **complete)
    assert response.status_code == 202
    assert response.get_json()["status"] == "completed"

    # Nothing else can be added
    assert auth_client.post(chunk_url, data=b"data").status_code == 400
    assert auth_client.get("/download?filepath=/a.txt").data == b"data"


def test_chunked_upload_unexpected_merge_error(auth_client, app, monkeypatch, caplog):
    """The client has to know that it failed, or it would wait forever"""
    from app.routes.api import chunked

    def broken(*_):
        raise OSError("disk detail")

    monkeypatch.setattr(chunked, "write_blocks", broken)
    result = _upload_chunked(auth_client, "a.txt", b"data")
    assert (result["status"], result["error"]) == ("error", "Server error")
    assert "disk detail" in caplog.text
    assert _file_names(auth_client.get("/list?path=/").get_json()) == []

    upload_id = os.listdir(_partial_dir(app))[0]
    response = auth_client.post("/upload/complete", json={"upload_id": upload_id})
    assert response.status_code == 400


def test_chunked_upload_cancelled_while_receiving_a_chunk(auth_client, monkeypatch):
    from app.routes.api import chunked

    upload_id = _initiate(auth_client, total_size=4)["upload_id"]
    load_metadata = chunked._load_metadata

    def load_then_cancel(upload_id):
        meta = load_metadata(upload_id)
        monkeypatch.setattr(chunked, "_load_metadata", load_metadata)
        chunked.cancel_upload(upload_id)
        return meta

    monkeypatch.setattr(chunked, "_load_metadata", load_then_cancel)
    response = auth_client.post(
        f"/upload/chunk?upload_id={upload_id}&chunk_index=0", data=b"data"
    )
    assert response.status_code == 404


def test_chunked_upload_lock_is_never_created_again(auth_client, app):
    """The lock must exist before the first chunks, that arrive all together"""
    upload_id = _initiate(auth_client, total_size=4)["upload_id"]
    lock = os.path.join(_partial_dir(app, upload_id), ".lock")
    assert os.path.exists(lock)

    os.remove(lock)  # Like in the middle of a cancel
    response = auth_client.post(
        f"/upload/chunk?upload_id={upload_id}&chunk_index=0", data=b"data"
    )
    assert response.status_code == 404
    assert not os.path.exists(lock)


def test_chunked_upload_cancel_leaves_nothing_behind(auth_client, app):
    upload_id = _initiate(auth_client, "cancel.txt", 100)["upload_id"]
    auth_client.post("/upload/cancel", json={"upload_id": upload_id})

    # Late requests for a cancelled upload must not bring its folder back
    late_requests = [
        auth_client.get(f"/upload/status?upload_id={upload_id}"),
        auth_client.post(
            f"/upload/chunk?upload_id={upload_id}&chunk_index=0", data=b"x" * 100
        ),
        auth_client.post("/upload/complete", json={"upload_id": upload_id}),
        auth_client.post("/upload/cancel", json={"upload_id": upload_id}),
    ]
    assert [response.status_code for response in late_requests] == [404] * 4
    assert not os.path.exists(_partial_dir(app, upload_id))


def test_chunked_upload_cancel_during_merge(auth_client, app, monkeypatch):
    """Cancelling while the server is merging must not create the file."""
    merging, resume = threading.Event(), threading.Event()
    real_sha256 = hashlib.sha256

    def paused_sha256(*args):
        merging.set()
        assert resume.wait(5)
        return real_sha256(*args)

    upload_id = _initiate(auth_client, "merge.bin", 4)["upload_id"]
    auth_client.post(f"/upload/chunk?upload_id={upload_id}&chunk_index=0", data=b"data")

    monkeypatch.setattr(hashlib, "sha256", paused_sha256)
    threads_before = set(threading.enumerate())
    auth_client.post("/upload/complete", json={"upload_id": upload_id})
    assert merging.wait(5)
    worker = (set(threading.enumerate()) - threads_before).pop()

    response = auth_client.post("/upload/cancel", json={"upload_id": upload_id})
    assert response.status_code == 200
    resume.set()
    worker.join(5)

    assert _file_names(auth_client.get("/list?path=/").get_json()) == []
    assert os.listdir(app.config["UPLOAD_FOLDER"]) == [".partial"]
    assert os.listdir(_partial_dir(app)) == []


def test_chunked_upload_same_chunk_sent_twice_at_once(auth_client, app, monkeypatch):
    """The client resends a chunk when the connection drops, while the server may
    still be handling the first copy."""
    from app.routes.api import chunked

    upload_id = _initiate(auth_client, "twice.bin", 4)["upload_id"]
    real_open = open
    both_writing = threading.Barrier(2)

    def open_together(path, *args, **kwargs):
        # Both copies get here only after seeing the chunk as not uploaded yet
        if "chunk_" in str(path):
            both_writing.wait(5)
        return real_open(path, *args, **kwargs)

    monkeypatch.setattr(chunked, "open", open_together, raising=False)

    results = []

    def send():
        with app.app_context():
            results.append(chunked.save_chunk(upload_id, 0, b"data")["status"])

    threads = [threading.Thread(target=send) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)
    monkeypatch.undo()

    assert results == ["uploaded", "uploaded"]
    response = auth_client.post("/upload/complete", json={"upload_id": upload_id})
    assert response.status_code == 202
    assert _wait_for_upload_complete(auth_client, upload_id)["status"] == "completed"


def test_chunked_upload_id_cannot_leave_partial_folder(auth_client, app):
    for upload_id in ["../../escaped", "..", "", "ABCDEF0123456789", 5]:
        auth_client.get(f"/upload/status?upload_id={upload_id}")
        auth_client.post(
            f"/upload/chunk?upload_id={upload_id}&chunk_index=0", data=b"x"
        )
        for route in ("complete", "cancel"):
            response = auth_client.post(
                f"/upload/{route}", json={"upload_id": upload_id}
            )
            assert response.status_code in (400, 404)

    assert not os.path.exists(os.path.join(app.config["UPLOAD_FOLDER"], "../escaped"))
    assert os.listdir(app.config["UPLOAD_FOLDER"]) == []


# ---------------------------------------------------------------------------
# Failed uploads must not damage existing files
# ---------------------------------------------------------------------------


def test_failed_upload_keeps_existing_file(auth_client, app):
    _upload(auth_client, "keep.txt", b"original")

    response = auth_client.post(
        f"/upload/file?path=/&expected_hash={'0' * 64}",
        data={"file": (io.BytesIO(b"corrupted"), "keep.txt")},
        content_type="multipart/form-data",
    )
    assert response.status_code == 400

    assert auth_client.get("/download?filepath=/keep.txt").data == b"original"
    assert len(os.listdir(app.config["UPLOAD_FOLDER"])) == 1


def test_upload_over_existing_folder_fails_cleanly(auth_client, app):
    auth_client.post("/new/folder?path=/&name=taken")
    assert _upload(auth_client, "taken", b"data").status_code == 409

    listing = auth_client.get("/list?path=/").get_json()
    assert [(f["name"], f["file"]) for f in listing["files"]] == [("taken", False)]
    assert len(os.listdir(app.config["UPLOAD_FOLDER"])) == 1


def test_upload_file_inside_folder(auth_client):
    response = _upload(auth_client, "folder/sub/a.txt", b"nested")
    assert response.status_code == 200
    response = auth_client.get("/download?filepath=/folder/sub/a.txt")
    assert response.data == b"nested"


# ---------------------------------------------------------------------------
# Names with characters that have a meaning in urls
# ---------------------------------------------------------------------------

SPECIAL_NAMES = ["a+b", "100%20", "a%2Fb", "50% off", "c d", "q?x=1&y#z", "perché"]


@pytest.mark.parametrize("name", SPECIAL_NAMES)
def test_special_names_work_everywhere(auth_client, name):
    folder = f"/{name}"
    path = f"{folder}/{name}.txt"

    def names(path):
        listing = auth_client.get("/list", query_string={"path": path}).get_json()
        return _file_names(listing)

    response = auth_client.post(
        "/new/folder", query_string={"path": "/", "name": name}
    )
    assert response.status_code == 200
    assert names("/") == [name]

    response = auth_client.post(
        "/upload/file",
        query_string={"path": folder},
        data={"file": (io.BytesIO(b"content"), f"{name}.txt")},
        content_type="multipart/form-data",
    )
    assert response.status_code == 200
    _upload_chunked(auth_client, f"{name}.bin", b"chunks", target_path=folder)
    assert names("/") == [name]
    assert names(folder) == [f"{name}.bin", f"{name}.txt"]

    for file_path, content in [(path, b"content"), (f"{folder}/{name}.bin", b"chunks")]:
        response = auth_client.get("/download", query_string={"filepath": file_path})
        assert response.data == content

    response = auth_client.post(
        "/reformat", query_string={"old_path": path, "new_path": f"/{name}.moved"}
    )
    assert response.status_code == 200
    assert names("/") == [name, f"{name}.moved"]

    for target in (f"/{name}.moved", folder):
        response = auth_client.post("/delete", json={"paths": [target]})
        assert response.get_json() == {"failed": []}
    assert names("/") == []


def test_delete_and_rename_do_not_touch_similar_names(auth_client):
    _upload(auth_client, "a+b", b"plus")
    _upload(auth_client, "a b", b"space")

    auth_client.post("/reformat", query_string={"old_path": "/a+b", "new_path": "/new"})
    assert auth_client.get("/download?filepath=/a%20b").data == b"space"
    assert auth_client.get("/download?filepath=/new").data == b"plus"

    _upload(auth_client, "a+b", b"plus")
    auth_client.post("/delete", json={"paths": ["/a+b"]})
    listing = auth_client.get("/list?path=/").get_json()
    assert _file_names(listing) == ["a b", "new"]


def test_upload_replaces_an_existing_file(auth_client):
    _upload(auth_client, "a.txt", b"a longer old content")
    assert _upload(auth_client, "a.txt", b"new").status_code == 200
    assert auth_client.get("/download?filepath=/a.txt").data == b"new"

    assert _upload_chunked(auth_client, "a.txt", b"newer")["status"] == "completed"
    assert auth_client.get("/download?filepath=/a.txt").data == b"newer"


def test_empty_file(auth_client):
    assert _upload(auth_client, "empty.txt", b"").status_code == 200
    assert auth_client.get("/list?path=/").get_json()["files"][0]["size"] == 0
    assert auth_client.get("/download?filepath=/empty.txt").data == b""


def test_list_of_a_file(auth_client):
    _upload(auth_client, "a.txt")
    assert auth_client.get("/list?path=/a.txt").status_code == 400


def test_rename_of_a_missing_file(auth_client):
    response = auth_client.post("/reformat?old_path=/gone&new_path=/new")
    assert response.status_code == 404
    assert response.get_json()["type"] == 2


# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("path", ["..", "/a/../b", ".", "/", "", "a/" + "x" * 200])
def test_invalid_paths_are_rejected(auth_client, app, path):
    _upload(auth_client, "keep", b"data")
    query = {"query_string": {"path": "/", "name": path}}
    responses = [
        auth_client.get("/download", query_string={"filepath": path}),
        auth_client.post(
            "/reformat", query_string={"old_path": path, "new_path": "/new"}
        ),
        auth_client.post(
            "/reformat", query_string={"old_path": "/keep", "new_path": path}
        ),
        auth_client.post("/new/folder", **query),
    ]
    assert [response.status_code for response in responses] == [400] * 4
    response = auth_client.post("/delete", json={"paths": [path]})
    assert response.get_json()["failed"][0]["type"] == 1
    assert _file_names(auth_client.get("/list?path=/").get_json()) == ["keep"]


def test_paths_never_leave_the_upload_folder(auth_client, app):
    """Absolute paths and windows separators are just folders in the upload folder"""
    assert _upload(auth_client, "/etc/a.txt", b"data").status_code == 200
    assert auth_client.get("/download?filepath=/etc/a.txt").data == b"data"
    auth_client.post("/new/folder", query_string={"path": "/etc", "name": "b\\c"})
    assert "not_found" not in auth_client.get("/list?path=/etc/b/c").get_json()
    assert len(os.listdir(app.config["UPLOAD_FOLDER"])) == 1


def test_folder_moved_inside_itself(auth_client):
    auth_client.post("/new/folder?path=/&name=abc")
    response = auth_client.post("/reformat?old_path=/abc&new_path=/abc/d")
    assert response.status_code == 400
    # Not inside of it, but also on disk its name starts in the same way
    response = auth_client.post("/reformat?old_path=/abc&new_path=/abcd")
    assert response.status_code == 200


def test_upload_inside_a_file_fails(auth_client):
    _upload(auth_client, "file", b"data")
    assert _upload(auth_client, "file/a.txt", b"data").status_code == 409
    assert auth_client.get("/download?filepath=/file").data == b"data"


def test_files_not_created_by_the_server_are_ignored(auth_client, app):
    auth_client.post("/new/folder?path=/&name=folder")
    _upload(auth_client, "folder/mine.txt", b"data")
    folder = app.config["UPLOAD_FOLDER"]
    for path in (folder, os.path.join(folder, os.listdir(folder)[0])):
        for name in ("notes.txt", ".DS_Store"):
            open(os.path.join(path, name), "w").close()

    for path, names in (("/", ["folder"]), ("/folder", ["mine.txt"])):
        listing = auth_client.get(f"/list?path={path}").get_json()
        assert _file_names(listing) == names

    archive = auth_client.get("/download?filepath=/folder").data
    assert zipfile.ZipFile(io.BytesIO(archive)).namelist() == ["mine.txt"]


# ---------------------------------------------------------------------------
# Download
# ---------------------------------------------------------------------------


def test_download_part_of_a_file(auth_client):
    _upload(auth_client, "video.mp4", b"0123456789")
    response = auth_client.get(
        "/download?filepath=/video.mp4", headers={"Range": "bytes=2-5"}
    )
    assert response.status_code == 206
    assert response.data == b"2345"
    assert response.headers["Content-Range"] == "bytes 2-5/10"


@pytest.mark.parametrize(
    "name, mimetype", [("a.svg", "image/svg+xml"), ("a.html", "text/html")]
)
def test_files_are_never_opened_as_pages(auth_client, name, mimetype):
    _upload(auth_client, name, b"<script>alert(1)</script>")
    response = auth_client.get(f"/download?filepath=/{name}")
    assert response.mimetype == mimetype
    assert response.headers["Content-Disposition"].startswith("attachment")
    assert response.headers["X-Content-Type-Options"] == "nosniff"


def test_pdf_preview(auth_client):
    _upload(auth_client, "page.html", b"<script>alert(1)</script>")
    response = auth_client.get("/download?filepath=/page.html&pdf=true")
    assert response.mimetype == "application/pdf"
    assert response.headers["Content-Disposition"].startswith("inline")


def test_folder_download_has_the_right_size(auth_client):
    """Without the size, a download that stops in the middle looks complete"""
    contents = {
        "a.txt": b"a" * 100_000,
        "empty.txt": b"",
        "sub/è 日本.txt": b"b",
        "sub/deep/c+1%.bin": os.urandom(5000),
    }
    for name, content in contents.items():
        _upload(auth_client, f"folder/{name}", content)
    auth_client.post("/new/folder?path=/folder&name=nothing")

    response = auth_client.get("/download?filepath=/folder")
    assert int(response.headers["Content-Length"]) == len(response.data)

    archive = zipfile.ZipFile(io.BytesIO(response.data))
    assert archive.testzip() is None
    files = {name: archive.read(name) for name in archive.namelist() if name[-1] != "/"}
    assert files == contents
    assert "nothing/" in archive.namelist()


def test_download_of_an_empty_folder(auth_client):
    auth_client.post("/new/folder?path=/&name=empty")
    data = auth_client.get("/download?filepath=/empty").data
    assert zipfile.ZipFile(io.BytesIO(data)).namelist() == []


def test_folder_download_does_not_load_the_files_first(auth_client, app):
    _upload(auth_client, "folder/a.txt", b"first")
    _upload(auth_client, "folder/b.txt", b"second")
    response = auth_client.get("/download?filepath=/folder", buffered=False)
    size = int(response.headers["Content-Length"])

    # A file that changes during the download must interrupt it, not break the zip silently
    _upload(auth_client, "folder/b.txt", b"changed size")
    received = b""
    with pytest.raises(RuntimeError):
        for block in response.response:
            received += block
    assert 0 < len(received) != size


@pytest.mark.parametrize("path", ["/folder", "/folder/a.txt"])
def test_downloads_follow_the_speed_of_the_client(auth_client, path):
    """If nginx reads large files in advance, slow downloads are interrupted"""
    _upload(auth_client, "folder/a.txt", b"data")
    response = auth_client.get(f"/download?filepath={path}")
    assert response.headers["X-Accel-Buffering"] == "no"


# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------


def test_unexpected_errors_are_logged_and_hidden(auth_client, monkeypatch, caplog):
    from app.routes.api import api

    def broken():
        raise RuntimeError("secret detail")

    monkeypatch.setattr(api, "get_storage_size", broken)
    response = auth_client.get("/storage")
    assert response.status_code == 500
    assert response.get_json() == {"error": "Server error"}
    assert "secret detail" in caplog.text


def test_http_errors_are_json(auth_client):
    response = auth_client.post(
        "/upload/cancel", data="not json", content_type="application/json"
    )
    assert response.status_code == 400
    assert response.get_json()["error"]


# ---------------------------------------------------------------------------
# Cleanup of partial uploads
# ---------------------------------------------------------------------------


def test_expired_uploads_are_removed(auth_client, app):
    from app.routes.api import chunked

    old, recent = [_initiate(auth_client)["upload_id"] for _ in range(2)]
    os.mkdir(_partial_dir(app, "0" * 16))  # Just started, or left there long ago
    os.mkdir(_partial_dir(app, "1" * 16))
    expired = time.time() - chunked.PARTIAL_TTL_SECONDS - 60
    os.utime(os.path.join(_partial_dir(app, old), "metadata.json"), (expired, expired))
    os.utime(_partial_dir(app, "1" * 16), (expired, expired))

    with app.app_context():
        assert chunked.cleanup_expired_uploads() == 2

    assert sorted(os.listdir(_partial_dir(app))) == sorted([recent, "0" * 16])


def test_uploads_interrupted_by_a_restart(auth_client, app):
    from app import _clean_interrupted_transfers
    from app.routes.api import chunked

    merging, uploading = [_initiate(auth_client)["upload_id"] for _ in range(2)]
    _upload(auth_client, "folder/a.txt", b"data")
    folder = app.config["UPLOAD_FOLDER"]
    with app.app_context():
        chunked._update_status(merging, status="merging")
    leftover = os.path.join(folder, ".upload-123.tmp")
    open(leftover, "w").close()

    _clean_interrupted_transfers(app)

    status = auth_client.get(f"/upload/status?upload_id={merging}").get_json()
    assert status["status"] == "error"
    status = auth_client.get(f"/upload/status?upload_id={uploading}").get_json()
    assert status["status"] == "in_progress"
    assert not os.path.exists(leftover)
    assert auth_client.get("/download?filepath=/folder/a.txt").data == b"data"


def test_startup_cleanup_never_stops_the_server(app, monkeypatch, caplog):
    from app import _clean_interrupted_transfers
    from app.routes.api import chunked

    def broken():
        raise OSError("disk detail")

    monkeypatch.setattr(chunked, "fail_interrupted_merges", broken)
    _clean_interrupted_transfers(app)
    assert "disk detail" in caplog.text


def test_periodic_cleanup_continues_after_an_error(app, monkeypatch, caplog):
    import app as app_module
    from app.routes.api import chunked

    results = [OSError("disk detail"), 0, 2]
    calls = []

    def cleanup():
        calls.append(1)
        result = results.pop(0)
        if isinstance(result, Exception):
            raise result
        return result

    def sleep(_):
        if not results:
            raise KeyboardInterrupt  # The only way out of the loop

    monkeypatch.setattr(chunked, "cleanup_expired_uploads", cleanup)
    monkeypatch.setattr(app_module.time, "sleep", sleep)
    with pytest.raises(KeyboardInterrupt):
        app_module._periodic_cleanup(app)

    assert len(calls) == 3
    assert "disk detail" in caplog.text
