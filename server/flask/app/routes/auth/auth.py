from flask import Blueprint, current_app, flash, redirect, request, session

from app.utils.pages import render_page
from .auth_utils import check_credentials


bp = Blueprint("auth", __name__)


@bp.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        if check_credentials(request.form["username"], request.form["password"]):
            session["logged_in"] = True

            # [TODO] Need to change only this for multi user, it defaults to this if lang is not in url parameters
            session["lang"] = current_app.config["DEFAULT_LANG"]

            return redirect("/index")

        flash("Wrong credentials", "error")

    return render_page("login.html")


@bp.route("/logout")
def logout():
    session.clear()
    return redirect("/login")
