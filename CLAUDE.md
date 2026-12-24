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
docker compose run --rm test sh -c "pip install -q -r requirements-dev.txt && python -m pytest tests/backend/test_api.py::test_upload_file -q"

# Frontend tests (vitest + jsdom)
npm install
npm test
npx vitest run tests/js/uploadQueue.test.js   # single file; add -t "name" for a single test
npm run test:watch
```

There is no linter or formatter. CI (`.github/workflows/`) runs both suites on PRs (`test.yml`). Every push to `main` runs them again and, if they pass, publishes `ghcr.io/luca2040/filepapera:latest` (`docker-image.yml`).

The container runs uWSGI behind nginx, unless `ENV=development`, which runs the Flask debug server (`entrypoint.sh`). It runs as the user `filepapera` (id 1000), which can write only in the uploads folder and in `static/gen`: the mounted uploads folder has to belong to that id. `_check_config()` stops the server with a message if the folder isn't writable or the password hash isn't valid.

## Backend (`server/flask`)

`main.py` → `create_app()` in `app/__init__.py`. `config.py` reads the environment at import time, so variables must be set before the app is imported (see `tests/backend/conftest.py`). `TESTING=1` skips the initial asset build, the cleanup of interrupted uploads and the cleanup thread.

**Encoded filenames on disk.** Every path component under `UPLOAD_FOLDER` is stored base64-encoded (`utils/filenames.py`). The encoding can never change, or the files already stored become unreadable. Encoded names never start with `.`, so internal entries (`.partial`, `.upload-*.tmp`) use a dot prefix; `decode_name` raises `ValueError` for them, and listings skip those names.

**Paths from the client** become paths on disk only through `get_disk_path()` in `routes/api/storage.py`, which is the path traversal defence: never join a client path by hand. Flask already url-decodes the parameters; decoding them again breaks names with `+` or `%`.

**Writing files.** Always inside `with temporary_path(target)`, followed by `os.replace`, so a failed upload never damages the file it replaces.

**Errors.** API code raises `ApiError(message, status, type)`; the handlers in `api.py` turn it, and any other exception (logged, answered with a generic 500), into `{"error": ...}`. Don't catch exceptions in the routes. `type` is a number used by the UI to choose the message.

**Auth.** One user from env vars, with a salted scrypt hash made by `hash_password.py` (Werkzeug format, single-quoted in `.env` because Compose would expand its `$`) and a Flask session. Every route of the API blueprint requires the login automatically (`before_request`); pages use `@login_required`. The session cookie is `SameSite=Lax`, which still allows GET from other sites, so a GET route must never change anything.

**Routing.** API routes have no prefix (`/list`, `/download`, `POST /reformat` to rename, ...). `POST /move` and `POST /delete` take many paths, continue after an error and answer with the `failed` ones. Unknown URLs redirect to `/index?notfound=true` instead of returning a 404.

**Downloads.** Files go through `send_file`, which uWSGI hands to its offload thread. Folders become an uncompressed zip created while it's sent (`zip_folder`): without compression its size is known, so `Content-Length` lets the browser notice an interrupted download, which would otherwise look complete. Both need `without_buffering()`: otherwise nginx reads 1 GB in advance, then stops reading for longer than the `socket-timeout` of uWSGI, and the download is cut.

**State shared between the processes** is on disk, never in memory: `SharedState` (`utils/shared_state.py`) is a json file, changed only inside `with state.update()`. Read the files that another process can replace with `read_json()`: in the folders shared by Docker on a Mac, they disappear for a moment during `os.replace`.

**Public links** (`routes/api/links.py`, saved in `UPLOAD_FOLDER/.links.json`; pages in `routes/share.py`, the only ones without login). `GET /share/<token>` only shows a page, because messaging apps open the links to preview them; the `POST` downloads. A link is removed when its download ends, and is available again if it's interrupted, so the data goes through python instead of `send_file`. Code that moves or deletes files has to call `links.on_path_moved()` or `links.on_path_deleted()`.

**WebDAV** (`routes/webdav.py`, at `/dav`, outside of Flask's routing). WsgiDAV handles the protocol; `StorageProvider` maps the paths with `get_disk_path()`, and `FileWriter` writes like the rest of the server. Locks are in a `SharedState`, because the ones of WsgiDAV are in memory. Clients send the password with every request: `Login` remembers the right one, since scrypt is slow, and limits the wrong ones. Finder saves its metadata in `._name` and `.DS_Store` files: `/list` marks them as `hidden` (the page shows them only with the eye button, a preference in `localStorage`), zips leave them out, and code outside of it that moves or deletes an element has to do the same to its `._name` (`find_mac_metadata()`). `litmus` fails only the tests about custom properties, which are not supported.

**Unread requests.** uWSGI has no `post-buffering`, or WebDAV uploads would be saved in `/tmp` first. `_read_whole_requests()` reads what a route didn't, otherwise nginx loses the answer.

**Chunked uploads** (`routes/api/chunked.py`): `/upload/initiate` → `/upload/chunk` → `/upload/complete` → poll `/upload/status`. State lives on disk in `UPLOAD_FOLDER/.partial/<upload_id>/` (`metadata.json` plus chunk files), because production runs 2 uWSGI processes with 16 threads each. Don't keep upload state in memory; guard metadata read-modify-write with the `flock`-based `_get_lock`. `/upload/complete` only starts a background merge thread and returns 202; the merge verifies the SHA-256 and atomically renames into place, and failures surface only through `/upload/status`. Partial uploads expire after 24h. The lock file is created only by `/upload/initiate`: on Docker for Mac, `flock` doesn't work on a file that many requests create at once. `_get_lock` and `_load_metadata` raise `UploadNotFound` for unknown or cancelled uploads and never recreate the folder; it is an `ApiError` with status 404.

## Frontend (`app/static/scripts`)

**Plain global scripts, not modules.** Flask-Assets (`routes/assets.py`) concatenates `index/*.js`, `index/ui/*.js`, `index/utils/*.js` and `smoke/*.js`, in that order, into one bundle in the gitignored `static/gen/`. The login page has its own, with `smoke/*.js` and `login/*.js`. All functions and constants share the global scope: no `import`/`export`, no duplicate top-level names, and top-level code can't use `const`/`let` values from files later in the bundle. New files in those folders are picked up automatically. `scripts/external/` holds vendored minified libraries (marked, DOMPurify, highlight.js, js-sha256).

- `index/script.js`: page start and all the global listeners. `reloadFilesRequest()` is the central refresh (file list, folder tree, usage bar); an older refresh never overwrites a newer one.
- `index/utils/page.js`: the open folder and the sort order live in URL query parameters. `openFolder()` adds to the browser history, a refresh never does.
- `index/ui/modals.js`: open and close windows only with `openModal()`/`closeModal()`, which keep the browser history right (going back closes the window). Elements with `data-close-modal` close them.
- `index/fileview.js`: which files have a preview, and how each type is shown. `index/ui/previewWindow.js`: the window around it (previous/next file, zoom and its gestures, that are ours: the css turns off the ones of the browser). The window takes the size of its content: for images the script only sets `--image-width` and `--image-height`, and `preview.css` computes the rest, so the size is right before the image is loaded.
- `index/ui/editor.js`: the text editor in that window, a transparent textarea over a colored copy of the text (same font and spacing for both in `preview.css`). It gives back the line breaks and the BOM that a textarea removes. Closing goes through `confirmDiscard()`, to not lose the changes.
- `index/ui/dragDrop.js`: `makeDropTarget()` for anything that files can be dropped on.
- `index/ui/selection.js`: selected rows, changed only through `setSelectedRows()`, and the focused row, which is the keyboard cursor. With a mouse a click selects; with a finger it opens, and a long press selects (`isTouchInput` is the last used input, not the kind of device).
- `index/ui/shortcuts.js`: `SHORTCUT_GROUPS` is the only list of the keyboard shortcuts: it runs them and fills the help window.
- `index/ui/moveWindow.js`: the window to choose where to move files.
- `index/ui/linksWindow.js`: the window with the public links.
- `index/upload.js`: the upload queue. Each item of `filesToProcessList` has exactly one `status` (`UPLOAD_STATUS`), changed only through `setUploadStatus()`, which also redraws the row and the buttons. `processUploadQueue()` uploads the `queued` items one at a time. Every run has its own `AbortController`: once aborted, that run must not touch the item again, because it may already be back in the queue. Files over 10 MB use the chunked flow, smaller ones a single `/upload/file` request; both are hashed client-side first and send `relativePath` as the filename, so folder uploads keep their structure. When a dropped folder is already on the server with something else inside (`/upload/compare-folders`), `askHowToUpload()` offers to sync it: `pendingSyncs` keeps what to delete, exactly as it was shown to the user, until all the files of the folder are `done`.
- `index/ui/uploadList.js`: DOM for the upload list, its total (`getUploadTotals()`, drawn at most once per frame) and `#upload-pill`, which is on the page while the window is closed. The `data-status` attribute decides the colors and, with the css `order`, the position in the list: `uploads.css`.
- `index/utils/api.js`: requests. The generic helpers at the end (`postJSON`, `sendWithProgress`, `withRetries`) throw a `RequestError` with a `retryable` flag.
- `index/ui/files.js`: file list, columns that sort it, and the only menu of the actions (`openActionsMenu()`), for the right button and the ⋮ button of small screens.
- `index/ui/navigation.js`: path bar, tree and usage bar.
- Messages without a better place use `showToast()`/`showError()` from `page.js`, never `alert()`.

**Styles** (`static/styles`, one bundle in the order of `assets.py`): `style.css` has the variables, the controls and the structure of the page; `files.css`, `windows.css`, `uploads.css` and `preview.css` the rest. Green is for actions and progress, purple for where the user is (selection, open folder, focus, drop targets). Glass surfaces use `--glass-dense` and `--glass-blur`. The blur works only if no element around them has an opacity below 1, also during an animation; screenshots of the Firefox tool don't show it, the ones of Chromium do.

**Logo** (`static/icons`): `logo.svg` is also the one of the README, and `favicon.svg` is its duck alone: a change to the duck goes in both, and in `favicon.ico` (16, 32 and 48 px), for the browsers that can't use the svg. The README screenshots in `docs/` show made-up files.

**Smoke in the background** (`scripts/smoke`): a fluid simulation in WebGL 2. `simulation.js` runs the passes of `shaders.js`; `smoke.js` decides when it runs (`canSmokeRun()`) and what goes in it: the mouse, scrolling, dragged files, uploads (`feedSmoke()`), added or deleted files (`puffSmoke()`). The smoke of these events has its own channels in the texture, because it's much brighter than the one that is always behind the text. It's only a decoration: it lowers its quality and then turns itself off when frames are slow, and the page must work without it. After 25 seconds without input it takes the shape drawn by `figure.js`, in the element with `data-smoke-figure`, and 30 seconds later it stops until the next input.

File names can contain anything: build the DOM with `createElement()` from `page.js` (strings become text), never with `innerHTML`.

`server/config/nginx.conf` caps request bodies at 20M, so the chunk size (5 MB) and the single-request threshold (10 MB) must stay below that. It also limits the login attempts, waits for paused downloads, has no size limit for `/dav`, and contains the lines for HTTPS, commented. With HTTPS the session cookie is `Secure` (`SessionInterface`). The README contains a copy of it and of `.env.example`: keep them the same.

**JS tests** load the real scripts into the global scope with `loadScript()` from `tests/js/helpers/load.js`. Top-level `const`/`let` bindings aren't on `globalThis`, so read them with `getGlobal("name")`; stub functions from other files on `globalThis`. `tests/js/helpers/uploads.js` has a fake server that answers both `fetch` and `XMLHttpRequest`; `tests/js/helpers/page.js` loads the real `index.html` with all the scripts.

## Translations

UI strings live in `app/lang/en.json` and `it.json`, which must have the same keys. Templates read them as `translations["key"]`, scripts as `TRANSLATIONS.key` (injected in `index.html`). They are loaded when the server starts, so restart the dev server after changing them. The language comes from the `?lang=` parameter, then the session, then `DEFAULT_LANG`.
