// Selection of the files and folders in the list, and the bar with its actions.
// Mouse: a click selects, a double click opens.
// Keyboard: see shortcuts.js. The focused row is the cursor
// Touch: a tap opens. A long press selects, and then a tap selects the others too

const LONG_PRESS_MS = 450;
const LONG_PRESS_MAX_MOVE = 10;

// How the page was last touched: many devices have both a mouse and a touch screen
let isTouchInput = false;

// Path and position of the row with the keyboard cursor. The path is kept when the list is
// created again, and the position is for when that file is not there anymore
let cursor = { path: null, index: -1 };

// Where shift + arrow starts to select from: the path of the row, and the ones that were
// already selected, which are kept
let anchor = { path: null, selectedPaths: new Set() };

let longPressTimer = null;

// True from the long press until the finger is lifted: the click that follows is part of it
let wasLongPress = false;

function getAllRows() {
  return Array.from(document.querySelectorAll("#all-files-container .file-container"));
}

function isSelected(row) {
  return row.hasAttribute("selected");
}

function getSelectedRows() {
  return getAllRows().filter(isSelected);
}

function getSelectedElements() {
  return getSelectedRows().map((row) => rowElements.get(row));
}

// Every change of the selection goes through here
function setSelectedRows(selectedRows) {
  const selected = new Set(selectedRows);

  getAllRows().forEach((row) => {
    row.toggleAttribute("selected", selected.has(row));
  });

  document.getElementById("selection-bar").hidden = selected.size === 0;
  document.getElementById("selection-count").textContent =
    `${TRANSLATIONS.selected_label} ${selected.size}`;
}

function deselectAll() {
  if (getSelectedRows().length > 0) setSelectedRows([]);
}

function selectAll() {
  setSelectedRows(getAllRows());
}

function toggleRow(row) {
  const selected = getSelectedRows();
  setSelectedRows(
    isSelected(row) ? selected.filter((other) => other !== row) : [...selected, row]
  );
}

////////////////////////////////////////
// Keyboard

function findRow(path) {
  return getAllRows().find((row) => rowElements.get(row).path === path);
}

function getCursorRow() {
  return cursor.path === null ? undefined : findRow(cursor.path);
}

function setCursor(row, { scroll = false } = {}) {
  const rows = getAllRows();
  cursor = { path: rowElements.get(row).path, index: rows.indexOf(row) };

  // Tab reaches only this row, and from there the arrows go to the other ones
  rows.forEach((other) => (other.tabIndex = other === row ? 0 : -1));
  row.focus({ preventScroll: true });
  if (scroll) row.scrollIntoView({ block: "nearest" });
}

function setAnchor() {
  anchor = {
    path: cursor.path,
    selectedPaths: new Set(getSelectedElements().map(({ path }) => path)),
  };
}

// To be called when the list was created again
function restoreCursor(isSameFolder) {
  const rows = getAllRows();
  let row = getCursorRow();
  if (!row && isSameFolder) row = rows[Math.min(cursor.index, rows.length - 1)];

  if (!row) {
    cursor = { path: null, index: -1 };
    if (rows[0]) rows[0].tabIndex = 0;
    return;
  }

  // Doesn't take the focus from something else that is being used
  if (document.activeElement === document.body) setCursor(row, { scroll: !isSameFolder });
  else row.tabIndex = 0;
}

// getIndex receives the current position and the last one
// mode: "select" only the new row, "extend" the selection up to it, or only "move" the cursor
function moveCursor(getIndex, mode) {
  const rows = getAllRows();
  if (rows.length === 0) return;

  const current = rows.indexOf(getCursorRow());
  const last = rows.length - 1;
  const index = current === -1 ? 0 : Math.max(0, Math.min(last, getIndex(current, last)));
  const row = rows[index];
  const anchorIndex = rows.indexOf(findRow(anchor.path));

  setCursor(row, { scroll: true });
  if (mode === "extend" && anchorIndex !== -1) {
    const kept = rows.filter((other) => anchor.selectedPaths.has(rowElements.get(other).path));
    setSelectedRows([...kept, ...getRowsBetween(rows, anchorIndex, index)]);
  } else {
    if (mode !== "move") setSelectedRows([row]);
    setAnchor();
  }
}

// What the shortcuts work on: the selection or, without one, the row with the cursor
function getTargetElements() {
  const selected = getSelectedElements();
  const row = getCursorRow();
  return selected.length === 0 && row ? [rowElements.get(row)] : selected;
}

////////////////////////////////////////
// Mouse and touch

// Selects a row and everything between it and the nearest selected one. The other selected
// rows, and the holes between them, stay as they are
function selectRangeTo(row) {
  const rows = getAllRows();
  const index = rows.indexOf(row);
  const selected = getSelectedRows();

  const nearest = selected
    .map((other) => rows.indexOf(other))
    .reduce(
      (best, other) => (Math.abs(other - index) < Math.abs(best - index) ? other : best),
      selected.length > 0 ? Infinity : index
    );
  setSelectedRows([...selected, ...getRowsBetween(rows, nearest, index)]);
}

function getRowsBetween(rows, a, b) {
  return rows.slice(Math.min(a, b), Math.max(a, b) + 1);
}

// open: function that opens the file or folder of the row
function onRowClick(row, event, open) {
  if (wasLongPress) return;

  const isSelecting = getSelectedRows().length > 0;

  // On a Mac the key for multiple selection is cmd: ctrl + click is the right click
  if (event.ctrlKey || event.metaKey) toggleRow(row);
  else if (event.shiftKey) selectRangeTo(row);
  else if (!isTouchInput) setSelectedRows([row]);
  else if (isSelecting) toggleRow(row);
  else return open();

  setCursor(row);
  setAnchor();
}

function startLongPress(row, event) {
  if (!isTouchInput) return;

  const { clientX, clientY } = event;
  const stop = () => {
    clearTimeout(longPressTimer);
    row.onpointermove = row.onpointerup = row.onpointercancel = null;
  };

  stop();
  longPressTimer = setTimeout(() => {
    stop();
    wasLongPress = true;
    toggleRow(row);
    navigator.vibrate?.(15);
  }, LONG_PRESS_MS);

  row.onpointermove = (move) => {
    const distance = Math.hypot(move.clientX - clientX, move.clientY - clientY);
    if (distance > LONG_PRESS_MAX_MOVE) stop();
  };
  // It's cancelled when the page starts to scroll
  row.onpointerup = row.onpointercancel = stop;
}

function makeSelectable(row, info, open) {
  info.onclick = (event) => onRowClick(row, event, open);
  info.ondblclick = () => {
    if (!isTouchInput) open();
  };
  info.onpointerdown = (event) => {
    // With a finger, the browser would use the long press to drag the row
    row.draggable = !isTouchInput;
    startLongPress(row, event);
  };
  info.oncontextmenu = (event) => {
    event.preventDefault();
    if (!isTouchInput) openRowMenu(row, event);
  };
}

// On the way down to the elements, so that they already find the right value
document.addEventListener(
  "pointerdown",
  (event) => {
    isTouchInput = event.pointerType === "touch" || event.pointerType === "pen";
    wasLongPress = false;
  },
  { capture: true }
);
