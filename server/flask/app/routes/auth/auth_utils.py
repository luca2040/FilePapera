import hashlib
import hmac
from functools import wraps
from flask import current_app, redirect, session


def login_required(f):
    """For pages. The API checks the login of all of its routes in api.py"""

    @wraps(f)
    def decorated_func(*args, **kwargs):
        if not session.get("logged_in"):
            return redirect("/login")

        return f(*args, **kwargs)

    return decorated_func


def check_credentials(username: str, password: str) -> bool:
    password_hash = hashlib.sha512(password.encode("utf-8")).hexdigest()

    # A normal comparison stops at the first difference, and its duration tells how much
    # of the value was right
    valid_username = hmac.compare_digest(
        username.encode("utf-8"), current_app.config["USERNAME"].encode("utf-8")
    )
    valid_password = hmac.compare_digest(
        password_hash, current_app.config["PASSWORD_HASH"].strip().lower()
    )
    return valid_username and valid_password
