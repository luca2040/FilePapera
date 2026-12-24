import hashlib
import os
import re
import subprocess
import sys

import pytest
from werkzeug.security import generate_password_hash

from app import _check_config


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
    readable = {"/list", "/download", "/storage", "/links", "/upload/status"}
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
    from app import EXAMPLE_SECRET_KEY, _warn_about_example_config

    _warn_about_example_config(app)
    assert caplog.text == ""

    app.config["FLASK_SECRET_KEY"] = EXAMPLE_SECRET_KEY
    app.config["PASSWORD_HASH"] = generate_password_hash("example")
    _warn_about_example_config(app)
    assert "FLASK_SECRET_KEY" in caplog.text
    assert "PASSWORD_HASH" in caplog.text


@pytest.mark.parametrize("password", ["password", "è $HOME 'a' \"b\"", " a "])
def test_login_with_a_generated_hash(app, client, monkeypatch, capsys, password):
    import hash_password

    monkeypatch.setattr(hash_password, "getpass", lambda _: password)
    hash_password.main()
    value = re.search(r"^PASSWORD_HASH='([^']+)'$", capsys.readouterr().out, re.M)[1]

    app.config["PASSWORD_HASH"] = value
    _check_config(app)
    client.post("/login", data={"username": "admin", "password": password + "a"})
    assert client.get("/list").status_code == 401
    client.post("/login", data={"username": "admin", "password": password})
    assert client.get("/list").status_code == 200


@pytest.mark.parametrize("answers", [["", ""], ["a", "b"]])
def test_no_hash_for_a_wrong_password(monkeypatch, capsys, answers):
    import hash_password

    monkeypatch.setattr(hash_password, "getpass", lambda _: answers.pop(0))
    with pytest.raises(SystemExit):
        hash_password.main()
    assert capsys.readouterr().out == ""


@pytest.mark.parametrize(
    "value",
    [
        "",
        hashlib.sha512(b"password").hexdigest(),  # The format of the older versions
        "scrypt:32768:8:1",  # Without quotes, Docker Compose can remove the other parts
        "scrypt:32768:8:1$" + "a" * 128,
        "plain$salt$" + "a" * 128,
    ],
)
def test_wrong_password_hash_stops_the_server(app, value):
    app.config["PASSWORD_HASH"] = value
    with pytest.raises(RuntimeError, match="PASSWORD_HASH"):
        _check_config(app)


def test_read_only_uploads_folder_stops_the_server(app, monkeypatch):
    monkeypatch.setattr(os, "access", lambda *args: False)
    with pytest.raises(RuntimeError, match="can't write in"):
        _check_config(app)


def test_default_language_is_optional():
    env = {key: value for key, value in os.environ.items() if key != "DEFAULT_LANG"}
    code = "import config; print(config.DEFAULT_LANG)"
    output = subprocess.run(
        [sys.executable, "-c", code], env=env, cwd=os.environ["APP_DIR"],
        capture_output=True, text=True, check=True,
    ).stdout
    assert output.strip() == "en"


@pytest.mark.parametrize("scheme", ["http", "https"])
def test_with_https_the_session_is_never_sent_without_it(client, scheme):
    response = client.post(
        "/login",
        base_url=f"{scheme}://localhost",
        data={"username": "admin", "password": "password"},
    )
    assert ("Secure" in response.headers["Set-Cookie"]) is (scheme == "https")


def test_with_uwsgi_the_whole_request_is_read(app):
    from io import BytesIO

    for path in ("/upload/chunk", "/dav/a", "/unknown"):
        body = BytesIO(b"x" * 1024 * 1024)
        app.test_client().post(
            path, input_stream=body, environ_overrides={"uwsgi.version": b"2"}
        )
        assert body.read() == b""
