// Upload queue: what gets uploaded, in which order, and how.
// How it is shown on the page is in ui/uploadList.js

// Every file in the upload list is in exactly one of these states
const UPLOAD_STATUS = Object.freeze({
  QUEUED: "queued", // Ready, waiting for its turn
  EXISTS: "exists", // Already on the server, the user has to confirm the overwrite
  BLOCKED: "blocked", // Can't be uploaded at all
  HASHING: "hashing",
  UPLOADING: "uploading",
  MERGING: "merging", // Everything was sent, the server is assembling the file
  DONE: "done",
  ERROR: "error",
  CANCELLED: "cancelled",
});

// What to do with a dropped folder, if the one on the server has something else inside
const UPLOAD_CHOICE = Object.freeze({
  UPLOAD: "upload", // Like any other file: the ones already there are replaced one by one
  SYNC: "sync", // The folder on the server becomes the same
  CANCEL: "cancel",
});

const PENDING_STATUSES = [
  UPLOAD_STATUS.QUEUED,
  UPLOAD_STATUS.HASHING,
  UPLOAD_STATUS.UPLOADING,
  UPLOAD_STATUS.MERGING,
];

// Everything that is not on the server yet, also what waits for the user
const UNFINISHED_STATUSES = Object.values(UPLOAD_STATUS).filter(
  (status) => status !== UPLOAD_STATUS.DONE
);

const RETRYABLE_STATUSES = [UPLOAD_STATUS.ERROR, UPLOAD_STATUS.CANCELLED];

const CHUNK_SIZE = 5 * 1024 * 1024; // The server response takes precedence
const CHUNKED_THRESHOLD = 10 * 1024 * 1024; // Larger files are uploaded in chunks
const MAX_PARALLEL_CHUNKS = 3;
const MERGE_POLL_DELAY_MS = 500;

const HASH_CHUNK_SIZE = 1024 * 1024;
const HASH_CHUNKED_THRESHOLD = 50 * 1024 * 1024; // Larger files are not hashed in one go

let filesToProcessList = [];
let currentFileID = 1;

// True while the upload queue is being drained, to avoid concurrent runs
let isProcessing = false;

// The folders that have to become the same as the ones of the user. What is only on the server
// is deleted when all of their files are uploaded: {items, missingPaths}
let pendingSyncs = [];

// Ids of the chunked uploads that are open on the server, to cancel them if the page is closed
const activeChunkedUploads = new Set();

////////////////////////////////////////
// Upload list

function createUploadItem(file, basePath) {
  const item = {
    id: currentFileID++,
    file: file,
    path: basePath,
    // Files that come from a folder keep their position inside of it
    relativePath: file.droppedPath || file.webkitRelativePath || file.name,
    status: UPLOAD_STATUS.QUEUED,
    error: null,
    abortController: null,
  };
  item.row = createUploadRow(item);
  return item;
}

// An element of the list that only shows an error, without any file to upload
function createBlockedItem(message) {
  const item = createUploadItem({ name: message, size: 0 }, "/");
  setUploadStatus(item, UPLOAD_STATUS.BLOCKED);
  return item;
}

function setUploadStatus(item, status, error = null) {
  item.status = status;
  item.error = error;
  renderUploadStatus(item);
  updateUploadButtons();
}

function hasStatus(item, statuses) {
  return statuses.includes(item.status);
}

function hasPendingUploads() {
  return filesToProcessList.some((item) => hasStatus(item, PENDING_STATUSES));
}

// Puts files that are waiting for the user (overwrite or retry) in the queue
function queueUploads(items) {
  items.forEach((item) => setUploadStatus(item, UPLOAD_STATUS.QUEUED));
  return processUploadQueue();
}

// Stops files that are waiting or uploading. They stay in the list and can be retried
function cancelUploads(items) {
  items
    .filter((item) => hasStatus(item, PENDING_STATUSES))
    .forEach((item) => {
      const abortController = item.abortController;
      item.abortController = null;
      setUploadStatus(item, UPLOAD_STATUS.CANCELLED);
      abortController?.abort();
    });
}

function addToUploadList(items) {
  filesToProcessList = filesToProcessList.concat(items);
  displayUploadList();
}

function removeUploads(items) {
  const removed = new Set(items);
  filesToProcessList = filesToProcessList.filter((item) => !removed.has(item));
  displayUploadList();
}

