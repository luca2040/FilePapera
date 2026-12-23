# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

FilePapera: a single-user, self-hosted file upload/browse server. Flask backend, vanilla JS frontend (no framework, no npm build step), shipped as one Docker image.

## Commands

Docker commands run from `server/`, npm commands from the repository root.

```sh
# First-time setup
cp server/config/.env.example server/config/.env

# Dev server with hot reload, on localhost:5000 (uploads land in server/uploads)
docker compose up --build

# Backend tests (pytest, inside the server image)
docker compose run --rm test
# Single backend test
docker compose run --rm test sh -c "pip install -q -r requirements-dev.txt && pytest tests/backend/test_api.py::test_upload_file -q"

# Frontend tests (vitest + jsdom)
npm install
npm test
npx vitest run tests/js/uploadQueue.test.js   # single file; add -t "name" for a single test
npm run test:watch
```

There is no linter or formatter. CI (`.github/workflows/`) runs both suites on PRs and on pushes to `main`. Every push to `main` also publishes `ghcr.io/luca2040/filepapera:latest`, and that job does not wait for the tests.

The container runs uWSGI behind nginx only when `ENV=production`; any other value runs the Flask debug server (`entrypoint.sh`).

## Backend (`server/flask`)

`main.py` → `create_app()` in `app/__init__.py`. `config.py` reads the environment at import time, so variables must be set before the app is imported (see `tests/backend/conftest.py`). `TESTING=1` skips the initial asset build and the cleanup thread.

**Encoded filenames on disk.** Every path component under `UPLOAD_FOLDER` is stored base64-encoded by `FilenameEncoder` (`current_app.config["FILENAME_ENCODER"]`). Handlers follow the same sequence: `lstrip("/")` → join onto `UPLOAD_FOLDER` → `enc.encode(...)` → touch the filesystem, and decode names before returning them. Flask already url-decodes the parameters: decoding them again breaks names with `+` or `%`, or hits a different file. This encoding is also the main path traversal defence, so never use a raw client path on disk. Uploads are written to a temporary file next to the target and renamed at the end, so a failed upload never damages the file it replaces. Encoded names never start with `.`, so internal entries (`.partial`, `.upload-*.tmp`) use a dot prefix and `/list` skips them.

**`check_valid_path()` returns `True` when the path is _invalid_** (outside the upload folder). It compares against `COMPLETE_UPLOAD_FOLDER`, which is `UPLOAD_FOLDER` with a trailing `/`.

**Auth.** One user from env vars, with an unsalted SHA-512 password hash and a Flask session. Use `@login_required(is_API=True)` on API routes (401 JSON) and `@login_required()` on pages (redirect to `/login`).

**Routing.** API routes have no prefix (`/list`, `/download`, `/reformat` for both rename and move, ...). Unknown URLs redirect to `/index?notfound=true` instead of returning a 404.

**Chunked uploads** (`routes/api/api_chunked.py`): `/upload/initiate` → `/upload/chunk` → `/upload/complete` → poll `/upload/status`. State lives on disk in `UPLOAD_FOLDER/.partial/<upload_id>/` (`metadata.json` plus chunk files), because production runs 2 uWSGI processes with 4 threads each. Don't keep upload state in memory; guard metadata read-modify-write with the `flock`-based `_get_lock`. `/upload/complete` only starts a background merge thread and returns 202; the merge verifies the SHA-256 and atomically renames into place, and failures surface only through `/upload/status`. Partial uploads expire after 24h. `_get_lock` and `_load_metadata` raise `UploadNotFound` for unknown or cancelled uploads and never recreate the folder; the public functions turn it into a 404.

## Frontend (`app/static/scripts`)

**Plain global scripts, not modules.** Flask-Assets (`routes/assets.py`) concatenates `index/*.js`, `index/ui/*.js` and `index/utils/*.js`, in that order, into one bundle in the gitignored `static/gen/`. All functions and constants share the global scope: no `import`/`export`, no duplicate top-level names, and top-level code can't use `const`/`let` values from files later in the bundle. New files in those folders are picked up automatically. `scripts/external/` holds vendored minified libraries (marked, DOMPurify, highlight.js, js-sha256).

- `index/script.js`: `reloadFilesRequest()` is the central refresh (file list, folder tree, usage bar). Current path, sort order and modal state live in URL query parameters, managed by `utils/page.js`.
- `index/upload.js`: the upload queue. Each item of `filesToProcessList` has exactly one `status` (`UPLOAD_STATUS`), changed only through `setUploadStatus()`, which also redraws the row and the buttons. `processUploadQueue()` uploads the `queued` items one at a time. Every run has its own `AbortController`: once aborted, that run must not touch the item again, because it may already be back in the queue. Files over 10 MB use the chunked flow, smaller ones a single `/upload/file` request; both are hashed client-side first and send `relativePath` as the filename, so folder uploads keep their structure.
- `index/ui/uploadList.js`: DOM for the upload list. Colors come from the `data-status` attribute in `style.css`.
- `index/utils/api.js`: requests. The generic helpers at the end (`postJSON`, `sendWithProgress`, `withRetries`) throw a `RequestError` with a `retryable` flag.
- `index/ui/functions.js`: DOM generation for the file list, tree and modals.

`server/config/nginx.conf` caps request bodies at 20M, so the chunk size (5 MB) and the single-request threshold (10 MB) must stay below that.

**JS tests** load the real scripts into the global scope with `loadScript()` from `tests/js/helpers/load.js`. Top-level `const`/`let` bindings aren't on `globalThis`, so read them with `getGlobal("name")`; stub functions from other files on `globalThis`. For uploads, `tests/js/helpers/uploads.js` has a fake server that answers both `fetch` and `XMLHttpRequest`.

## Translations

UI strings live in `app/lang/en.json` and `it.json`, which must have the same keys. Templates read them as `translations["key"]`, scripts as `TRANSLATIONS.key` (injected in `index.html`). They are loaded when the server starts, so restart the dev server after changing them. The language comes from the `?lang=` parameter, then the session, then `DEFAULT_LANG`.
