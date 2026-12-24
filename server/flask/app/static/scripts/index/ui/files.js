// The list of the files and folders in the open folder

// The folder that is in the list
let displayedPath = null;

// The data of each row, as received from the server
const rowElements = new WeakMap();

function formatFileSize(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  if (bytes === 0) return `0 ${units[0]}`;

  const unit = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** unit).toFixed(2)}\u00a0${units[unit]}`;
}

////////////////////////////////////////
// Rows

function createActionButtons(element) {
  const actions = [
    {
      label: TRANSLATIONS.download_label,
      icon: "fa-download",
      onclick: () => downloadFile(element.path),
    },
    {
      label: TRANSLATIONS.rename_label,
      icon: "fa-edit",
      onclick: () => openRenameModal(element),
    },
    {
      label: TRANSLATIONS.move_label,
      icon: "fa-folder-tree",
      onclick: () => openMoveWindow([element]),
    },
    {
      label: TRANSLATIONS.delete_label,
      icon: "fa-trash",
      onclick: () =>
        openDeleteModal(
          element.file ? TRANSLATIONS.delete_file : TRANSLATIONS.delete_folder,
          [element]
        ),
    },
  ];

  return actions.map(({ label, icon, onclick }) => {
    const button = createElement(
      "button",
      "file-action-button",
      createElement("i", `fa ${icon}`)
    );
    button.ariaLabel = button.title = label;
    button.tabIndex = -1; // They all have a keyboard shortcut
    button.onclick = onclick;
    return button;
  });
}

function closeDropdowns() {
  document
    .querySelectorAll(".file-actions-dropdown-element.show, .file-action-button.show")
    .forEach((element) => element.classList.remove("show"));
}

// On small screens the actions are in a menu
function createActionsDropdown(element) {
  const dropdown = createElement(
    "div",
    "file-actions-dropdown-element",
    ...createActionButtons(element)
  );

  const openButton = createElement(
    "button",
    "file-action-button",
    createElement("i", "fa fa-bars")
  );
  openButton.ariaLabel = TRANSLATIONS.menu_label;
  openButton.onclick = (event) => {
    const wasOpen = dropdown.classList.contains("show");
    event.stopPropagation(); // Or the click would close it, see ui.js
    closeDropdowns();
    if (wasOpen) return;

    // The last rows may have no space below them
    const { bottom, left } = openButton.getBoundingClientRect();
    const maxTop = window.innerHeight - dropdown.offsetHeight - 10;
    dropdown.style.top = `${Math.min(bottom, maxTop)}px`;
    dropdown.style.left = `${left - 0.875}px`;

    dropdown.classList.add("show");
    openButton.classList.add("show");
  };

  return [createElement("div", "file-actions-dropdown-open", openButton), dropdown];
}

function openElement(element) {
  return element.file ? openPreview(element) : openFolder(element.path);
}

function createFileRow(element) {
  const icon = element.file ? "add-file-icon" : "add-folder-icon";
  const info = createElement(
    "div",
    "file-info vertical-center",
    createElement("span", `file-name no-text-select ${icon} filemargin`, element.name)
  );
  if (element.file) {
    info.append(
      createElement("span", "file-size no-text-select", formatFileSize(element.size))
    );
  }
  info.append(createElement("span", "file-date no-text-select", element.creation_date));

  const row = createElement(
    "div",
    "file-container nopadding",
    info,
    createElement("div", "file-actions", ...createActionButtons(element)),
    ...createActionsDropdown(element)
  );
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

// Changes the text with an animation
function changeSortText(span, text) {
  const ANIMATION_MS = 150; // Same time as css

  span.classList.add("animate-out");
  setTimeout(() => {
    span.textContent = text;
    span.classList.replace("animate-out", "animate-in");
    setTimeout(() => span.classList.remove("animate-in"), ANIMATION_MS);
  }, ANIMATION_MS);
}

function createSortButtons() {
  const options = [TRANSLATIONS.sort_name, TRANSLATIONS.sort_date, TRANSLATIONS.sort_size];

  const sortText = createElement(
    "span",
    "sort-span value",
    options[getFileViewOrder().sort]
  );
  const sortButton = createElement(
    "button",
    "upload-file sort-button margined-right",
    createElement("span", "sort-span", TRANSLATIONS.sort_by),
    sortText
  );
  sortButton.id = "sort-button";
  sortButton.onclick = () => {
    const { sort, reversed } = getFileViewOrder();
    const nextSort = (sort + 1) % options.length;
    setFileViewOrder(nextSort, reversed);
    changeSortText(sortText, options[nextSort]);
    displayRowsInOrder();
  };

  const orderButton = createElement(
    "button",
    "upload-file sort-button",
    createElement("i", "fa-solid fa-arrow-up transition-transform")
  );
  const updateArrow = () => {
    orderButton.style.transform = getFileViewOrder().reversed ? "" : "rotate(180deg)";
  };
  updateArrow();
  orderButton.id = "sort-order-button";
  orderButton.onclick = () => {
    const { sort, reversed } = getFileViewOrder();
    setFileViewOrder(sort, !reversed);
    updateArrow();
    displayRowsInOrder();
  };

  return createElement("div", "sort-button-container", sortButton, orderButton);
}

// Moves the rows that are already in the page, keeping the selection
function displayRowsInOrder() {
  const rows = new Map(getAllRows().map((row) => [rowElements.get(row), row]));
  const elements = sortElements([...rows.keys()], getFileViewOrder());

  document
    .getElementById("all-files-container")
    .replaceChildren(...elements.map((element) => rows.get(element)));
}

////////////////////////////////////////

// Shows the content of a folder. What was selected and is still there remains selected,
// because the list is also refreshed when an upload ends
function displayFiles(path, elements) {
  const selectedPaths = new Set(getSelectedElements().map((element) => element.path));
  const sortedElements = sortElements(elements, getFileViewOrder());
  const list = createElement(
    "div",
    "all-files-container",
    ...sortedElements.map(createFileRow)
  );
  list.id = "all-files-container";

  document
    .getElementById("main-files-div")
    .replaceChildren(createPathBar(path), createSortButtons(), list);

  setSelectedRows(
    getAllRows().filter((row) => selectedPaths.has(rowElements.get(row).path))
  );
  restoreCursor(displayedPath === path);
  displayedPath = path;
}

function displayNotFound() {
  document.getElementById("main-files-div").replaceChildren(createNotFoundBar());
  setSelectedRows([]);
}