// Empties the queue: what is being uploaded stops, and nothing waits for the user anymore
function clearUploads(items) {
  cancelUploads(items);
  removeUploads(items);
}

// Removes the files that need nothing else from the user
function clearFinishedUploads() {
  filesToProcessList = filesToProcessList.filter(
    (item) => !hasStatus(item, [UPLOAD_STATUS.DONE, UPLOAD_STATUS.BLOCKED])
  );
}

////////////////////////////////////////
// Queue

// Returns the next file in the list that is ready to be uploaded
function getNextReadyFile() {
  return filesToProcessList.find((item) => item.status === UPLOAD_STATUS.QUEUED);
}

// Uploads all the files that are ready, one at a time, then stops.
// It gets restarted every time a new file becomes ready for upload.
async function processUploadQueue() {
  if (isProcessing) return;

  isProcessing = true;

  try {
    while (getNextReadyFile() || pendingSyncs.some(isReadyToFinish)) {
      let hasChanged = false;
      let item;

      while ((item = getNextReadyFile())) {
        await uploadItem(item);
        if (item.status === UPLOAD_STATUS.DONE) hasChanged = true;
      }

      for (const sync of pendingSyncs.filter(isReadyToFinish)) {
        await finishSync(sync);
        hasChanged = true;
      }

      // More files may become ready during this, so check the queue again after it
      if (hasChanged) await reloadFilesRequest();
    }
  } finally {
    isProcessing = false;
  }
}

// If a file could not be uploaded nothing is deleted, unless it works with another try
function isReadyToFinish({ items }) {
  return items.every((item) => item.status === UPLOAD_STATUS.DONE);
}

async function finishSync(sync) {
  pendingSyncs = pendingSyncs.filter((other) => other !== sync);
  if (sync.missingPaths.length === 0) return;

  try {
    const { failed } = await deletePaths(sync.missingPaths);
    showFailure(failed);
  } catch (error) {
    showError(error);
  }
}

// Uploads a file and updates its status. Never throws, errors are shown in the list
async function uploadItem(item) {
  const abortController = new AbortController();
  const signal = abortController.signal;
  item.abortController = abortController;

  // If the upload is cancelled its status was already changed by cancelUploads, and the file
  // may even be back in the queue: from then on this run must not touch the item anymore
  const setStatus = (status, error) => {
    if (!signal.aborted) setUploadStatus(item, status, error);
  };
  const onProgress = (fraction) => {
    if (!signal.aborted) renderUploadProgress(item, fraction);
  };

  try {
    setStatus(UPLOAD_STATUS.HASHING);
    scrollToUpload(item);
    const hash = await computeFileHash(item.file, onProgress, signal);
    signal.throwIfAborted();

    setStatus(UPLOAD_STATUS.UPLOADING);
    if (item.file.size > CHUNKED_THRESHOLD) {
      const onMerging = () => setStatus(UPLOAD_STATUS.MERGING);
      await uploadInChunks(item, hash, onProgress, onMerging, signal);
    } else {
      await uploadInOneRequest(item, hash, onProgress, signal);
    }

    setStatus(UPLOAD_STATUS.DONE);
  } catch (error) {
    if (signal.aborted) return;
    console.error(error);
    setStatus(UPLOAD_STATUS.ERROR, error.message);
  } finally {
    if (item.abortController === abortController) item.abortController = null;
  }
}

////////////////////////////////////////
// Hash

// Computes the SHA-256 of a file, reading large ones piece by piece to keep memory usage low.
// crypto.subtle is faster but it only exists on HTTPS or localhost, and can't be interrupted
async function computeFileHash(file, onProgress, signal) {
  if (file.size <= HASH_CHUNKED_THRESHOLD && globalThis.crypto?.subtle) {
    const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(hash), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
  }

  const hasher = sha256.create();
  let lastYield = performance.now();

  for (let offset = 0; offset < file.size; offset += HASH_CHUNK_SIZE) {
    signal.throwIfAborted();

    const chunk = file.slice(offset, offset + HASH_CHUNK_SIZE);
    hasher.update(new Uint8Array(await chunk.arrayBuffer()));
    onProgress(Math.min((offset + HASH_CHUNK_SIZE) / file.size, 1));

    // Keep the page responsive. Timers are slowed down in background tabs, so skip it there
    if (!document.hidden && performance.now() - lastYield > 50) {
      await sleep(0, signal);
      lastYield = performance.now();
    }
  }

  return hasher.hex();
}

