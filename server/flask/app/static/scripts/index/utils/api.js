// Adds the parameters to an url, taking care of their special characters
function createUrl(path, params) {
  return `${path}?${new URLSearchParams(params)}`;
}

// {used_size: int, max_size: int}
function getStorage() {
  return getJSON("/storage");
}

// {files: [{name, size, file: boolean, hidden: boolean, creation_date, sort_date, path}]},
// or {not_found: true}
function loadFileList(path) {
  return getJSON(createUrl("/list", { path }));
}

// Error types: 2 not found, 3 the new path already exists
function changePath(oldPath, newPath) {
  const params = { old_path: oldPath, new_path: newPath };
  return requestJSON(createUrl("/reformat", params), { method: "POST" });
}

// Returns what could not be moved: {failed: [{path, error, type}]}, with the same types
function movePaths(paths, folder) {
  return postJSON("/move", { paths, folder });
}

// Returns what could not be deleted: {failed: [{path, error, type}]}
function deletePaths(paths) {
  return postJSON("/delete", { paths });
}

// {links: [{token, path, name, file: boolean, creation_date, downloading: boolean}]}
function loadLinks() {
  return getJSON("/links");
}

// Returns the new link, like the ones of loadLinks()
function createLink(path) {
  return postJSON("/links", { path });
}

function deleteLink(token) {
  return requestJSON(createUrl("/links", { token }), { method: "DELETE" });
}

// Error types: 1 invalid name, 2 already exists
function createFolder(path, name) {
  return requestJSON(createUrl("/new/folder", { path, name }), { method: "POST" });
}

// Error types: 1 invalid name, 2 already exists
function createFile(path, name) {
  return requestJSON(createUrl("/new/file", { path, name }), { method: "POST" });
}

// Replaces the content of an existing file. Returns {size: int}
function saveText(path, text) {
  return requestJSON(createUrl("/edit", { path }), {
    method: "POST",
    headers: { "Content-Type": "text/plain; charset=utf-8" },
    body: text,
  });
}

function getDownloadUrl(path, params = {}) {
  return createUrl("/download", { filepath: path, ...params });
}

async function loadContent(path) {
  return (await request(getDownloadUrl(path))).arrayBuffer();
}

// Checks if the files are already on the server, and if there is enough space for them.
// Query:
// {data: [{id: int, filepath: str}, ...], size: int (Total bytes)}
// Response:
// {storageError: boolean, responseJSON: [{id: int, isfolder: boolean, isfile: boolean}]}
function getAvailableFiles(query) {
  return postJSON("/upload/available-files", query);
}

// Compares the folders that are going to be uploaded to a path with the ones already there.
// folders, files: the paths of all of them, relative to that path
// Returns {existing: [names], missing: [{path, file: boolean, hidden: boolean}]}, where
// missing is what is on the server but not in the new folders
function compareFolders(path, folders, files) {
  return postJSON("/upload/compare-folders", { path, folders, files });
}

////////////////////////////////////////
// Generic requests. They throw a RequestError if something goes wrong

class RequestError extends Error {
  // status: of the response, 0 if there wasn't one
  // type: number that some endpoints use to tell their errors apart
  constructor(message, status = 0, type = null) {
    super(message);
    this.status = status;
    this.type = type;
    // True if the same request could work later. 507 means that the storage is full, and
    // waiting won't free it
    this.retryable = status === 0 || status === 429 || (status >= 500 && status !== 507);
  }
}

function createResponseError(status, body) {
  if (status === 507) return new RequestError(TRANSLATIONS.no_storage_left, status);

  try {
    const { error, type } = JSON.parse(body);
    if (error) return new RequestError(error, status, type);
  } catch (_) {
    // Not every error comes from the app, nginx answers with a html page
  }
  return new RequestError(`HTTP ${status}`, status);
}

async function request(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (_) {
    throw new RequestError(TRANSLATIONS.network_error);
  }

  if (!response.ok) {
    throw createResponseError(response.status, await response.text());
  }
  return response;
}

async function requestJSON(url, options) {
  return (await request(url, options)).json();
}

function getJSON(url) {
  return requestJSON(url);
}

function postJSON(url, data, options = {}) {
  return requestJSON(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    ...options,
  });
}

// Like a POST with fetch, which can't tell how much was already sent.
// onProgress receives a number from 0 to 1
function sendWithProgress(url, body, onProgress, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();

    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    signal.addEventListener("abort", abort);

    xhr.open("POST", url);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(createResponseError(xhr.status, xhr.responseText));
    };
    xhr.onerror = () => reject(new RequestError(TRANSLATIONS.network_error));
    xhr.onabort = () => reject(signal.reason);
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    xhr.send(body);
  });
}

// Waits for the given time, or throws as soon as the signal is aborted
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();

    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort);
  });
}

const MAX_RETRIES = 8;
const BASE_RETRY_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 10000;

// Repeats a request that failed for a temporary problem, waiting longer every time
async function withRetries(request, signal) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();

    try {
      return await request();
    } catch (error) {
      if (!error.retryable || attempt === MAX_RETRIES) throw error;

      const delay = Math.min(BASE_RETRY_DELAY_MS * 2 ** attempt, MAX_RETRY_DELAY_MS);
      // A random wait, so that parallel requests don't retry all at the same time
      await sleep(delay * (0.5 + Math.random() * 0.5), signal);
    }
  }
}
