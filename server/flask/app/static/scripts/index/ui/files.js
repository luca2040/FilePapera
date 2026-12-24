// The list of the files and folders in the open folder

// The folder that is in the list
let displayedPath = null;

// All of its elements, also the ones that are not shown
let displayedElements = [];

// The data of each row, as received from the server
const rowElements = new WeakMap();

function formatFileSize(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  if (bytes === 0) return `0 ${units[0]}`;

  const unit = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const digits = unit === 0 ? 0 : 2;
  return `${(bytes / 1024 ** unit).toFixed(digits)}\u00a0${units[unit]}`;
}

////////////////////////////////////////
// Rows

const FILE_ICONS = {
  image: "fa-file-image",
  video: "fa-file-video",
  audio: "fa-file-audio",
  pdf: "fa-file-pdf",
  code: "fa-file-code",
  archive: "fa-file-zipper",
  markdown: "fa-file-lines",
  text: "fa-file-lines",
};
const ARCHIVE_EXTENSIONS = "zip rar 7z tar gz tgz bz2 xz zst iso dmg".split(" ");

function createFileIcon(name, isFile = true) {
  const isArchive = ARCHIVE_EXTENSIONS.includes(getFileExtension(name));
  // The size only matters to open the file
  const type = isArchive ? "archive" : getPreviewType({ name, size: 0 });
  const icon = isFile ? FILE_ICONS[type] ?? "fa-file" : "fa-folder";
  return createElement("i", `fa fa-fw ${icon} ${isFile ? "file-icon" : "folder-icon"}`);
}

function getActions(element) {
  return [
    {
      label: TRANSLATIONS.download_label,
      icon: "fa-download",
      onclick: () => downloadFile(element.path),
    },
    {
      label: TRANSLATIONS.rename_label,
      icon: "fa-pen",
      onclick: () => openRenameModal(element),
    },
    {
      label: TRANSLATIONS.move_label,
      icon: "fa-folder-tree",
      onclick: () => openMoveWindow([element]),
    },
    {
      label: TRANSLATIONS.create_link_label,
      icon: "fa-link",
      onclick: () => createPublicLink(element),
    },
    {
      label: TRANSLATIONS.delete_label,
      icon: "fa-trash",
      isDangerous: true,
      onclick: () =>
        openDeleteModal(
          element.file ? TRANSLATIONS.delete_file : TRANSLATIONS.delete_folder,
          [element]
        ),
    },
  ];
}

// What can be done on more than one element
function getSelectionActions() {
  return [
    { label: TRANSLATIONS.move_label, icon: "fa-folder-tree", onclick: openMoveSelectedWindow },
    {
      label: TRANSLATIONS.delete_label,
      icon: "fa-trash",
      isDangerous: true,
      onclick: openDeleteSelectedModal,
    },
  ];
}

function createActionButtons(element) {
  return getActions(element).map(({ label, icon, isDangerous, onclick }) => {
    const button = createElement(
      "button",
      `file-action-button ${isDangerous ? "dangerous" : ""}`,
      createElement("i", `fa ${icon}`)
    );
    button.ariaLabel = button.title = label;
    button.tabIndex = -1; // They all have a keyboard shortcut
    button.onclick = onclick;
    return button;
  });
}

////////////////////////////////////////
// Menu with the actions, opened with the right button or, on small screens, by its button

function closeActionsMenu() {
  const menu = document.getElementById("actions-menu");
  if (!menu) return;

  const hadFocus = menu.contains(document.activeElement);
  menu.remove();
  document.querySelector(".file-menu-button.open")?.classList.remove("open");
  const row = getCursorRow();
  if (hadFocus && row) setCursor(row);
}

