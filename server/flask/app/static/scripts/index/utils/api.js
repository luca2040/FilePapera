// Fetches the storage from server.
// Relevant server logic:
// return jsonify({"used_size": size, "max_size": max_size}), 200
async function getStorage() {
  const url = "/storage";

  try {
    const response = await fetch(url);
    if (!response.ok) {
      const errorText = `${TRANSLATIONS.error} ${response.status} - ${response.statusText}`;
      alert(errorText);
      window.location.reload();
      return;
    }
    const data = await response.json();
    return data;
  } catch (error) {
    alert(`${TRANSLATIONS.problem_occurred} ${error.message}`);
    window.location.reload();
  }

  return null;
}

// Requests the server to replace a path with another.
// Both for renaming and moving files/folders
async function reformatRequest(old_path, new_path) {
  const url = `/reformat?old_path=${encodeURIComponent(
    old_path
  )}&new_path=${encodeURIComponent(new_path)}`;

  try {
    const response = await fetch(url);
    return response;
  } catch (error) {
    alert(`${TRANSLATIONS.problem_occurred} ${error.message}`);
    window.location.reload();
  }

  return null;
}

// Requests the server to delete a file or folder at the given path
async function deleteElement(path) {
  const url = `/delete?target=${encodeURIComponent(path)}`;

  try {
    const response = await fetch(url, { method: "DELETE" });
    if (!response.ok) {
      const errorText = `${TRANSLATIONS.error} ${response.status} - ${response.statusText}`;
      alert(errorText);
      window.location.reload();
      return;
    }
    const data = await response.json();
    return data;
  } catch (error) {
    alert(`${TRANSLATIONS.problem_occurred} ${error.message}`);
    window.location.reload();
  }

  return null;
}

// Requests the server to create a new folder at the given path with the given name
async function createFolder(basePath, name) {
  const url = `/new/folder?path=${encodeURIComponent(
    basePath
  )}&name=${encodeURIComponent(name)}`;

  try {
    const response = await fetch(url, { method: "POST" });
    return response;
  } catch (error) {
    alert(`${TRANSLATIONS.problem_occurred} ${error.message}`);
    window.location.reload();
  }

  return null;
}

// Requests the server to check if the files given in the query are already there, and also if the size is not overflowing the limit when uploading
// Query:
// {data: [{id: int, filepath: str}, ...]}, size: int (Total bytes)}
// Response:
// response = {
//   "message": "done",
//   "storageError": size_error (boolean),
//   "responseJSON": [{id: int, isfolder: boolean, isfile: boolean}],
// }
function getAvailableFiles(query) {
  return postJSON("/upload/available-files", query);
}

// Requests the server to list all files and folders in the given path, then returns the JSON response
async function loadFileList(filePath) {
  const url = `/list?path=${encodeURIComponent(filePath)}`;

  try {
    const response = await fetch(url);
    if (!response.ok) {
      const errorText = `Errore: ${response.status} - ${response.statusText}`;
      alert(errorText);
      window.location.reload();
      return;
    }
    const data = await response.json();
    return data;
  } catch (error) {
    alert(`${TRANSLATIONS.problem_occurred} ${error.message}`);
    window.location.reload();
  }

  return null;
}

// Fetches text at the given path from server
async function fetchText(path) {
  const response = await fetch(path);

  if (response.status !== 200) {
    alert(TRANSLATIONS.error_during_request);
    window.location.reload();
  }

  return await response.text();
}

////////////////////////////////////////
// Generic requests, used for uploads. They throw a RequestError if something goes wrong

class RequestError extends Error {
  // retryable: true if the same request could work later
  constructor(message, retryable = false) {
    super(message);
    this.retryable = retryable;
  }
}

function createResponseError(status, body) {
  // 507 means that the storage is full, and waiting won't free it
  if (status === 507) return new RequestError(TRANSLATIONS.no_storage_left);

  let message = `HTTP ${status}`;
  try {
    message = JSON.parse(body).error || message;
  } catch (_) {
    // Not every error comes from the app, nginx answers with a html page
  }
  return new RequestError(message, status >= 500 || status === 429);
}

async function requestJSON(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (_) {
    throw new RequestError(TRANSLATIONS.network_error, true);
  }

  if (!response.ok) {
    throw createResponseError(response.status, await response.text());
  }
  return response.json();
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
    xhr.onerror = () => reject(new RequestError(TRANSLATIONS.network_error, true));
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
