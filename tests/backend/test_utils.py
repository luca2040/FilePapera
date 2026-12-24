import io
import os
from pathlib import Path

import pytest

from app.utils.filenames import decode_name, encode_name
from app.utils.shared_state import SharedState, read_json
from app.utils.Translations import Translations


def _app_dir() -> str:
    env_dir = os.environ.get("APP_DIR")
    if env_dir:
        return env_dir
    return str(Path(__file__).resolve().parents[2] / "server" / "flask")


# ---------------------------------------------------------------------------
# File names
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "name, encoded_name",
    [
        ("a", "YQ~~"),
        ("a.txt", "YS50eHQ~"),
        ("foto (1).jpg", "Zm90byAoMSkuanBn"),
        ("perché.md", "cGVyY2jDqS5tZA~~"),
        ("日本語.pdf", "5pel5pys6KqeLnBkZg~~"),
        ("~~~???>>>", "fn5-Pz8_Pj4-"),
        ("ÿÿÿ?", "w7_Dv8O_Pw~~"),
    ],
)
def test_names_on_disk_never_change(name, encoded_name):
    """Files stored by older versions have to stay readable"""
    assert encode_name(name) == encoded_name
    assert decode_name(encoded_name) == name


@pytest.mark.parametrize("name", [".partial", ".upload-1.tmp", "notes.txt", "YQ", "_w~~", "Y.Q~~"])
def test_decode_rejects_names_not_created_by_the_server(name):
    with pytest.raises(ValueError):
        decode_name(name)


# ---------------------------------------------------------------------------
# Translations
# ---------------------------------------------------------------------------


def test_loads_en_and_it():
    lang_dir = os.path.join(_app_dir(), "app", "lang")
    translations = Translations(lang_dir, "en")
    translations.load()

    assert set(translations.available_langs()) == {"en", "it"}


def test_get_falls_back_to_default_lang(tmp_path):
    lang_dir = os.path.join(_app_dir(), "app", "lang")
    translations = Translations(lang_dir, "en")
    translations.load()

    en = translations.get("en")
    assert translations.get("nonexistent-lang") == en


def test_loaded_translations_are_complete(tmp_path):
    lang_dir = os.path.join(_app_dir(), "app", "lang")
    translations = Translations(lang_dir, "en")
    translations.load()

    en = translations.get("en")
    it = translations.get("it")

    assert set(en.keys()) == set(it.keys())
    assert en["title_html"]


def test_minify_js_keeps_spaces_in_strings():
    from app.routes.assets import minify_js

    out = io.StringIO()
    minify_js(io.StringIO("const a = `${b} ${c} %`;  // comment\n"), out)
    assert out.getvalue().strip() == "const a=`${b} ${c} %`;"


# ---------------------------------------------------------------------------
# Files shared between the processes
# ---------------------------------------------------------------------------


def test_read_json_waits_for_a_file_being_replaced(tmp_path, monkeypatch):
    path = tmp_path / "state.json"
    # It comes back while waiting, like on the folders shared by Docker on a Mac
    monkeypatch.setattr("time.sleep", lambda _: path.write_text('{"a": 1}'))
    assert read_json(path) == {"a": 1}


def test_missing_shared_state_is_empty(tmp_path):
    path = tmp_path / "state.json"
    with pytest.raises(FileNotFoundError):
        read_json(path)

    state = SharedState(path)
    assert state.read() == {}
    with state.update() as data:
        data["a"] = 1
    assert state.read() == {"a": 1}
