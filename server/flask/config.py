import os
from dotenv import load_dotenv

load_dotenv()

UPLOAD_FOLDER = os.getenv("UPLOAD_FOLDER", "/app/uploads").strip()
MAX_STORAGE = int(os.environ["MAX_STORAGE"])

FLASK_SECRET_KEY = os.environ["FLASK_SECRET_KEY"]
USERNAME = os.environ["USERNAME"]
PASSWORD_HASH = os.environ["PASSWORD_HASH"].strip()

DEFAULT_LANG = os.getenv("DEFAULT_LANG", "en")

# Requests coming from other sites are not authenticated
SESSION_COOKIE_SAMESITE = "Lax"
