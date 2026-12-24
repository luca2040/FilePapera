import io
import zipfile

import pytest

from app.routes.api import links
from app.routes.share import format_size


def _upload(client, path, content=b"data"):
    folder, _, name = path.rpartition("/")
    response = client.post(
        "/upload/file",
        query_string={"path": folder},
        data={"file": (io.BytesIO(content), name)},
        content_type="multipart/form-data",
    )
    assert response.status_code == 200


def _create(client, path):
    response = client.post("/links", json={"path": path})
    assert response.status_code == 200
    return response.get_json()["token"]


def _paths(client):
    return [link["path"] for link in client.get("/links").get_json()["links"]]


@pytest.fixture
def visitor(app):
    """Somebody who received a link, and is not logged in"""
    return app.test_client()


def test_a_file_can_be_downloaded_only_once(auth_client, visitor):
    _upload(auth_client, "/a/perché.txt", b"content")
    token = _create(auth_client, "/a/perché.txt")

    # Apps that show a preview of the link open it many times
    for _ in range(3):
        page = visitor.get(f"/share/{token}")
        assert page.status_code == 200
        assert "perché.txt" in page.text and "7 B" in page.text
        assert page.headers["Cache-Control"] == "no-store"
    assert _paths(auth_client) == ["/a/perché.txt"]

    response = visitor.post(f"/share/{token}")
    assert response.data == b"content"
    assert response.headers["Content-Length"] == "7"
    assert response.headers["Content-Disposition"].startswith("attachment;")
    response.close()

    assert _paths(auth_client) == []
    assert visitor.get(f"/share/{token}").status_code == 404
    assert visitor.post(f"/share/{token}").status_code == 404


def test_a_folder_is_sent_as_zip(auth_client, visitor):
    _upload(auth_client, "/dir/sub/x.txt", b"x")
    response = visitor.post(f"/share/{_create(auth_client, '/dir')}")
    archive = zipfile.ZipFile(io.BytesIO(response.data))
    assert archive.read("sub/x.txt") == b"x"
    assert int(response.headers["Content-Length"]) == len(response.data)


@pytest.mark.parametrize("read_a_part", [True, False])
def test_an_interrupted_download_does_not_use_the_link(auth_client, visitor, read_a_part):
    _upload(auth_client, "/big", b"x" * 1024 * 1024)
    token = _create(auth_client, "/big")

    response = visitor.post(f"/share/{token}", buffered=False)
    if read_a_part:
        next(response.response)
    assert auth_client.get("/links").get_json()["links"][0]["downloading"] is True
    assert visitor.post(f"/share/{token}").status_code == 404

    response.close()
    response = visitor.post(f"/share/{token}")
    assert len(response.data) == 1024 * 1024
    response.close()
    assert _paths(auth_client) == []


def test_only_one_of_two_downloads_at_once_starts(auth_client, visitor, monkeypatch):
    """The other one started in the moment between checking the link and using it"""
    _upload(auth_client, "/a")
    auth_client.post("/new/folder?path=/&name=dir")
    for path in ("/a", "/dir"):
        token = _create(auth_client, path)
        with monkeypatch.context() as patch:
            patch.setattr(links, "start_download", lambda _: False)
            assert visitor.post(f"/share/{token}").status_code == 404
        assert visitor.post(f"/share/{token}").status_code == 200


def test_link_deleted_during_the_download(auth_client, visitor):
    _upload(auth_client, "/a")
    token = _create(auth_client, "/a")
    response = visitor.post(f"/share/{token}", buffered=False)
    auth_client.delete(f"/links?token={token}")
    response.close()
    assert _paths(auth_client) == []


@pytest.mark.parametrize(
    "size, text",
    [(0, "0 B"), (1023, "1023 B"), (1536, "1.50 KB"), (5 * 1024**2, "5.00 MB"), (2 * 1024**4, "2048.00 GB")],
)
def test_format_size(size, text):
    assert format_size(size) == text


def test_a_restart_makes_the_links_available_again(app, auth_client):
    _upload(auth_client, "/a")
    token = _create(auth_client, "/a")
    with app.app_context():
        assert links.start_download(token) is True
        assert links.start_download(token) is False
        links.reset_downloads()
        assert links.start_download(token) is True


def test_deleted_link(auth_client, visitor):
    _upload(auth_client, "/a")
    token = _create(auth_client, "/a")
    assert auth_client.delete(f"/links?token={token}").status_code == 200
    assert auth_client.delete(f"/links?token={token}").status_code == 404
    assert visitor.get(f"/share/{token}").status_code == 404


def test_links_follow_what_happens_to_the_files(auth_client):
    for path in ("/dir/a", "/dir/b", "/dirty", "/c"):
        _upload(auth_client, path)
    for path in ("/dir/a", "/dir/b", "/dir", "/dirty", "/c"):
        _create(auth_client, path)

    auth_client.post("/reformat?old_path=/dir&new_path=/new")
    auth_client.post("/move", json={"paths": ["/c"], "folder": "/new"})
    assert sorted(_paths(auth_client)) == ["/dirty", "/new", "/new/a", "/new/b", "/new/c"]

    # Or the link would give what is later saved with the same name
    auth_client.post("/delete", json={"paths": ["/new/a"]})
    assert sorted(_paths(auth_client)) == ["/dirty", "/new", "/new/b", "/new/c"]
    auth_client.post("/delete", json={"paths": ["/new"]})
    assert _paths(auth_client) == ["/dirty"]


@pytest.mark.parametrize("path, status", [("/gone", 404), ("/", 400), ("/../a", 400)])
def test_link_of_an_invalid_path(auth_client, path, status):
    assert auth_client.post("/links", json={"path": path}).status_code == status


def test_the_links_are_not_in_the_list_of_files(auth_client):
    _upload(auth_client, "/a")
    _create(auth_client, "/a")
    files = auth_client.get("/list?path=/").get_json()["files"]
    assert [file["name"] for file in files] == ["a"]


def test_unknown_link(visitor):
    page = visitor.get("/share/unknown?lang=it")
    assert page.status_code == 404
    assert "Questo link non è disponibile" in page.text
