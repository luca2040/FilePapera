// The list of files in the upload window. Its logic is in upload.js

// Creates the element of a file in the list
function createUploadRow(item) {
  const position = item.relativePath.lastIndexOf("/") + 1;
  const [folder, fileName] = [
    item.relativePath.slice(0, position),
    item.relativePath.slice(position),
  ];

  const progressBar = createElement("div", "upload-row-progress");
  const name = createElement(
    "div",
    "upload-row-name",
    createElement("span", "upload-row-folder", folder),
    createElement("span", "", fileName)
  );
  name.title = item.relativePath;
  const statusText = createElement("div", "upload-row-status");

  const retryButton = createElement("button", "view-button warning");
  retryButton.onclick = () => queueUploads([item]);
  const removeButton = createElement("button", "view-button", createElement("i", "fa fa-xmark"));

  const container = createElement(
    "div",
    "upload-row",
    progressBar,
    createElement("div", "upload-row-icon", createFileIcon(fileName)),
    name,
    statusText,
    retryButton,
    removeButton
  );

  item.row = { container, progressBar, statusText, retryButton, removeButton };
  renderUploadStatus(item);

  return item.row;
}

function setButtonLabel(button, label) {
  button.title = label;
  button.ariaLabel = label;
}

// Updates the element of a file after its status changed. Colors are in the css
function renderUploadStatus(item) {
  const { container, progressBar, statusText, retryButton, removeButton } = item.row;
  const isPending = hasStatus(item, PENDING_STATUSES);
  const isOverwrite = item.status === UPLOAD_STATUS.EXISTS;

  container.dataset.status = item.status;
  statusText.textContent =
    item.error || TRANSLATIONS[`upload_status_${item.status}`] || "";

  retryButton.hidden = !isOverwrite && !hasStatus(item, RETRYABLE_STATUSES);
  retryButton.replaceChildren(
    createElement("i", `fa ${isOverwrite ? "fa-right-left" : "fa-rotate-right"}`)
  );
  setButtonLabel(
    retryButton,
    isOverwrite ? TRANSLATIONS.overwrite_label : TRANSLATIONS.retry_label
  );

  removeButton.hidden = item.status === UPLOAD_STATUS.DONE;
  removeButton.onclick = () => (isPending ? cancelUploads([item]) : removeUploads([item]));
  setButtonLabel(
    removeButton,
    isPending ? TRANSLATIONS.cancel_label : TRANSLATIONS.remove_label
  );

  // Only what was sent counts for the total
  item.progress = hasStatus(item, [UPLOAD_STATUS.MERGING, UPLOAD_STATUS.DONE]) ? 1 : 0;
  if (item.status === UPLOAD_STATUS.DONE) settleUpload(item);
  else container.classList.remove("settled");
  if (item.status === UPLOAD_STATUS.UPLOADING) feedSmoke();
  updateUploadSummary();

  // Every phase starts from an empty bar. Without disabling the animation it would be seen
  // going backwards from the end of the previous phase
  const isComplete = hasStatus(item, [UPLOAD_STATUS.MERGING, UPLOAD_STATUS.DONE]);
  if (!isComplete) {
    progressBar.style.transition = "none";
    progressBar.style.transform = "translateX(-100%)";
    progressBar.getBoundingClientRect(); // Applies the style now
    progressBar.style.transition = "";
  } else {
    progressBar.style.transform = "translateX(0%)";
  }
}

// Updates the progress bar of a file, from 0 to 1
function renderUploadProgress(item, fraction) {
  const { progressBar, statusText } = item.row;
  const label = TRANSLATIONS[`upload_status_${item.status}`];

  progressBar.style.transform = `translateX(${(fraction - 1) * 100}%)`;
  statusText.textContent = `${label} ${Math.floor(fraction * 100)}%`;

  if (item.status !== UPLOAD_STATUS.UPLOADING) return;
  item.progress = fraction;
  updateUploadSummary();
  feedSmoke();
}

const SETTLE_DELAY_MS = 700;

// The uploads that were just completed
let settlingUploads = [];
let settleTimer = null;

// In the list the uploaded files go below the other ones (the order is in the css), but only
// after a moment, or it would not be possible to see that they are done
function settleUpload(item) {
  settlingUploads.push(item);
  settleTimer ??= setTimeout(() => {
    const settled = settlingUploads.filter(({ status }) => status === UPLOAD_STATUS.DONE);
    settlingUploads = [];
    settleTimer = null;

    const rows = document.querySelectorAll("#new-files-uploading-list > .upload-row");
    const settle = () => settled.forEach(({ row }) => row.container.classList.add("settled"));
    // With a lot of files there is no time to look at each one
    if (rows.length > 300 || !isWindowOpen("upload-file-modal")) settle();
    else animateMove(Array.from(rows), settle);
  }, SETTLE_DELAY_MS);
}

