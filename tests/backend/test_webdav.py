import io
import os
import re
import xml.etree.ElementTree as ET
import zipfile
from urllib.parse import unquote

import pytest

from app.routes import webdav
from app.utils.filenames import encode_name

LOGIN = ("admin", "password")
LOCK = """<?xml version="1.0"?><D:lockinfo xmlns:D="DAV:">
<D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype>
<D:owner>Perché</D:owner></D:lockinfo>"""


@pytest.fixture
def dav(client):
    """Sends a request to the WebDAV server"""

    def send(method, path, auth=LOGIN, **options):
        return client.open(f"/dav{path}", method=method, auth=auth, **options)

    yield send
    locks = webdav.LockStorage("/tmp/filepapera-webdav-locks.json")
    locks.clear()


def _names(dav, path="/"):
    response = dav("PROPFIND", path, headers={"Depth": "1"})
    assert response.status_code == 207
    hrefs = [item.text for item in ET.fromstring(response.data).iter("{DAV:}href")]
    return sorted(unquote(href)[len("/dav") :] for href in hrefs)


# ---------------------------------------------------------------------------
# Files
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["a.txt", "perché ☺.txt", "a+b 100%20 #1?.txt", "~a"])
def test_same_files_as_the_site(app, auth_client, dav, name):
    url = "/" + "".join(f"%{byte:02X}" for byte in name.encode())
    assert dav("PUT", url, data=b"content").status_code == 201

    assert os.listdir(app.config["UPLOAD_FOLDER"]) == [encode_name(name)]
    listed = auth_client.get("/list?path=/").get_json()["files"]
    assert [file["name"] for file in listed] == [name]
    assert _names(dav) == ["/", f"/{name}"]
    assert dav("GET", url).data == b"content"

    assert dav("PUT", url, data=b"new").status_code == 204
    assert auth_client.get("/download", query_string={"filepath": name}).data == b"new"


def test_folders(app, auth_client, dav):
    assert dav("MKCOL", "/a").status_code == 201
    assert dav("PUT", "/a/x", data=b"x").status_code == 201
    destination = {"Destination": "http://localhost/dav/b"}
    assert dav("COPY", "/a", headers=destination).status_code == 201
    destination = {"Destination": "http://localhost/dav/b/c"}
    assert dav("MOVE", "/a", headers=destination).status_code == 201
    assert _names(dav, "/b") == ["/b/", "/b/c/", "/b/x"]
    assert auth_client.get("/download?filepath=/b/c/x").data == b"x"
    assert dav("DELETE", "/b").status_code == 204
    assert _names(dav) == ["/"]


def test_partial_download(dav):
    dav("PUT", "/a", data=b"0123456789")
    response = dav("GET", "/a", headers={"Range": "bytes=2-4"})
    assert (response.status_code, response.data) == (206, b"234")


def test_a_page_opened_in_the_browser_does_not_run(dav):
    dav("PUT", "/a.html", data=b"<script></script>")
    response = dav("GET", "/a.html")
    assert response.headers["Content-Disposition"] == "attachment"
    assert response.headers["X-Content-Type-Options"] == "nosniff"


def test_internal_files_are_hidden(app, auth_client, dav):
    auth_client.post(
        "/upload/initiate", json={"filename": "a", "total_size": 1, "chunk_size": 1}
    )
    assert _names(dav) == ["/"]
    assert dav("GET", "/.partial").status_code == 404
    assert dav("DELETE", "/.partial").status_code == 404


# How the files of Finder start
SIGNATURE = b"\x00\x05\x16\x07"
ABOUT_A = SIGNATURE + b"about a"
ABOUT_FOLDER = SIGNATURE + b"about folder"
ABOUT_OLD_B = SIGNATURE + b"left by an older b"


def _site_names(auth_client, path="/"):
    files = auth_client.get("/list", query_string={"path": path}).get_json()["files"]
    return [file["name"] for file in files if not file["hidden"]]


def test_files_of_finder_are_not_shown_on_the_site(auth_client, dav):
    dav("MKCOL", "/folder")
    names = ["a.txt", "._a.txt", ".DS_Store", ".env"]
    for name in names:
        dav("PUT", f"/folder/{name}", data=b"x")
    dav("MKCOL", "/folder/._folder")  # Not one of those, they are always files

    assert {f"/folder/{name}" for name in names} < set(_names(dav, "/folder/"))
    visible = ["._folder", ".env", "a.txt"]
    files = auth_client.get("/list?path=/folder").get_json()["files"]
    assert len(files) == len(names) + 1
    assert sorted(_site_names(auth_client, "/folder")) == visible
    archive = auth_client.get("/download?filepath=/folder").data
    names_in_zip = zipfile.ZipFile(io.BytesIO(archive)).namelist()
    assert sorted(name.rstrip("/") for name in names_in_zip) == visible