////////////////////////////////////////
// Transfer

function uploadInOneRequest(item, hash, onProgress, signal) {
  const formData = new FormData();
  formData.append("file", item.file, item.relativePath);

  const url = `/upload/file?path=${encodeURIComponent(item.path)}&expected_hash=${hash}`;
  return sendWithProgress(url, formData, onProgress, signal);
}

async function uploadInChunks(item, hash, onProgress, onMerging, signal) {
  // Not interrupted by the signal: the id is needed to cancel the upload on the server
  const { upload_id, chunk_size, total_chunks } = await postJSON("/upload/initiate", {
    filename: item.relativePath,
    total_size: item.file.size,
    target_path: item.path,
    expected_hash: hash,
    chunk_size: CHUNK_SIZE,
  });
  activeChunkedUploads.add(upload_id);

  try {
    signal.throwIfAborted();
    await sendChunks(item.file, upload_id, chunk_size, total_chunks, onProgress, signal);

    onMerging();
    await withRetries(() => postJSON("/upload/complete", { upload_id }), signal);
    await waitForMerge(upload_id, signal);
  } catch (error) {
    // Free the space taken on the server by the chunks. No need to wait for it
    cancelOnServer(upload_id);
    throw error;
  } finally {
    activeChunkedUploads.delete(upload_id);
  }
}

// Sends all the chunks, a few at a time. If one fails the others are stopped
async function sendChunks(file, uploadId, chunkSize, totalChunks, onProgress, signal) {
  const stopController = new AbortController();
  const stop = () => stopController.abort();
  signal.addEventListener("abort", stop);

  const sentBytes = new Array(totalChunks).fill(0);
  let nextChunk = 0;

  const sendChunk = (index) => {
    const chunk = file.slice(index * chunkSize, (index + 1) * chunkSize);
    const onChunkProgress = (fraction) => {
      sentBytes[index] = chunk.size * fraction;
      onProgress(sentBytes.reduce((total, bytes) => total + bytes, 0) / file.size);
    };
    const url = `/upload/chunk?upload_id=${uploadId}&chunk_index=${index}`;
    return sendWithProgress(url, chunk, onChunkProgress, stopController.signal);
  };

  const sendNextChunks = async () => {
    while (nextChunk < totalChunks) {
      const index = nextChunk++;
      await withRetries(() => sendChunk(index), stopController.signal);
    }
  };

  try {
    // Rejects with the first error, which is the real one: the others are caused by the stop
    await Promise.all(Array.from({ length: MAX_PARALLEL_CHUNKS }, sendNextChunks));
  } finally {
    stop();
    signal.removeEventListener("abort", stop);
  }
}

// The server merges the chunks in background, so its result has to be polled
async function waitForMerge(uploadId, signal) {
  while (true) {
    await sleep(MERGE_POLL_DELAY_MS, signal);

    const upload = await withRetries(
      () => getJSON(`/upload/status?upload_id=${uploadId}`),
      signal
    );

    if (upload.status === "completed") return;
    if (upload.status === "error") throw new Error(upload.error);
  }
}

// keepalive lets the request finish even if the page is being closed
function cancelOnServer(uploadId) {
  return postJSON("/upload/cancel", { upload_id: uploadId }, { keepalive: true }).catch(
    (error) => console.warn("Upload not cancelled on the server", error)
  );
}

////////////////////////////////////////
// Adding files

