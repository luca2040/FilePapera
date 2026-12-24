// The windows of the page. Their html is in index.html, where the elements that close them
// have the data-close-modal attribute

// An open window has its own entry in the history, so that going back closes it
function openModal(id) {
  document.getElementById(id).style.display = "flex";
  if (!history.state?.modal) history.pushState({ modal: true }, "");
}

function hideModals() {
  document.querySelectorAll(".modal-background").forEach((modal) => {
    modal.style.display = "none";
  });
  clearPreview();
}

function closeModal() {
  // With a double click it would go back twice, leaving the folder
  if (!isModalOpen()) return;

  hideModals();
  if (history.state?.modal) history.back();
}

function isModalOpen() {
  return Array.from(document.querySelectorAll(".modal-background")).some(
    (modal) => modal.style.display === "flex"
  );
}

// Shows a list of names. Without onConfirm it's only a message
function openNamesModal(title, names, onConfirm = null) {
  document.getElementById("delete-file-title").textContent = title;
  document
    .getElementById("delete-file-name")
    .replaceChildren(
      ...names.map((name) =>
        createElement("div", "file-container modal-upload no-text-select", name)
      )
    );
  document.getElementById("delete-file-cancel").style.display = onConfirm
    ? "inline-block"
    : "none";
  document.getElementById("delete-file-save").onclick = async () => {
    closeModal();
    await onConfirm?.();
  };

  openModal("delete-file-modal");
}

// Asks for confirmation, then deletes the files and folders
function openDeleteModal(title, elements) {
  const names = elements.map(({ name }) => name);

  openNamesModal(title, names, async () => {
    try {
      for (const { path } of elements) await deletePath(path);
    } catch (error) {
      showError(error);
    }
    await reloadFilesRequest();
  });
}

// Asks for a name. onSave does the request, and errorMessages are the messages to show for
// each type of error that it can throw
function openNameModal(prefix, name, errorMessages, onSave) {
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
    closeModal();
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

// The window to upload files to the given folder
function openUploadWindow(path) {
  document
    .getElementById("upload-file-pathbar")
    .replaceChildren(createPathBar(path, { clickable: false }));

  for (const id of ["file-selection-input", "folder-selection-input"]) {
    const input = document.getElementById(id);
    input.onchange = () => {
      const files = Array.from(input.files);
      input.value = ""; // Or selecting the same files again would do nothing
      onFileSelect(path, files);
    };
  }

  clearFinishedUploads();
  displayUploadList();
  openModal("upload-file-modal");
}