def test_files_of_finder_follow_their_element(auth_client, dav):
    dav("MKCOL", "/folder")
    dav("MKCOL", "/other")
    dav("PUT", "/a", data=b"a")
    dav("PUT", "/._a", data=ABOUT_A)
    dav("PUT", "/._folder", data=ABOUT_FOLDER)
    dav("PUT", "/._b", data=ABOUT_OLD_B)

    auth_client.post("/reformat?old_path=/a&new_path=/b")
    assert dav("GET", "/._b").data == ABOUT_A
    assert dav("GET", "/._a").status_code == 404

    auth_client.post("/move", json={"paths": ["/b", "/folder"], "folder": "/other"})
    assert dav("GET", "/other/._b").data == ABOUT_A
    assert dav("GET", "/other/._folder").data == ABOUT_FOLDER

    auth_client.post("/delete", json={"paths": ["/other/b", "/other/folder"]})
    assert _names(dav, "/other/") == ["/other/"]


@pytest.mark.parametrize("paths", [["/a", "/._a"], ["/._a", "/a"]])
def test_files_of_finder_changed_with_their_element(auth_client, dav, paths):
    """They can also be selected together on the site, in any order"""
    dav("MKCOL", "/other")
    dav("PUT", "/a", data=b"a")
    dav("PUT", "/._a", data=ABOUT_A)

    moved = auth_client.post("/move", json={"paths": paths, "folder": "/other"})
    assert moved.get_json() == {"failed": []}
    assert dav("GET", "/other/._a").data == ABOUT_A

    paths = [f"/other{path}" for path in paths]
    assert auth_client.post("/delete", json={"paths": paths}).get_json() == {"failed": []}
    assert _names(dav, "/other/") == ["/other/"]


def test_files_of_the_user_named_like_the_ones_of_finder_are_not_lost(auth_client, dav):
    dav("MKCOL", "/other")
    for name in ("a", "._a", "._b"):
        dav("PUT", f"/{name}", data=name.encode())

    auth_client.post("/reformat?old_path=/a&new_path=/b")
    assert dav("GET", "/._a").data == b"._a"
    assert dav("GET", "/._b").data == b"._b"

    # When they are selected too, they are changed like any other file
    moved = auth_client.post("/move", json={"paths": ["/b", "/._b"], "folder": "/other"})
    assert moved.get_json() == {"failed": []}
    assert _names(dav, "/other/") == ["/other/", "/other/._b", "/other/b"]

    auth_client.post("/delete", json={"paths": ["/other/b"]})
    assert dav("GET", "/other/._b").data == b"._b"


def test_files_of_finder_can_be_deleted_alone(auth_client, dav):
    dav("PUT", "/a", data=b"a")
    dav("PUT", "/._a", data=ABOUT_A)
    auth_client.post("/delete", json={"paths": ["/._a"]})
    assert _names(dav) == ["/", "/a"]


def test_files_of_finder_left_by_another_element(auth_client, dav):
    """The new element must not get the details of the old one"""
    dav("PUT", "/a", data=b"a")
    dav("PUT", "/._b", data=ABOUT_OLD_B)
    auth_client.post("/reformat?old_path=/a&new_path=/b")
    assert dav("GET", "/._b").status_code == 404


@pytest.mark.parametrize("new_name", ["._a", "b" * 189])
def test_rename_never_loses_the_file(auth_client, dav, new_name):
    """Also when the name looks like one of Finder, or is too long to have one"""
    dav("PUT", "/a", data=b"content")
    if new_name != "._a":
        dav("PUT", "/._a", data=ABOUT_A)
    response = auth_client.post(
        "/reformat", query_string={"old_path": "/a", "new_path": f"/{new_name}"}
    )
    assert response.status_code == 200
    assert _names(dav) == ["/", f"/{new_name}"]
    assert dav("GET", f"/{new_name}").data == b"content"


