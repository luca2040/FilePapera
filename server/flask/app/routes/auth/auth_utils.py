import hmac
import re
from functools import wraps
from flask import current_app, redirect, session
from werkzeug.security import check_password_hash

# method:parameters$salt$hash, made by hash_password.py
PASSWORD_HASH_FORMAT = r"(scrypt|pbkdf2)(:\w+)+\$\w+\$[0-9a-f]{64,}"


def login_required(f):
    """For pages. The API checks the login of all of its routes in api.py"""

    @wraps(f)
    def decorated_func(*args, **kwargs):
        if not session.get("logged_in"):
            return redirect("/login")

        return f(*args, **kwargs)

    return decorated_func


def is_password_hash(value: str) -> bool:
    return re.fullmatch(PASSWORD_HASH_FORMAT, value) is not None


def check_credentials(username: str, password: str) -> bool:
    # A normal comparison stops at the first difference, and its duration tells how much
    # of the value was right. For the same reason the password is always checked
    valid_username = hmac.compare_digest(
        username.encode("utf-8"), current_app.config["USERNAME"].encode("utf-8")
    )
    valid_password = check_password_hash(current_app.config["PASSWORD_HASH"], password)
    return valid_username and valid_password
