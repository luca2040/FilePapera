import re

import pytest


def _bundles(page):
    return re.findall(r'(?:src|href)="(/static/gen/[^"]+)"', page)


@pytest.mark.parametrize("path", ["/", "/index"])
def test_pages_require_login(client, path):
    response = client.get(path)
    assert response.status_code == 302
    assert response.headers["Location"] == "/login"


def test_home_redirects_to_index(auth_client):
    assert auth_client.get("/").headers["Location"] == "/index"


def test_unknown_page(client):
    response = client.get("/typo")
    assert response.status_code == 302
    assert response.headers["Location"] == "/index?notfound=true"


@pytest.mark.parametrize("path, bundles", [("/login", 3), ("/index", 4)])
def test_page_bundles_exist(auth_client, path, bundles):
    page = auth_client.get(path).get_data(as_text=True)
    urls = _bundles(page)
    assert len(urls) == bundles
    for url in urls:
        assert "?" in url  # Without a version the browser would keep the old file
        response = auth_client.get(url)
        assert response.status_code == 200
        assert response.data


def test_main_bundle_contains_every_script(auth_client, app):
    from pathlib import Path

    page = auth_client.get("/index").get_data(as_text=True)
    url = next(url for url in _bundles(page) if "main.min.js" in url)
    bundle = auth_client.get(url).get_data(as_text=True)

    scripts = list(Path(app.static_folder, "scripts", "index").rglob("*.js"))
    assert len(scripts) >= 10
    for script in scripts:
        names = re.findall(r"^(?:async )?function (\w+)", script.read_text(), re.M)
        assert all(f"function {name}(" in bundle for name in names), script


def test_pages_have_the_logo_and_the_icon(client):
    page = client.get("/login").get_data(as_text=True)
    assert 'src="/static/icons/logo.svg"' in page
    assert 'href="/favicon.ico"' in page  # For the browsers that can't use the svg
    assert 'href="/static/icons/favicon.svg"' in page


@pytest.mark.parametrize("lang, title", [("en", "New folder"), ("it", "Nuova cartella")])
def test_index_language(auth_client, lang, title):
    page = auth_client.get(f"/index?lang={lang}").get_data(as_text=True)
    assert f'<html lang="{lang}">' in page
    assert title in page


@pytest.mark.parametrize(
    "path",
    [
        "/favicon.ico",
        "/static/icons/favicon.svg",
        "/static/icons/logo.svg",
        "/static/gen/fa-solid-900.woff2",
        "/static/gen/fa-solid-900.ttf",
    ],
)
def test_icons_and_fonts(client, path):
    response = client.get(path)
    assert response.status_code == 200
    assert response.data