def test_the_main_folder_cannot_be_deleted_or_moved(dav):
    dav("PUT", "/a", data=b"a")
    for path in ("/", ""):
        assert dav("DELETE", path).status_code == 403
        move = dav("MOVE", path, headers={"Destination": "http://localhost/dav/b"})
        assert move.status_code == 403
    assert _names(dav) == ["/", "/a"]


@pytest.mark.parametrize("path, status", [("/a%5Cb", 400), ("/" + "x" * 200, 400)])
def test_invalid_names(dav, path, status):
    assert dav("PUT", path, data=b"").status_code == status


# ---------------------------------------------------------------------------
# Uploads that fail
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("has_size", [True, False])
def test_storage_full(app, dav, has_size):
    app.config["MAX_STORAGE"] = 10
    dav("PUT", "/old", data=b"12345")
    # The test client always adds the size
    no_size = {"wsgi.input_terminated": True, "CONTENT_LENGTH": ""}
    environ = {} if has_size else no_size
    for path in ("/new", "/old"):
        response = dav("PUT", path, data=b"x" * 11, environ_overrides=environ)
        assert response.status_code == 507
    assert _names(dav) == ["/", "/old"]
    assert dav("GET", "/old").data == b"12345"
    assert len(os.listdir(app.config["UPLOAD_FOLDER"])) == 1

    # What is replaced doesn't count
    assert dav("PUT", "/old", data=b"x" * 10).status_code == 204
    copy = dav("COPY", "/old", headers={"Destination": "http://localhost/dav/copy"})
    assert b"507" in copy.data or copy.status_code == 507


@pytest.mark.parametrize("server", [{}, {"wsgi.input_terminated": True}])
def test_interrupted_upload(app, dav, server):
    dav("PUT", "/old", data=b"old")
    environ = {"CONTENT_LENGTH": "100", **server}
    for name in ("/old", "/new"):
        response = dav("PUT", name, data=b"half", environ_overrides=environ)
        assert response.status_code >= 400
    assert _names(dav) == ["/", "/old"]
    assert dav("GET", "/old").data == b"old"


@pytest.mark.parametrize(
    "server",
    [
        {"CONTENT_LENGTH": "7"},  # nginx receives everything, and adds the size
        {"CONTENT_LENGTH": "", "wsgi.input_terminated": True},  # Development server
    ],
)
def test_chunked_upload(dav, server):
    """Finder sends the files like this"""
    response = dav(
        "PUT",
        "/a",
        input_stream=io.BytesIO(b"content"),
        environ_overrides={"HTTP_TRANSFER_ENCODING": "chunked", **server},
    )
    assert response.status_code == 201
    assert dav("GET", "/a").data == b"content"


class OpenConnection(io.BytesIO):
    """Like the development server: after the request, reading waits for the next one"""

    def read(self, size=-1):
        assert size >= 0 and self.tell() < len(self.getvalue()), "It would wait forever"
        return super().read(size)

    def readinto(self, buffer):
        data = self.read(len(buffer))
        buffer[: len(data)] = data
        return len(data)


@pytest.mark.parametrize("content", [b"", b"content"])
def test_never_reads_after_the_end_of_the_request(dav, content):
    """Finder creates an empty file next to each one that it opens"""
    for status in (201, 204):
        response = dav(
            "PUT",
            "/a",
            input_stream=OpenConnection(content),
            environ_overrides={"CONTENT_LENGTH": str(len(content))},
        )
        assert response.status_code == status
    assert dav("GET", "/a").data == content


def test_quota(app, dav):
    dav("PUT", "/a", data=b"12345")
    body = """<propfind xmlns="DAV:"><prop><quota-available-bytes/><quota-used-bytes/>
    </prop></propfind>"""
    response = dav("PROPFIND", "/", data=body, headers={"Depth": "0"})
    assert re.findall(r"bytes>(\d+)<", response.text) == [
        str(app.config["MAX_STORAGE"] - 5),
        "5",
    ]


# ---------------------------------------------------------------------------
# Locks
# ---------------------------------------------------------------------------


def test_a_locked_file_can_be_changed_only_with_its_token(dav):
    response = dav("LOCK", "/a", data=LOCK, headers={"Timeout": "Second-60"})
    assert response.status_code == 201
    assert "Perché" in response.text
    token = response.headers["Lock-Token"]

    assert dav("PUT", "/a", data=b"x").status_code == 423
    assert dav("LOCK", "/a", data=LOCK).status_code == 423
    assert dav("PUT", "/a", data=b"x", headers={"If": f"({token})"}).status_code == 204
    assert dav("LOCK", "/a", headers={"If": f"({token})"}).status_code == 200  # Refresh
    assert dav("UNLOCK", "/a", headers={"Lock-Token": token}).status_code == 204
    assert dav("PUT", "/a", data=b"y").status_code == 204


