// The windows of the page. Their html is in index.html, where the elements that close them
// have the data-close-modal attribute

// An open window has its own entry in the history, so that going back closes it
function openModal(id) {
  document.getElementById(id).style.display = "flex";
  // Or the tab key would go to what is behind the window
  document.querySelector(".container").inert = true;
  updateSmoke();
  updateUploadPill();
  if (!history.state?.modal) history.pushState({ modal: true }, "");
}

function hideModals() {
  if (!isModalOpen()) return;

  document.querySelectorAll(".modal-background").forEach((modal) => {
    modal.style.display = "none";
  });
  clearPreview();
  document.querySelector(".container").inert = false;
  updateSmoke();
  updateUploadPill();

  // Continue with the keyboard from where it was
  const row = getCursorRow();
  if (row) setCursor(row);
}

function closeModal() {
  // With a double click it would go back twice, leaving the folder
  if (!isModalOpen() || !confirmDiscard()) return;

  hideModals();
  if (history.state?.modal) history.back();
}

function isWindowOpen(id) {
  return document.getElementById(id).style.display === "flex";
}

function isModalOpen() {
  return Array.from(document.querySelectorAll(".modal-background")).some(
    (modal) => modal.style.display === "flex"
  );
}

// Shows a list of names. Without onConfirm it's only a message.
// saveLabel: what the button that confirms does
// opensWindow: if onConfirm then opens another window
function openNamesModal(
  title,
  names,
  onConfirm = null,
  {
    help = "",
    saveLabel = TRANSLATIONS.ok_button_html,
    isDangerous = false,
    opensWindow = false,
  } = {}
) {
  const saveButton = document.getElementById("delete-file-save");
  const helpText = document.getElementById("delete-file-help");
  helpText.textContent = help;
  helpText.hidden = !help;
  saveButton.textContent = saveLabel;
  saveButton.className = `button ${isDangerous ? "dangerous" : "primary"}`;

  document.getElementById("delete-file-title").textContent = title;
  document
    .getElementById("delete-file-name")
    .replaceChildren(
      ...names.map((name) =>
        createElement("div", "name-row no-text-select", name)
      )
    );
  document.getElementById("delete-file-cancel").style.display = onConfirm
    ? ""
    : "none";
  saveButton.onclick = async () => {
    // closeModal() goes back in the history a moment later, and that would also close the
    // new window. Without it, the new window uses the same entry of the history
    if (opensWindow) hideModals();
    else closeModal();

    await onConfirm?.();
    // The other window was not opened, because of an error
    if (opensWindow && !isModalOpen() && history.state?.modal) history.back();
  };

  openModal("delete-file-modal");
  saveButton.focus();
}

// Asks for confirmation, then deletes the files and folders
function openDeleteModal(title, elements) {
  const names = elements.map(({ name }) => name);

  const remove = async () => {
    try {
      const { failed } = await deletePaths(elements.map(({ path }) => path));
      showFailure(failed);
    } catch (error) {
      showError(error);
    }
    await reloadFilesRequest();
  };
  openNamesModal(title, names, remove, {
    saveLabel: TRANSLATIONS.delete_label,
    isDangerous: true,
  });
}

// Asks for a name. onSave does the request, and errorMessages are the messages to show for
// each type of error that it can throw. onSaved is called after it
function openNameModal(prefix, name, errorMessages, onSave, onSaved = closeModal) {
  const input = document.getElementById(`${prefix}-input`);
  const errorElement = document.getElementById(`${prefix}-error`);

  const save = async () => {
    try {
      await onSave(input.value);
    } catch (error) {
      errorElement.textContent = errorMessages[error.type] || TRANSLATIONS.server_error;
      errorElement.style.display = "block";
      return;
    }
    onSaved(input.value);
    await reloadFilesRequest();
  };

  errorElement.style.display = "none";
  input.value = name;
  input.placeholder = name;
  input.oninput = () => {
    // The only characters that can't be in a name, because they separate folders
    input.value = input.value.replace(/[/\\]/g, "_");
    errorElement.style.display = "none";
  };
  input.onkeydown = (event) => {
    if (event.key === "Enter") save();
  };
  document.getElementById(`${prefix}-save`).onclick = save;

  openModal(`${prefix}-modal`);
  input.focus();
}

function openRenameModal(element) {
  document.getElementById("file-rename-title").textContent = element.file
    ? TRANSLATIONS.rename_file
    : TRANSLATIONS.rename_folder;

  const errorMessages = {
    1: TRANSLATIONS.invalid_name,
    2: TRANSLATIONS.file_not_found,
    3: TRANSLATIONS.element_already_named,
  };
  const folder = element.path.slice(0, element.path.lastIndexOf("/"));

  openNameModal("file-rename", element.name, errorMessages, (newName) =>
    changePath(element.path, `${folder}/${newName || element.name}`)
  );
  // What usually changes is not the extension
  const extensionStart = element.file ? element.name.lastIndexOf(".") : -1;
  const end = extensionStart > 0 ? extensionStart : element.name.length;
  document.getElementById("file-rename-input").setSelectionRange(0, end);
}

function openCreateFolderModal() {
  const errorMessages = {
    1: TRANSLATIONS.invalid_name,
    2: TRANSLATIONS.folder_already_exists,
  };
  openNameModal("folder-create", "", errorMessages, (name) =>
    createFolder(getPagePath(), name)
  );
}

function openCreateFileModal() {
  const errorMessages = {
    1: TRANSLATIONS.invalid_name,
    2: TRANSLATIONS.element_already_named,
  };
  const folder = getPagePath();

  const startWriting = (name) => {
    const path = getSubPaths(`${folder}/${name}`).at(-1);
    const element = { name, path, size: 0, file: true };
    if (!EDITABLE_TYPES.includes(getPreviewType(element))) return closeModal();

    // Not closeModal(), because the next window takes the place of this one
    hideModals();
    openPreview(element, { edit: true });
  };

  openNameModal(
    "file-create",
    "",
    errorMessages,
    (name) => createFile(folder, name),
    startWriting
  );
}

// The window to upload files to the given folder
function openUploadWindow(path) {
  document
    .getElementById("upload-file-pathbar")
    .replaceChildren(createPathBar(path, { clickable: false }));
  makeDropTarget(document.getElementById("upload-drop-area"), path, { accepts: isFileDrag });

  for (const id of ["file-selection-input", "folder-selection-input"]) {
    const input = document.getElementById(id);
    input.onchange = () => {
      const files = Array.from(input.files);
      input.value = ""; // Or selecting the same files again would do nothing
      onFileSelect(path, files);
    };
  }

  // Until the last one is uploaded, they are part of the total
  if (!hasPendingUploads()) clearFinishedUploads();
  displayUploadList();
  openModal("upload-file-modal");
  document.getElementById("file-selection-input-button").focus();
}
