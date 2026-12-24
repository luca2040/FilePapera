// The editor of the text files, inside of the preview window.
// The browser can't color the text of a textarea: it's transparent, and over a copy of the
// text with the colors. The two must always have the same size and font

// Coloring a longer text would slow down the writing
const MAX_COLORED_LENGTH = 50000;

// The open editor, or null:
// element: the file
// input: the textarea
// savedText: what is on the server, as the textarea would return it
// hasBom, lineBreak: what the textarea removes from the text, to add it back when saving
let editor = null;

function isEditing() {
  return editor !== null;
}

function hasUnsavedChanges() {
  return isEditing() && editor.input.value !== editor.savedText;
}

// Returns false if there are changes and the user wants to keep them
function confirmDiscard() {
  return !hasUnsavedChanges() || confirm(TRANSLATIONS.unsaved_changes_confirm);
}

function forgetEditor() {
  editor = null;
}

function setEditButton(icon, label, onclick) {
  const button = document.getElementById("view-file-edit");
  button.hidden = false;
  button.ariaLabel = button.title = label;
  button.querySelector("i").className = `fa ${icon}`;
  button.onclick = onclick;
}

// Shows the button that opens the editor
function allowEditing(open) {
  setEditButton("fa-pen", TRANSLATIONS.edit_label, open);
}

function openEditor(element, type, text) {
  const language = type === "markdown" ? "markdown" : getCodeLanguage(element.name);
  const container = getPreviewContainer();
  const input = createElement("textarea", "");
  const colored = createElement("code");
  const lines = createElement("div", "view-lines");

  input.spellcheck = false;
  input.autocapitalize = "off";
  input.ariaLabel = element.name;
  input.value = text.replace(/^\ufeff/, "");

  editor = {
    element,
    input,
    savedText: input.value,
    hasBom: text.startsWith("\ufeff"),
    lineBreak: /^[^\n]*\r\n/.test(text) ? "\r\n" : "\n",
    indentation: text.match(/^(\t| {2,8})(?=\S)/m)?.[0] ?? "    ",
    isSaving: false,
  };

  const update = () => {
    const { value } = input;
    // The last line of an element is not shown if it's empty
    colored.textContent = `${value}\n`;
    if (hljs.getLanguage(language ?? "") && value.length <= MAX_COLORED_LENGTH) {
      colored.className = `language-${language}`;
      delete colored.dataset.highlighted; // Or it would do it only once
      hljs.highlightElement(colored);
    }
    setLineNumbers(lines, value.split("\n").length);
    updateSaveButton();
  };
  input.oninput = update;
  input.onkeydown = onEditorKeyDown;

  const area = createElement("div", "editor-area", createElement("pre", "", colored), input);
  const isCode = type === "code"; // The other texts have no line numbers, and long lines wrap
  container.className = `view-content scrollable editing ${isCode ? "" : "wraps"}`;
  container.replaceChildren(
    createElement("div", "editor", ...(isCode ? [lines, area] : [area]))
  );

  document.getElementById("view-file-previous").hidden = true;
  document.getElementById("view-file-next").hidden = true;
  document.getElementById("view-file-save").hidden = false;
  document.getElementById("view-file-save").onclick = saveEditedFile;
  setEditButton("fa-eye", TRANSLATIONS.preview_label, () => {
    if (confirmDiscard()) openPreview(element);
  });

  update();
  input.setSelectionRange(0, 0);
  input.focus({ preventScroll: true });
}

function updateSaveButton() {
  document.getElementById("view-file-save").disabled = !hasUnsavedChanges() || editor.isSaving;
}

async function saveEditedFile() {
  if (!hasUnsavedChanges() || editor.isSaving) return;

  const current = editor;
  const { element, input, hasBom, lineBreak } = current;
  const text = input.value;
  current.isSaving = true;
  updateSaveButton();

  try {
    const content = (hasBom ? "\ufeff" : "") + text.replaceAll("\n", lineBreak);
    const { size } = await saveText(element.path, content);
    current.savedText = text;
    element.size = size;
    if (editor === current) showPreviewDetails(formatFileSize(size));
  } catch (error) {
    // Not showError(), that can leave the page and lose the text
    console.error(error);
    showToast(`${TRANSLATIONS.error_saving_file} ${error.message}`);
    return;
  } finally {
    current.isSaving = false;
    if (editor === current) updateSaveButton();
  }

  await reloadFilesRequest();
}

////////////////////////////////////////
// Writing

// Replaces the selected text. Setting the value directly would clear the undo history
function insertText(input, text) {
  const isInserted = text
    ? document.execCommand?.("insertText", false, text)
    : document.execCommand?.("delete");
  if (isInserted) return;

  input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
  input.dispatchEvent(new Event("input"));
}

function onEditorKeyDown(event) {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;

  if (event.key === "Tab") {
    event.preventDefault();
    changeIndentation(event.target, event.shiftKey);
  } else if (event.key === "Enter" && !event.shiftKey) {
    // The new line starts like the current one
    const { value, selectionStart } = event.target;
    const line = value.slice(getLineStart(value, selectionStart), selectionStart);
    const spaces = line.match(/^[ \t]*/)[0];
    if (!spaces) return;
    event.preventDefault();
    insertText(event.target, `\n${spaces}`);
  }
}

function getLineStart(text, position) {
  return position === 0 ? 0 : text.lastIndexOf("\n", position - 1) + 1;
}

function changeIndentation(input, isRemoving) {
  const { indentation } = editor;
  const { value, selectionStart: start, selectionEnd: end } = input;
  if (start === end && !isRemoving) return insertText(input, indentation);

  // All the selected lines, from the start of the first one
  const from = getLineStart(value, start);
  const lineEnd = value.indexOf("\n", end);
  const to = start === end ? (lineEnd === -1 ? value.length : lineEnd) : end;
  const removed = new RegExp(`^(\\t| {1,${Math.max(indentation.length, 2)}})`);
  const text = value
    .slice(from, to)
    .split("\n")
    .map((line) => (isRemoving ? line.replace(removed, "") : line && indentation + line))
    .join("\n");
  if (text === value.slice(from, to)) return;

  input.setSelectionRange(from, to);
  insertText(input, text);

  if (start === end) {
    const position = Math.max(from, start - (to - from - text.length));
    input.setSelectionRange(position, position);
  } else {
    input.setSelectionRange(from, from + text.length);
  }
}

// When the page is closed or reloaded
window.addEventListener("beforeunload", (event) => {
  if (hasUnsavedChanges()) event.preventDefault();
});