def _lock(root, timeout=60):
    return {
        "root": root,
        "type": "write",
        "scope": "exclusive",
        "depth": "infinity",
        "owner": b"me",
        "principal": "admin",
        "timeout": timeout,
    }


def test_locks_are_shared_between_the_processes(tmp_path):
    first, second = (webdav.LockStorage(tmp_path / "locks.json") for _ in range(2))
    token = first.create("/a/b/", _lock("/a/b/"))["token"]
    assert second.get(token)["owner"] == b"me"

    def tokens(path, **options):
        return second.get_lock_list(path, token_only=True, **options)

    assert tokens("/a/b", include_root=True, include_children=False) == [token]
    assert tokens("/a", include_root=True, include_children=False) == []
    assert tokens("/a", include_root=False, include_children=True) == [token]
    assert second.delete(token) is True
    assert first.get(token) is None
    assert first.delete(token) is False


def test_locks_expire(tmp_path, monkeypatch):
    locks = webdav.LockStorage(tmp_path / "locks.json")
    old = locks.create("/a", _lock("/a", 0))["token"]
    forever = locks.create("/b", _lock("/b", -1))
    assert locks.get(old) is None
    assert forever["timeout"] == locks.MAX_TIMEOUT
    locks.cleanup()
    assert "/a" not in (tmp_path / "locks.json").read_text()


# ---------------------------------------------------------------------------
# Login
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("auth", [None, ("admin", "wrong"), ("other", "password")])
def test_login_is_required(dav, auth):
    for method in ("OPTIONS", "PROPFIND", "GET", "PUT", "DELETE"):
        response = dav(method, "/a", auth=auth)
        assert response.status_code == 401
        assert response.headers["WWW-Authenticate"].startswith("Basic ")


@pytest.mark.parametrize("header", ["Basic", "Basic ?", "Basic YQ==", "Basic /w==", "Digest a"])
def test_invalid_login_header(dav, header):
    response = dav("GET", "/", auth=None, headers={"Authorization": header})
    assert response.status_code == 401


def test_the_session_of_the_site_is_not_a_login(auth_client):
    assert auth_client.open("/dav/", method="PROPFIND").status_code == 401


def test_too_many_wrong_passwords(dav, monkeypatch):
    def login(password, client="1.1.1.1"):
        address = {"REMOTE_ADDR": client}
        return dav("OPTIONS", "/", ("admin", password), environ_overrides=address).status_code

    attempts = webdav.Login.MAX_FAILURES
    assert [login(f"wrong{i}") for i in range(attempts + 1)] == [401] * attempts + [429]
    assert login("password") == 429
    assert login("password", "2.2.2.2") == 200
    # Who is already connected is not blocked by who is guessing
    assert login("password") == 200
    assert login("wrong") == 429

    now = webdav.time.monotonic()
    monkeypatch.setattr(webdav.time, "monotonic", lambda: now + 61)
    assert login("wrong") == 401


def test_the_password_is_checked_only_once(dav, monkeypatch):
    calls = []
    check = webdav.check_credentials
    monkeypatch.setattr(
        webdav, "check_credentials", lambda *values: calls.append(1) or check(*values)
    )
    for _ in range(5):
        assert dav("OPTIONS", "/").status_code == 200
    assert len(calls) == 1


# ---------------------------------------------------------------------------


def test_can_be_disabled(monkeypatch):
    import config
    from app import create_app

    monkeypatch.setattr(config, "WEBDAV", False)
    response = create_app().test_client().get("/dav/", auth=LOGIN)
    assert response.headers["Location"] == "/index?notfound=true"


def test_links_follow_the_files(auth_client, dav):
    dav("PUT", "/a", data=b"a")
    auth_client.post("/links", json={"path": "/a"})
    dav("MOVE", "/a", headers={"Destination": "http://localhost/dav/b"})
    assert auth_client.get("/links").get_json()["links"][0]["path"] == "/b"
    dav("DELETE", "/b")
    assert auth_client.get("/links").get_json()["links"] == []