// Adds the files selected by the user to the list, and starts uploading them.
// missingPaths: only to sync folders, what to delete from the server at the end
async function onFileSelect(basePath, files, missingPaths = null) {
  if (files.length === 0 && !missingPaths) return;

  const BATCH_SIZE = 50;
  const preparingRow = showPreparingRow();
  let items = [];

  try {
    for (const file of files) {
      items.push(createUploadItem(file, basePath));

      // Avoid freezing the page with a lot of files
      if (items.length % BATCH_SIZE === 0) await sleep(0);
    }

    // Before the check, which returns only an error if there is not enough space: then these
    // are never uploaded, and nothing is deleted
    const folderItems = items.filter(isInFolder);
    items = await checkAvailability(items);

    if (missingPaths) {
      // The user already chose to replace what is in the folders
      folderItems
        .filter((item) => item.status === UPLOAD_STATUS.EXISTS)
        .forEach((item) => setUploadStatus(item, UPLOAD_STATUS.QUEUED));
      pendingSyncs.push({ items: folderItems, missingPaths });
    }
  } catch (error) {
    console.error(error);
    // Without the check existing files could be overwritten, so don't upload anything
    items = [createBlockedItem(TRANSLATIONS.error_preparing_file_upload)];
  } finally {
    preparingRow.remove();
  }

  addToUploadList(items);
  await processUploadQueue();
}

function isInFolder(item) {
  return item.relativePath.includes("/");
}

// Asks the server which files are already there and if there is enough space.
// Returns the items to show in the list
async function checkAvailability(items) {
  const response = await getAvailableFiles({
    data: items.map((item) => ({
      id: item.id,
      filepath: `${item.path}/${item.relativePath}`,
    })),
    size: items.reduce((total, item) => total + item.file.size, 0),
  });

  if (response.storageError) return [createBlockedItem(TRANSLATIONS.no_storage_left)];

  const itemsById = new Map(items.map((item) => [item.id, item]));
  for (const { id, isfolder } of response.responseJSON) {
    const item = itemsById.get(id);
    if (isfolder) {
      setUploadStatus(item, UPLOAD_STATUS.BLOCKED, TRANSLATIONS.upload_folder_conflict);
    } else {
      setUploadStatus(item, UPLOAD_STATUS.EXISTS);
    }
  }

  return items;
}

// Returns all the files of a dropped file or folder, also from its subfolders.
// The browser doesn't set webkitRelativePath on them, so their path is saved in droppedPath.
// folders: list where the paths of the folders are added
async function readDroppedEntry(entry, folders) {
  const path = entry.fullPath.replace(/^\/+/, "");
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    file.droppedPath = path;
    return [file];
  }
  folders.push(path);

  // Some browsers return at most 100 elements at a time, so read until there is nothing left
  const reader = entry.createReader();
  const children = [];
  let batch;
  do {
    batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    children.push(...batch);
  } while (batch.length > 0);

  return (
    await Promise.all(children.map((child) => readDroppedEntry(child, folders)))
  ).flat();
}

// Uploads the files and folders dropped by the user to the given path
async function uploadFilesFromDragEvent(event, filepath) {
  // To be read before waiting for anything, the browser clears the event right after it
  const entries = Array.from(event.dataTransfer.items, (item) =>
    item.webkitGetAsEntry()
  ).filter((entry) => entry);

  openUploadWindow(filepath);

  const folders = [];
  let files;
  try {
    files = (
      await Promise.all(entries.map((entry) => readDroppedEntry(entry, folders)))
    ).flat();
  } catch (error) {
    console.error(error);
    addToUploadList([createBlockedItem(TRANSLATIONS.error_reading_file)]);
    return;
  }

  if (folders.length === 0) return onFileSelect(filepath, files);

  let comparison;
  try {
    const paths = files.map((file) => file.droppedPath);
    comparison = await compareFolders(filepath, folders, paths);
  } catch (error) {
    console.error(error);
    addToUploadList([createBlockedItem(TRANSLATIONS.error_preparing_file_upload)]);
    return;
  }

  // Without anything to delete, a sync would be the same as an upload
  const { existing, missing } = comparison;
  const choice =
    missing.length > 0 ? await askHowToUpload(existing, missing) : UPLOAD_CHOICE.UPLOAD;
  if (choice === UPLOAD_CHOICE.CANCEL) return;

  const isSync = choice === UPLOAD_CHOICE.SYNC;
  await onFileSelect(filepath, files, isSync ? missing.map(({ path }) => path) : null);
}

////////////////////////////////////////
// Leaving the page

// Warn the user if there are files still uploading
window.addEventListener("beforeunload", (event) => {
  if (!hasPendingUploads()) return;

  event.preventDefault();
  event.returnValue = TRANSLATIONS.page_reload_confirm;
});

// Only when the page is really closed: on beforeunload the user can still choose to stay
window.addEventListener("pagehide", () => {
  activeChunkedUploads.forEach(cancelOnServer);
});
