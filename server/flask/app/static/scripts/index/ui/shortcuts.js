// The keyboard shortcuts. The same list is used to run them and to show them to the user.
// keys: names as returned by getShortcutName(). "mod" is ctrl, or cmd on a Mac
// label: key of the translation
// action: can return false to leave the key to the browser

const SHORTCUT_GROUPS = [
  {
    title: "shortcuts_files",
    isActive: () => !isModalOpen(),
    shortcuts: [
      {
        keys: ["ArrowUp", "ArrowDown"],
        label: "shortcut_arrows",
        action: (event) => moveCursor(getCursorMove(event), "select"),
      },
      {
        keys: ["Home", "End"],
        label: "shortcut_first_last",
        action: (event) => moveCursor(getCursorMove(event), "select"),
      },
      {
        keys: ["shift+ArrowUp", "shift+ArrowDown", "shift+Home", "shift+End"],
        label: "shortcut_extend",
        action: (event) => moveCursor(getCursorMove(event), "extend"),
      },
      {
        keys: ["mod+ArrowUp", "mod+ArrowDown"],
        label: "shortcut_move_cursor",
        action: (event) => moveCursor(getCursorMove(event), "move"),
      },
      { keys: [" "], label: "shortcut_toggle", action: toggleCursorRow },
      { keys: ["mod+a"], label: "select_all_label", action: selectAll },
      { keys: ["Escape"], label: "deselect_label", action: deselectAll },
      { keys: ["Enter"], label: "shortcut_open", action: openCursorRow },
      { keys: ["Backspace"], label: "shortcut_parent", action: openParentFolder },
      { keys: ["F2"], label: "rename_label", action: () => runOnTarget(openRenameModal) },
      { keys: ["m"], label: "move_label", action: openMoveSelectedWindow },
      {
        keys: ["d"],
        label: "download_label",
        action: () => runOnTarget(({ path }) => downloadFile(path)),
      },
      {
        keys: ["l"],
        label: "create_link_label",
        action: () => runOnTarget(createPublicLink),
      },
      {
        keys: ["Delete", "mod+Backspace"],
        label: "delete_label",
        action: openDeleteSelectedModal,
      },
      {
        keys: ["u"],
        label: "upload_file_html",
        action: () => openUploadWindow(getPagePath()),
      },
      { keys: ["n"], label: "create_folder_html", action: openCreateFolderModal },
      { keys: ["t"], label: "create_file_html", action: openCreateFileModal },
      { keys: ["s"], label: "shortcut_sort", action: () => clickElement("sort-button") },
      {
        keys: ["shift+s"],
        label: "shortcut_reverse",
        action: () => clickElement("sort-order-button"),
      },
      {
        keys: ["h"],
        label: "show_hidden_files",
        action: () => clickElement("hidden-files-button"),
      },
      { keys: ["?"], label: "shortcuts_title", action: openShortcutsWindow },
    ],
  },
  {
    title: "shortcuts_preview",
    isActive: () => isPreviewOpen() && !isEditing(),
    shortcuts: [
      { keys: ["ArrowLeft"], label: "previous_file", action: (event) => onSideArrow(event, -1) },
      { keys: ["ArrowRight"], label: "next_file", action: (event) => onSideArrow(event, 1) },
      { keys: ["z"], label: "zoom_label", action: () => clickElement("view-file-zoom") },
      { keys: ["e"], label: "edit_label", action: () => clickElement("view-file-edit") },
      { keys: ["d"], label: "download_label", action: () => clickElement("view-file-download") },
    ],
  },
  {
    title: "shortcuts_editor",
    isActive: () => isEditing(),
    worksWhileTyping: true,
    shortcuts: [{ keys: ["mod+s"], label: "save_label", action: saveEditedFile }],
  },
  {
    title: "shortcuts_move",
    isActive: () => isWindowOpen("move-modal"),
    shortcuts: [
      { keys: ["ArrowUp"], label: "shortcut_previous_folder", action: () => focusMoveFolder(-1) },
      { keys: ["ArrowDown"], label: "shortcut_next_folder", action: () => focusMoveFolder(1) },
      { keys: ["Backspace"], label: "shortcut_parent", action: openMoveParent },
    ],
  },
  {
    title: "shortcuts_windows",
    isActive: isModalOpen,
    worksWhileTyping: true,
    shortcuts: [{ keys: ["Escape"], label: "close_button_html", action: closeModal }],
  },
];

