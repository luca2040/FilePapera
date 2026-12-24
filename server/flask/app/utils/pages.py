from flask import current_app, render_template, request, session


def render_page(template: str, **values) -> str:
    """Renders a page in the language of the url, of the user or of the server"""
    lang = (
        request.args.get("lang")
        or session.get("lang")
        or current_app.config["DEFAULT_LANG"]
    )
    translations = current_app.config["TRANSLATIONS_OBJ"]
    if lang not in translations.available_langs():
        lang = translations.default

    return render_template(
        template, lang=lang, translations=translations.get(lang), **values
    )
