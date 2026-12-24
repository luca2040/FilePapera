import os
from flask_assets import Bundle, Environment
from jsmin import jsmin


def minify_js(_in, out, **kwargs):
    """The jsmin filter of webassets doesn't know about template strings, and
    removes the spaces inside of them"""
    out.write(jsmin(_in.read(), quote_chars="'\"`"))


def register_assets(app):
    static_dir = os.path.join(os.path.dirname(__file__), "..", "static")

    assets = Environment(app)
    assets.directory = os.path.abspath(static_dir)
    assets.url = "/static"
    # They are kept in files that break when many requests use them at once. Without them
    # the version is read from the bundle itself
    assets.manifest = False
    assets.cache = False
    # The files of the image never change, so there is no need to check them
    assets.auto_build = os.environ.get("ENV") == "development"
    # Hash-version the bundle URLs so the browser gets a fresh URL after a rebuild
    assets.version = "hash"

    # Styles
    style_main_bundle = Bundle(
        "styles/style.css",
        "styles/files.css",
        "styles/windows.css",
        "styles/uploads.css",
        "styles/preview.css",
        filters="rcssmin",
        output="gen/style.min.css",
    )

    # External styles
    style_external_bundle = Bundle(
        "styles/external/*.css",
        filters=None,
        output="gen/style_external.min.css",
    )

    # Scripts
    js_main_bundle = Bundle(
        "scripts/index/*.js",
        "scripts/index/ui/*.js",
        "scripts/index/utils/*.js",
        "scripts/smoke/*.js",
        filters=minify_js,
        output="gen/main.min.js",
    )

    js_login_bundle = Bundle(
        "scripts/smoke/*.js",
        "scripts/login/*.js",
        filters=minify_js,
        output="gen/login.min.js",
    )

    # External Scripts
    js_external_bundle = Bundle(
        "scripts/external/*.js",
        filters=None,
        output="gen/main_external.min.js",
    )

    assets.register("main_styles", style_main_bundle)
    assets.register("external_styles", style_external_bundle)
    assets.register("main_scripts", js_main_bundle)
    assets.register("login_scripts", js_login_bundle)
    assets.register("external_scripts", js_external_bundle)

    return assets


def build_assets(assets):
    """Builds all the files, so that they are ready for the first request"""
    for bundle in assets:
        bundle.build(force=True)