// x and y: where to open it. It's moved if there is no space
function openActionsMenu(actions, x, y) {
  closeActionsMenu();

  const buttons = actions.map(({ label, icon, isDangerous, onclick }) => {
    const button = createElement(
      "button",
      isDangerous ? "dangerous" : "",
      createElement("i", `fa fa-fw ${icon}`),
      label
    );
    button.role = "menuitem";
    button.onclick = () => {
      closeActionsMenu();
      onclick();
    };
    return button;
  });
  const menu = createElement("div", "", ...buttons);
  menu.id = "actions-menu";
  menu.role = "menu";
  menu.tabIndex = -1;
  menu.oncontextmenu = (event) => event.preventDefault();
  menu.onkeydown = (event) => {
    const offset = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (offset) {
      const index = buttons.indexOf(document.activeElement);
      // Going up, before the first one there is the last one: at(-1)
      const next = index === -1 && offset < 0 ? -1 : (index + offset) % buttons.length;
      buttons.at(next).focus();
    } else if (event.key === "Escape" || event.key === "Tab") {
      closeActionsMenu();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation(); // They are also shortcuts of the page
  };
  document.body.append(menu);

  const MARGIN = 8;
  const maxLeft = window.innerWidth - menu.offsetWidth - MARGIN;
  const maxTop = window.innerHeight - menu.offsetHeight - MARGIN;
  menu.style.left = `${Math.max(MARGIN, Math.min(x, maxLeft))}px`;
  menu.style.top = `${Math.max(MARGIN, Math.min(y, maxTop))}px`;
  menu.focus({ preventScroll: true }); // For the arrows
}

function createMenuButton(element) {
  const button = createElement(
    "button",
    "view-button file-menu-button",
    createElement("i", "fa fa-ellipsis-vertical")
  );
  button.ariaLabel = button.title = TRANSLATIONS.menu_label;
  button.tabIndex = -1;
  button.onclick = (event) => {
    event.stopPropagation(); // Or the click would close it, see script.js
    if (button.classList.contains("open")) return closeActionsMenu();

    const { right, bottom } = button.getBoundingClientRect();
    openActionsMenu(getActions(element), right - 200, bottom + 4);
    button.classList.add("open");
  };
  return button;
}

// With the right button, on a row that can be part of the selection
function openRowMenu(row, { clientX, clientY }) {
  if (!isSelected(row)) setSelectedRows([row]);
  setCursor(row);
  setAnchor();

  const isMultiple = getSelectedRows().length > 1;
  const actions = isMultiple ? getSelectionActions() : getActions(rowElements.get(row));
  openActionsMenu(actions, clientX, clientY);
}

////////////////////////////////////////

function openElement(element) {
  return element.file ? openPreview(element) : openFolder(element.path);
}

function createFileRow(element) {
  const name = createElement("span", "file-name", element.name);
  name.title = element.name; // The whole name, if there is no space for it

  const info = createElement(
    "div",
    "file-info no-text-select",
    createFileIcon(element.name, element.file),
    name
  );
  if (element.file) {
    info.append(createElement("span", "file-size", formatFileSize(element.size)));
  }
  info.append(createElement("span", "file-date", element.creation_date));

  const row = createElement(
    "div",
    "file-container",
    info,
    createElement("div", "file-actions", ...createActionButtons(element)),
    createMenuButton(element)
  );
  row.classList.toggle("hidden-file", Boolean(element.hidden));
  row.draggable = true;
  row.tabIndex = -1;
  rowElements.set(row, element);

  makeSelectable(row, info, () => openElement(element));

  if (!element.file) {
    // The selected files are the ones being dragged
    const accepts = () => !isSelected(row);
    makeDropTarget(info, element.path, { highlighted: row, accepts });
  }

  return row;
}

////////////////////////////////////////
// Order

function compareNames(a, b) {
  const [nameA, nameB] = [a.name.toLowerCase(), b.name.toLowerCase()];
  return nameA < nameB ? -1 : nameA > nameB ? 1 : 0;
}

// Returns the files and folders in the order chosen by the user
function sortElements(elements, { sort, reversed }) {
  const direction = reversed ? -1 : 1;
  const compareBy = (key) => (a, b) =>
    direction * (a[key] - b[key]) || compareNames(a, b);

  const compare = [
    (a, b) => direction * compareNames(a, b),
    compareBy("sort_date"),
    compareBy("size"),
  ][sort];

  const files = elements.filter((element) => element.file).sort(compare);
  const folders = elements.filter((element) => !element.file);

  // Folders have no size, so they go after the files, by name
  if (sort === 2) return [...files, ...folders.sort(compareNames)];
  return [...folders.sort(compare), ...files];
}

function sortBy(sort, reversed) {
  setFileViewOrder(sort, reversed);
  updateListHeader();
  displayRowsInOrder();
}

function sortByNextColumn() {
  const { sort, reversed } = getFileViewOrder();
  if (displayedPath !== null) sortBy((sort + 1) % SORT_OPTIONS, reversed);
}

function reverseOrder() {
  const { sort, reversed } = getFileViewOrder();
  if (displayedPath !== null) sortBy(sort, !reversed);
}

// The titles of the columns. A click sorts by that column, another one reverses the order
function createListHeader() {
  const columns = [
    { sort: 0, label: TRANSLATIONS.sort_name, className: "file-name" },
    { sort: 2, label: TRANSLATIONS.sort_size, className: "file-size" },
    { sort: 1, label: TRANSLATIONS.sort_date, className: "file-date" },
  ];
  const buttons = columns.map(({ sort, label, className }) => {
    const button = createElement(
      "button",
      `sort-button ${className}`,
      label,
      createElement("i", "fa fa-arrow-up")
    );
    button.dataset.sort = sort;
    button.onclick = () => {
      if (getFileViewOrder().sort === sort) reverseOrder();
      else sortBy(sort, false);
    };
    return button;
  });

  const header = createElement("div", "list-header no-text-select", ...buttons);
  header.id = "list-header";
  return header;
}

function updateListHeader() {
  const { sort, reversed } = getFileViewOrder();
  document.querySelectorAll("#list-header .sort-button").forEach((button) => {
    const isCurrent = Number(button.dataset.sort) === sort;
    button.ariaPressed = String(isCurrent);
    button.classList.toggle("reversed", isCurrent && reversed);
  });
}

// Moves the rows that are already in the page, keeping the selection
function displayRowsInOrder() {
  const rows = new Map(getAllRows().map((row) => [rowElements.get(row), row]));
  const elements = sortElements([...rows.keys()], getFileViewOrder());

  animateMove([...rows.values()], () =>
    document
      .getElementById("all-files-container")
      .replaceChildren(...elements.map((element) => rows.get(element)))
  );
}

////////////////////////////////////////
// Hidden files: the ones that Finder adds, see is_mac_metadata() on the server

// Remembered by the browser, because it's a preference and not part of the open page
const HIDDEN_FILES_KEY = "showHiddenFiles";

function areHiddenFilesShown() {
  return localStorage.getItem(HIDDEN_FILES_KEY) === "true";
}

function createHiddenFilesButton() {
  const icon = createElement("i");
  const button = createElement("button", "view-button", icon);
  button.id = "hidden-files-button";

  const update = () => {
    const isShown = areHiddenFilesShown();
    icon.className = `fa-solid fa-fw ${isShown ? "fa-eye" : "fa-eye-slash"}`;
    button.ariaPressed = String(isShown);
  };
  update();
  button.ariaLabel = button.title = TRANSLATIONS.show_hidden_files;
  button.onclick = () => {
    localStorage.setItem(HIDDEN_FILES_KEY, !areHiddenFilesShown());
    update();
    displayRows(displayedElements, true);
  };
  return button;
}

////////////////////////////////////////

// Shows the content of a folder
function displayFiles(path, elements) {
  const isSameFolder = displayedPath === path;
  if (isSameFolder) showChangesInSmoke("purple", new Set(elements.map(({ path }) => path)));
  const selectedPaths = getSelectedPaths();
  const list = createElement("div", "all-files-container");
  list.id = "all-files-container";
  // The folder comes from the right when going inside of it, and from the left going back
  if (displayedPath !== null && !isSameFolder) {
    const isInside = path.startsWith(displayedPath);
    list.classList.add(isInside ? "enters-from-right" : "enters-from-left");
  }

  const pathBar = createPathBar(path);
  pathBar.append(createHiddenFilesButton());
  document
    .getElementById("main-files-div")
    .replaceChildren(createElement("div", "toolbar", pathBar, createListHeader()), list);
  updateListHeader();

  const knownPaths = new Set(displayedElements.map((element) => element.path));
  displayRows(elements, isSameFolder, selectedPaths);
  if (isSameFolder) {
    for (const row of getAllRows()) {
      row.classList.toggle("new", !knownPaths.has(rowElements.get(row).path));
    }
    showChangesInSmoke("green", knownPaths);
  }
  displayedPath = path;
}

// The rows that are not in the given paths make some smoke: purple for the ones that are about
// to disappear, green for the ones that were added
function showChangesInSmoke(color, paths) {
  const height = window.innerHeight;
  getAllRows()
    .filter((row) => !paths.has(rowElements.get(row).path))
    .filter((row) => {
      const { top, bottom } = row.getBoundingClientRect();
      return bottom >= 0 && top < height;
    })
    .slice(0, 12)
    .forEach((row) => puffSmoke(row, color, 1.3));
}

function getSelectedPaths() {
  return new Set(getSelectedElements().map((element) => element.path));
}

// What was selected and is still there remains selected, because the list is also refreshed
// when an upload ends
function displayRows(elements, isSameFolder, selectedPaths = getSelectedPaths()) {
  const isShown = areHiddenFilesShown();
  const shownElements = elements.filter(({ hidden }) => isShown || !hidden);
  displayedElements = elements;

  document
    .getElementById("all-files-container")
    .replaceChildren(
      ...sortElements(shownElements, getFileViewOrder()).map(createFileRow)
    );
  if (shownElements.length === 0) displayEmptyFolder();

  setSelectedRows(
    getAllRows().filter((row) => selectedPaths.has(rowElements.get(row).path))
  );
  restoreCursor(isSameFolder);
}

function displayEmptyFolder() {
  document
    .getElementById("all-files-container")
    .append(
      createElement(
        "div",
        "empty-folder",
        createElement("strong", "", TRANSLATIONS.empty_folder),
        TRANSLATIONS.empty_folder_help
      )
    );
}

function displayNotFound() {
  displayedPath = null;
  document.getElementById("main-files-div").replaceChildren(createNotFoundBar());
  setSelectedRows([]);
}
