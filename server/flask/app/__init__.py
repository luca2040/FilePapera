import os
import threading
import time
from contextlib import suppress
from flask import Flask, request
from flask.sessions import SecureCookieSessionInterface
from werkzeug.security import check_password_hash
from .utils.Translations import Translations

# The values of the example configuration, which are public
EXAMPLE_SECRET_KEY = "example_key"
EXAMPLE_PASSWORD = "example"

READ_SIZE = 256 * 1024


class SessionInterface(SecureCookieSessionInterface):
    """With HTTPS, the browser must never send the session without it"""

    def get_cookie_secure(self, app):
        return request.is_secure


def _periodic_cleanup(app, interval=3600):
    from .routes.api.chunked import cleanup_expired_uploads

    with app.app_context():
        while True:
            time.sleep(interval)
            try:
                cleaned = cleanup_expired_uploads()
                if cleaned:
                    app.logger.info(f"Cleaned up {cleaned} expired partial uploads")
            except Exception:
                app.logger.exception("Partial upload cleanup failed")


def _clean_interrupted_transfers(app):
    from .routes.api.chunked import fail_interrupted_merges
    from .routes.api.links import reset_downloads
    from .routes.api.storage import remove_temporary_files

    with app.app_context():
        try:
            fail_interrupted_merges()
            remove_temporary_files()
            reset_downloads()
        except Exception:
            app.logger.exception("Cleanup of interrupted transfers failed")


def _check_config(app):
    """Stops the server if it couldn't work, with a message that tells what to do"""
    from .routes.auth.auth_utils import is_password_hash

    if not is_password_hash(app.config["PASSWORD_HASH"]):
        raise RuntimeError(
            "PASSWORD_HASH is not valid. Create a new one with hash_password.py, as "
            "explained in the README, and keep the single quotes around it"
        )

    folder = app.config["UPLOAD_FOLDER"]
    if not os.access(folder, os.R_OK | os.W_OK | os.X_OK):
        raise RuntimeError(
            f"The server can't write in {folder}. It runs as the user {os.getuid()}, which "
            "has to be the owner of the folder: see the README"
        )


def _warn_about_example_config(app):
    if app.config["FLASK_SECRET_KEY"] == EXAMPLE_SECRET_KEY:
        app.logger.warning(
            "FLASK_SECRET_KEY is the example one: anybody can log in without password"
        )
    if check_password_hash(app.config["PASSWORD_HASH"], EXAMPLE_PASSWORD):
        app.logger.warning("PASSWORD_HASH is the example one: change the password")


def _read_whole_requests(app):
    """uWSGI closes the connection if a part of the request was not read, like when the
    login is missing, and then nginx can't send the answer to the client"""
    next_app = app.wsgi_app

    def answer(environ, start_response):
        body = environ["wsgi.input"]

        def start(*args):
            with suppress(OSError):  # The client is gone
                while body.read(READ_SIZE):
                    pass
            return start_response(*args)

        return next_app(environ, start if "uwsgi.version" in environ else start_response)

    app.wsgi_app = answer


def _add_security_headers(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Referrer-Policy"] = "same-origin"
    return response


def create_app():
    app = Flask(__name__)
    app.config.from_object("config")

    from .routes.assets import build_assets, register_assets
    from .routes import routes
    from .routes.auth import auth
    from .routes.api import api
    from .routes import share
    from .routes.webdav import add_webdav

    app.session_interface = SessionInterface()
    app.secret_key = app.config["FLASK_SECRET_KEY"]
    os.makedirs(app.config["UPLOAD_FOLDER"], exist_ok=True)
    _check_config(app)
    _warn_about_example_config(app)

    translations_obj = Translations(
        os.path.join(os.path.dirname(__file__), "lang"),
        app.config["DEFAULT_LANG"],
    )
    translations_obj.load()

    app.config["TRANSLATIONS_OBJ"] = translations_obj

    assets = register_assets(app)

    app.register_blueprint(auth.bp)
    app.register_blueprint(api.bp)
    app.register_blueprint(share.bp)

    routes.register_routes(app)
    app.after_request(_add_security_headers)
    if app.config["WEBDAV"]:
        add_webdav(app)
    _read_whole_requests(app)

    # The tests create the app many times, and do these things only when needed
    if os.environ.get("TESTING") != "1":
        build_assets(assets)
        _clean_interrupted_transfers(app)

        cleanup_thread = threading.Thread(target=_periodic_cleanup, args=(app,), daemon=True)
        cleanup_thread.start()

    return app
