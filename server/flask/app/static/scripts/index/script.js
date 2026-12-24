// Start of the page and reactions to the global events

// Identifies the last refresh that was started
let currentRefresh = 0;

// The folder that the last refresh was for, null for the "not found" page
let currentPath = null;

// Updates the whole page with the current state of the server
async function reloadFilesRequest() {
  const refresh = ++currentRefresh;
  const notFound = isNotFoundPage();
  const path = notFound ? "/" : getPagePath();
  currentPath = notFound ? null : path;

  // The page may already be changing again: an old answer must not overwrite a newer one
  const isOld = () => refresh !== currentRefresh;

  try {
    const [folder, treeFolders] = await Promise.all([
      notFound ? { not_found: true } : loadFileList(path),
      loadTreeFolders(path),
    ]);
    if (isOld()) return;

    if (folder.not_found) {
      displayNotFound();
      displayFolderTree("/", []);
    } else {
      displayFiles(path, folder.files);
      displayFolderTree(path, treeFolders);
    }
    makeDropTarget(document.getElementById("main-total-div"), path, {
      accepts: isFileDrag,
    });

    // Can take longer if there are many files, so don't make the rest wait for it
    const storage = await getStorage();
    if (!isOld()) displayStorage(storage);
  } catch (error) {
    if (!isOld()) showError(error);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  reloadFilesRequest();

  document.getElementById("upload-file-button").onclick = () =>
    openUploadWindow(getPagePath());
  document.getElementById("create-folder-button").onclick = openCreateFolderModal;

  document.getElementById("create-file-button").onclick = openCreateFileModal;
  document.getElementById("links-button").onclick = () => openLinksWindow();
  document.getElementById("shortcuts-button").onclick = openShortcutsWindow;

  document.getElementById("selection-move").onclick = openMoveSelectedWindow;
  document.getElementById("selection-delete").onclick = openDeleteSelectedModal;
  document.getElementById("selection-all").onclick = selectAll;
  document.getElementById("selection-clear").onclick = deselectAll;

  for (const type of ["file", "folder"]) {
    document.getElementById(`${type}-selection-input-button`).onclick = () =>
      document.getElementById(`${type}-selection-input`).click();
  }

  document.getElementById("upload-pill").onclick = () => openUploadWindow(getPagePath());

  const smokeButton = document.getElementById("smoke-button");
  const updateSmokeButton = () => {
    smokeButton.hidden = !isSmokeSupported();
    smokeButton.ariaPressed = String(isSmokeEnabled());
  };
  smokeButton.onclick = () => {
    setSmokeEnabled(!isSmokeEnabled());
    updateSmokeButton();
  };
  document.addEventListener("smokebroken", updateSmokeButton);
  startSmoke();
  updateSmokeButton();
});

// Without this, dropping a file where it can't be uploaded would open it instead of the page
for (const type of ["dragover", "drop"]) {
  document.addEventListener(type, (event) => {
    if (event.dataTransfer && isFileDrag(event)) event.preventDefault();
  });
}

document.addEventListener("keydown", (event) => onShortcut(event));

// Selecting text in a window and releasing the mouse outside of it is a click on the
// background for the browser, but it must not close the window
let wasPressedInWindow = false;

document.addEventListener("mousedown", (event) => {
  wasPressedInWindow = event.target.closest(".modal-background > *") !== null;
});

document.addEventListener("click", (event) => {
  const { target } = event;

  // The background of a window, or one of its close buttons
  const isBackground = target.matches(".modal-background") && !wasPressedInWindow;
  if (isBackground || target.closest("[data-close-modal]")) closeModal();
  if (!target.closest(".sidebar, .menu-btn")) closeSidebar();
  if (!target.closest("#actions-menu")) closeActionsMenu();

  const isSelecting = event.shiftKey || event.ctrlKey || event.metaKey;
  const keepsSelection =
    ".file-container, .modal-background, #selection-bar, .toolbar, .sidebar-backdrop, " +
    "#actions-menu, #upload-pill, .toast";
  if (!target.closest(keepsSelection) && !isSelecting) deselectAll();
});

document.addEventListener("dragstart", (event) => {
  const row = event.target;
  if (!row.matches?.("#all-files-container .file-container")) return;

  if (!isSelected(row)) setSelectedRows([row]);

  const image = createDragImage(row);
  event.dataTransfer.setDragImage(image, 0, 0);
  setTimeout(() => image.remove(), 0);
});

document.addEventListener("scroll", () => closeActionsMenu(), { capture: true, passive: true });

window.addEventListener("resize", () => {
  closeActionsMenu();
  updateZoom();
  if (window.innerWidth >= 768) closeSidebar();
});

// When the user goes back or forward in the browser
window.addEventListener("popstate", () => {
  if (!confirmDiscard()) {
    history.pushState({ modal: true }, ""); // The window stays open
    return;
  }
  hideModals();
  if (isNotFoundPage() || getPagePath() !== currentPath) reloadFilesRequest();
});