// Keeps the file that is being uploaded visible in the list
function scrollToUpload(item) {
  item.row.container.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// Shows that the selected files are being checked. Returns the element, to be removed when done
function showPreparingRow() {
  const row = createElement("div", "upload-row preparing", TRANSLATIONS.preparing_files);
  document.getElementById("new-files-uploading-list").appendChild(row);
  return row;
}

// The questions still without an answer. They stay in the list also if the window is closed
let uploadQuestions = [];

// Asks what to do with folders that are already on the server. Returns an UPLOAD_CHOICE.
// missing: what a sync would delete, see compareFolders()
function askHowToUpload(folders, missing) {
  return new Promise((resolve) => {
    const createButton = (label, choice, className = "") => {
      const button = createElement("button", `button ${className}`, label);
      button.onclick = () => {
        uploadQuestions = uploadQuestions.filter((other) => other !== question);
        question.remove();
        resolve(choice);
      };
      return button;
    };
    const uploadButton = createButton(TRANSLATIONS.only_upload_label, UPLOAD_CHOICE.UPLOAD);

    const question = createElement(
      "div",
      "sync-question",
      createElement("div", "sync-question-title", TRANSLATIONS.folder_already_there),
      ...folders.map((name) => createElement("div", "add-folder-icon", name)),
      createElement("p", "", TRANSLATIONS.only_upload_help),
      createElement(
        "p",
        "",
        `${TRANSLATIONS.sync_help} ${TRANSLATIONS.sync_deletes}`
      ),
      createElement(
        "div",
        "sync-missing scrollable",
        ...missing.map(({ path, file, hidden }) => {
          const icon = file ? "add-file-icon" : "add-folder-icon";
          return createElement("div", hidden ? `${icon} hidden-file` : icon, path);
        })
      ),
      createElement(
        "div",
        "sync-buttons",
        uploadButton,
        createButton(TRANSLATIONS.sync_label, UPLOAD_CHOICE.SYNC, "dangerous"),
        createButton(TRANSLATIONS.cancel_label, UPLOAD_CHOICE.CANCEL)
      )
    );

    uploadQuestions.push(question);
    displayUploadList();
    if (isWindowOpen("upload-file-modal")) uploadButton.focus();
  });
}

// Updates the whole list, when files are added or removed
function displayUploadList() {
  const list = document.getElementById("new-files-uploading-list");
  list.replaceChildren(
    ...uploadQuestions,
    ...filesToProcessList.map((item) => item.row.container)
  );
  updateUploadButtons();
  updateUploadSummary();
}

// Updates the buttons that act on all the files. Each one is visible only if it has something to do
function updateUploadButtons() {
  const buttons = [
    {
      id: "main-replace-button",
      label: TRANSLATIONS.overwrite_all_label,
      statuses: [UPLOAD_STATUS.EXISTS],
      action: queueUploads,
    },
    {
      id: "main-retry-button",
      label: TRANSLATIONS.retry_all_label,
      statuses: RETRYABLE_STATUSES,
      action: queueUploads,
    },
    {
      id: "main-cancel-button",
      label: TRANSLATIONS.cancel_all_label,
      statuses: UNFINISHED_STATUSES,
      action: clearUploads,
    },
  ];

  for (const { id, label, statuses, action } of buttons) {
    const button = document.getElementById(id);
    const isUseful = filesToProcessList.some((item) => hasStatus(item, statuses));

    button.style.display = isUseful ? "flex" : "none";
    button.textContent = label;
    button.onclick = () =>
      action(filesToProcessList.filter((item) => hasStatus(item, statuses)));
  }
}

////////////////////////////////////////
// Total: in the window, and in the pill that is on the page while the window is closed

const SPEED_PERIOD_MS = 6000;
const PILL_DONE_MS = 5000;

// How much was sent at different times, to compute the speed: {time, bytes}
let speedSamples = [];

let isSummaryScheduled = false;
let pillTimer = null;

// The result of the last getUploadTotals()
let uploadTotals = { isRunning: false };

function getUploadTotals() {
  const totals = { current: 0, total: 0, sentBytes: 0, totalBytes: 0, toCheck: 0 };
  let weight = 0;
  let sentWeight = 0;

  for (const item of filesToProcessList) {
    if (hasStatus(item, [UPLOAD_STATUS.EXISTS, UPLOAD_STATUS.ERROR, UPLOAD_STATUS.BLOCKED])) {
      totals.toCheck++;
    }
    const isDone = item.status === UPLOAD_STATUS.DONE;
    if (!isDone && !hasStatus(item, PENDING_STATUSES)) continue;

    const { size } = item.file;
    totals.total++;
    if (isDone) totals.current++;
    totals.sentBytes += size * item.progress;
    totals.totalBytes += size;
    // The empty files count too
    weight += size + 1;
    sentWeight += (size + 1) * item.progress;
  }

  totals.isRunning = totals.current < totals.total;
  totals.fraction = weight > 0 ? sentWeight / weight : 0;
  if (totals.isRunning) totals.current++; // The one that is being uploaded
  return totals;
}

// Bytes per second in the last seconds, or null if it's too soon to know it
function getUploadSpeed({ isRunning, sentBytes }) {
  const time = performance.now();
  const last = speedSamples.at(-1);
  if (!isRunning || (last && sentBytes < last.bytes)) speedSamples = [];
  if (!isRunning) return null;

  if (!last || time - last.time > 200) speedSamples.push({ time, bytes: sentBytes });
  speedSamples = speedSamples.filter((sample) => time - sample.time < SPEED_PERIOD_MS);
  const first = speedSamples[0];
  if (!first || time - first.time < 1000) return null;
  return ((sentBytes - first.bytes) / (time - first.time)) * 1000;
}

// Example: "2 min", in the language of the page
function formatDuration(seconds) {
  const [value, unit] =
    seconds < 60
      ? [Math.max(5, Math.ceil(seconds / 5) * 5), "second"]
      : seconds < 3600
      ? [Math.round(seconds / 60), "minute"]
      : [Math.round(seconds / 360) / 10, "hour"];
  return new Intl.NumberFormat(document.documentElement.lang || "en", {
    style: "unit",
    unit,
  }).format(value);
}

function getSummaryDetails(totals) {
  const details = [];
  const speed = getUploadSpeed(totals);

  if (totals.isRunning) {
    details.push(
      fillText(TRANSLATIONS.upload_total_size, {
        sent: formatFileSize(totals.sentBytes),
        total: formatFileSize(totals.totalBytes),
      })
    );
    if (speed) {
      const time = formatDuration((totals.totalBytes - totals.sentBytes) / speed);
      details.push(`${formatFileSize(speed)}/s`);
      details.push(fillText(TRANSLATIONS.upload_time_left, { time }));
    }
  } else if (totals.total > 0) {
    details.push(formatFileSize(totals.totalBytes));
  }
  return details;
}

// At most once per frame, because it can be called for every piece of many files
function updateUploadSummary() {
  if (isSummaryScheduled) return;
  isSummaryScheduled = true;
  requestAnimationFrame(() => {
    isSummaryScheduled = false;
    renderUploadSummary();
  });
}

function renderUploadSummary() {
  const wasRunning = uploadTotals.isRunning;
  const totals = (uploadTotals = getUploadTotals());
  const { isRunning, fraction, total, toCheck } = totals;
  const summary = document.getElementById("upload-summary");

  summary.hidden = filesToProcessList.length === 0;
  summary.classList.toggle("no-total", total === 0);
  summary.classList.toggle("running", isRunning);
  document.getElementById("upload-summary-title").textContent = getSummaryTitle(totals);
  document
    .getElementById("upload-summary-details")
    .replaceChildren(
      ...getSummaryDetails(totals).map((detail) => createElement("span", "", detail)),
      ...(toCheck > 0 && total > 0 ? [createToCheckText(toCheck)] : [])
    );
  document.getElementById("upload-total-progress").style.transform = `scaleX(${fraction})`;

  if (wasRunning && !isRunning && total > 0) {
    clearTimeout(pillTimer);
    pillTimer = setTimeout(() => {
      pillTimer = null;
      updateUploadPill();
    }, PILL_DONE_MS);
    updateUploadPill();
    const pill = document.getElementById("upload-pill");
    if (pill.hidden) puffSmokeAround(summary.closest(".window"), "green");
    else puffSmoke(pill, "green", 1.5);
  } else {
    updateUploadPill();
  }
}

function getSummaryTitle({ isRunning, current, total, toCheck }) {
  if (total === 0 && toCheck === 0) return TRANSLATIONS.upload_status_cancelled;
  if (total === 0) return fillText(TRANSLATIONS.upload_to_check, { count: toCheck });
  return fillText(
    isRunning ? TRANSLATIONS.upload_total_running : TRANSLATIONS.upload_total_done,
    { current, total }
  );
}

function createToCheckText(count) {
  return createElement(
    "span",
    "to-check",
    fillText(TRANSLATIONS.upload_to_check, { count })
  );
}

// Visible while there is something to know about the uploads and their window is closed
function updateUploadPill() {
  const pill = document.getElementById("upload-pill");
  const { isRunning, fraction, total, toCheck } = uploadTotals;
  const isJustDone = pillTimer !== null && total > 0;
  const hasQuestions = uploadQuestions.length > 0;
  const needsUser = !isRunning && (toCheck > 0 || hasQuestions);

  pill.hidden = isModalOpen() || !(isRunning || needsUser || isJustDone);
  if (pill.hidden) return;

  pill.dataset.state = isRunning ? "running" : needsUser ? "warning" : "done";
  pill.querySelector("i").className = `fa ${
    isRunning ? "fa-arrow-up" : needsUser ? "fa-exclamation" : "fa-check"
  }`;
  document
    .getElementById("upload-pill-ring")
    .style.setProperty("--progress", isRunning ? fraction : 1);
  document.getElementById("upload-pill-text").textContent =
    needsUser && hasQuestions && toCheck === 0
      ? TRANSLATIONS.folder_already_there.replace(/:$/, "")
      : needsUser
      ? fillText(TRANSLATIONS.upload_to_check, { count: toCheck })
      : getSummaryTitle(uploadTotals);
}
