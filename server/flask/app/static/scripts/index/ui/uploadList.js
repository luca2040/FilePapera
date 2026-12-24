// The list of files in the upload window. Its logic is in upload.js

// Creates the element of a file in the list
function createUploadRow(item) {
  const container = document.createElement("div");
  container.className = "file-container modal-upload upload-row";

  const progressBar = document.createElement("div");
  progressBar.className = "upload-row-progress";

  const name = document.createElement("div");
  name.className = "upload-row-name add-file-icon";
  name.textContent = item.relativePath;

  const statusText = document.createElement("div");
  statusText.className = "upload-row-status";

  const retryButton = document.createElement("button");
  retryButton.className = "file-action-button replace-files-colored";
  retryButton.onclick = () => queueUploads([item]);

  const removeButton = document.createElement("button");
  removeButton.className = "file-action-button cancel-files-colored";
  removeButton.innerHTML = '<i class="fa-solid fa-xmark"></i>';

  container.append(progressBar, name, statusText, retryButton, removeButton);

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
  retryButton.innerHTML = `<i class="fa-solid ${isOverwrite ? "fa-right-left" : "fa-rotate-right"}"></i>`;
  setButtonLabel(
    retryButton,
    isOverwrite ? TRANSLATIONS.overwrite_label : TRANSLATIONS.retry_label
  );

  removeButton.hidden = item.status === UPLOAD_STATUS.DONE;
  removeButton.onclick = () => (isPending ? cancelUploads([item]) : removeUpload(item));
  setButtonLabel(
    removeButton,
    isPending ? TRANSLATIONS.cancel_label : TRANSLATIONS.remove_label
  );

  // Every phase starts from an empty bar. Without disabling the animation it would be seen
  // going backwards from the end of the previous phase
  const isComplete = hasStatus(item, [UPLOAD_STATUS.MERGING, UPLOAD_STATUS.DONE]);
  if (!isComplete) {
    progressBar.style.transition = "none";
    progressBar.style.transform = "scaleX(0)";
    progressBar.getBoundingClientRect(); // Applies the style now
    progressBar.style.transition = "";
  } else {
    progressBar.style.transform = "scaleX(1)";
  }
}

// Updates the progress bar of a file, from 0 to 1
function renderUploadProgress(item, fraction) {
  const { progressBar, statusText } = item.row;
  const label = TRANSLATIONS[`upload_status_${item.status}`];

  progressBar.style.transform = `scaleX(${fraction})`;
  statusText.textContent = `${label} ${Math.floor(fraction * 100)}%`;
}

// Keeps the file that is being uploaded visible in the list
function scrollToUpload(item) {
  item.row.container.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// Shows that the selected files are being checked. Returns the element, to be removed when done
function showPreparingRow() {
  const row = document.createElement("div");
  row.className = "file-container modal-upload upload-row";
  row.textContent = TRANSLATIONS.preparing_files;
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
      const button = createElement("button", `modal-save-button ${className}`, label);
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
      statuses: PENDING_STATUSES,
      action: cancelUploads,
    },
  ];

  for (const { id, label, statuses, action } of buttons) {
    const button = document.getElementById(id);
    const isUseful = filesToProcessList.some((item) => hasStatus(item, statuses));

    button.style.display = isUseful ? "flex" : "none";
    setButtonLabel(button, label);
    button.onclick = () =>
      action(filesToProcessList.filter((item) => hasStatus(item, statuses)));
  }
}