////////////////////////////////////////
// Actions

function getCursorMove({ key }) {
  return {
    ArrowUp: (index) => index - 1,
    ArrowDown: (index) => index + 1,
    Home: () => 0,
    End: (_, last) => last,
  }[key];
}

function toggleCursorRow() {
  const row = getCursorRow();
  if (!row) return;
  toggleRow(row);
  setAnchor();
}

function openCursorRow() {
  const row = getCursorRow();
  if (row) openElement(rowElements.get(row));
}

function openParentFolder() {
  const path = getPagePath();
  if (isNotFoundPage()) return openFolder("/");
  if (getSubPaths(path).length === 0) return;

  cursor = { path: getSubPaths(path).at(-1), index: -1 }; // The folder that is being left
  return openFolder(getSubPaths(path).at(-2) ?? "/");
}

// For what can be done on only one file or folder at a time
function runOnTarget(action) {
  const elements = getTargetElements();
  if (elements.length === 1) action(elements[0]);
}

function openMoveSelectedWindow() {
  const elements = getTargetElements();
  if (elements.length > 0) openMoveWindow(elements);
}

function openDeleteSelectedModal() {
  const elements = getTargetElements();
  if (elements.length > 0) openDeleteModal(TRANSLATIONS.delete_label, elements);
}

function onSideArrow(event, offset) {
  // The arrows already do something in a zoomed image and in a video
  if (isPreviewZoomed() || event.target.closest?.("video, audio")) return false;
  movePreview(offset);
}

function clickElement(id) {
  const element = document.getElementById(id);
  if (element && !element.hidden) element.click();
}

////////////////////////////////////////

// Examples: "a", "shift+s", "mod+ArrowUp", "?"
function getShortcutName(event) {
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  // On many keyboards shift is needed to write the symbols
  const isSymbol = key.length === 1 && !/[a-z0-9 ]/.test(key);

  const modifiers = [
    (event.ctrlKey || event.metaKey) && "mod",
    event.altKey && "alt",
    event.shiftKey && !isSymbol && "shift",
  ];
  return [...modifiers.filter(Boolean), key].join("+");
}

function onShortcut(event) {
  if (event.isComposing) return; // The keys are being used to write a character

  const name = getShortcutName(event);
  const isTyping = Boolean(event.target.closest?.("input, textarea"));
  const isOnButton = Boolean(event.target.closest?.("button, a"));
  if (isOnButton && (name === "Enter" || name === " ")) return; // It's a click

  for (const { isActive, worksWhileTyping, shortcuts } of SHORTCUT_GROUPS) {
    if ((isTyping && !worksWhileTyping) || !isActive()) continue;

    const shortcut = shortcuts.find(({ keys }) => keys.includes(name));
    if (!shortcut) continue;

    // Keeping a key pressed is useful only to move
    const isRepeated = event.repeat && !/Arrow/.test(name);
    if (isRepeated || shortcut.action(event) !== false) event.preventDefault();
    return;
  }
}

////////////////////////////////////////
// Help

function createKeyElement(name) {
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const symbols = {
    mod: isMac ? "\u2318" : "Ctrl",
    shift: TRANSLATIONS.key_shift,
    ArrowUp: "\u2191",
    ArrowDown: "\u2193",
    ArrowLeft: "\u2190",
    ArrowRight: "\u2192",
    Escape: "Esc",
    Enter: TRANSLATIONS.key_enter,
    Delete: TRANSLATIONS.key_delete,
    " ": TRANSLATIONS.key_space,
  };

  const parts = name.split("+").map((key) => symbols[key] ?? key);
  return createElement(
    "kbd",
    "",
    parts.map((part) => (part.length === 1 ? part.toUpperCase() : part)).join(" ")
  );
}

function openShortcutsWindow() {
  const groups = SHORTCUT_GROUPS.map(({ title, shortcuts }) =>
    createElement(
      "section",
      "",
      createElement("h2", "", TRANSLATIONS[title]),
      ...shortcuts.map(({ keys, label }) =>
        createElement(
          "div",
          "shortcut",
          createElement("span", "", TRANSLATIONS[label]),
          createElement("span", "shortcut-keys", ...keys.map(createKeyElement))
        )
      )
    )
  );

  const list = document.getElementById("shortcuts-list");
  list.replaceChildren(...groups);
  list.scrollTop = 0;
  openModal("shortcuts-modal");
  list.focus();
}
