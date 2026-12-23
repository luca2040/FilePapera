import hashlib
import os
import subprocess
import sys

import pytest


def test_login_page_get(client):
    response = client.get("/login")
    assert response.status_code == 200


def test_index_redirects_when_not_logged_in(client):
    response = client.get("/index")
    assert response.status_code == 302
    assert response.headers["Location"].endswith("/login")


def test_every_api_route_requires_login(app, client):
    rules = [rule for rule in app.url_map.iter_rules() if rule.endpoint[:4] == "api."]
    assert len(rules) >= 12

    for rule in rules:
        for method in rule.methods - {"OPTIONS", "HEAD"}:
            response = client.open(rule.rule, method=method)
            assert response.status_code == 401, f"{method} {rule.rule}"
            assert response.get_json() == {"error": "Unauthorized access."}


def test_login_success(client):
    response = client.post(
        "/login", data={"username": "admin", "password": "password"}
    )
    assert response.status_code == 302
    assert response.headers["Location"].endswith("/index")

    with client.session_transaction() as sess:
        assert sess["logged_in"] is True


def test_login_wrong_credentials(client):
    response = client.post(
        "/login", data={"username": "admin", "password": "wrong"}
    )
    assert response.status_code == 200

    with client.session_transaction() as sess:
        assert not sess.get("logged_in")


def test_logout(auth_client):
    response = auth_client.get("/logout")
    assert response.status_code == 302
    assert response.headers["Location"].endswith("/login")

    with auth_client.session_transaction() as sess:
        assert not sess.get("logged_in")


@pytest.mark.parametrize(
    "username, password", [("Admin", "password"), ("", ""), ("è", "password"), ("admin", "è")]
)
def test_login_with_other_credentials(client, username, password):
    client.post("/login", data={"username": username, "password": password})
    assert client.get("/list").status_code == 401


def test_other_sites_cannot_use_the_session(client):
    """Without SameSite, another site could delete or move files of a logged in user"""
    response = client.post("/login", data={"username": "admin", "password": "password"})
    cookie = response.headers["Set-Cookie"]
    assert "SameSite=Lax" in cookie
    assert "HttpOnly" in cookie


def test_reading_requests_never_change_files(app):
    """Links from other sites are sent with the session, even with SameSite"""
    readable = {"/list", "/download", "/storage", "/upload/status"}
    rules = [rule for rule in app.url_map.iter_rules() if rule.endpoint[:4] == "api."]
    assert {rule.rule for rule in rules if "GET" in rule.methods} == readable


def test_security_headers(client):
    headers = client.get("/login").headers
    assert headers["X-Content-Type-Options"] == "nosniff"
    assert headers["X-Frame-Options"] == "SAMEORIGIN"


def test_page_language(client):
    assert b'<html lang="en">' in client.get("/login").data
    assert b'<html lang="it">' in client.get("/login?lang=it").data
    assert b'<html lang="en">' in client.get("/login?lang=unknown").data


def test_example_credentials_are_reported(app, caplog):
    from app import EXAMPLE_PASSWORD_HASH, EXAMPLE_SECRET_KEY, _warn_about_example_config

    _warn_about_example_config(app)
    assert caplog.text == ""

    app.config["FLASK_SECRET_KEY"] = EXAMPLE_SECRET_KEY
    app.config["PASSWORD_HASH"] = EXAMPLE_PASSWORD_HASH
    _warn_about_example_config(app)
    assert "FLASK_SECRET_KEY" in caplog.text
    assert "PASSWORD_HASH" in caplog.text


def test_example_config_is_the_one_reported():
    from app import EXAMPLE_PASSWORD_HASH

    assert EXAMPLE_PASSWORD_HASH == hashlib.sha512(b"example").hexdigest()


def test_default_language_is_optional():
    env = {key: value for key, value in os.environ.items() if key != "DEFAULT_LANG"}
    code = "import config; print(config.DEFAULT_LANG)"
    output = subprocess.run(
        [sys.executable, "-c", code], env=env, cwd=os.environ["APP_DIR"],
        capture_output=True, text=True, check=True,
    ).stdout
    assert output.strip() == "en"
