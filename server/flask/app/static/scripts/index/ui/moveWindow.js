// The window to choose the folder where to move some files and folders

// The folder that is open in the window
let moveDestination = null;

// Opens another folder in the window
let openMoveFolder = null;

function openMoveWindow(elements) {
  const subject =
    elements.length === 1
      ? `\u201c${elements[0].name}\u201d`
      : `${elements.length} ${TRANSLATIONS.elements_label}`;

  document.getElementById("move-title").textContent = `${TRANSLATIONS.move_label} ${subject}`;
  document.getElementById("move-save").onclick = async () => {
    const destination = moveDestination;
    closeModal();
    await moveElements(elements, destination);
  };

  openModal("move-modal");
  return showMoveDestination(elements, getPagePath());
}

async function showMoveDestination(elements, path) {
  const list = document.getElementById("move-folders");
  const saveButton = document.getElementById("move-save");
  const open = (folder) => showMoveDestination(elements, folder);

  moveDestination = path;
  openMoveFolder = open;
  saveButton.disabled = true;
  document
    .getElementById("move-pathbar")
    .replaceChildren(createPathBar(path, { onOpen: open }));

  let content;
  try {
    content = await loadFileList(path);
  } catch (error) {
    showError(error);
    return;
  }
  // Another folder was opened in the meantime
  if (moveDestination !== path) return;

  // A folder can't be moved inside of itself
  const movedPaths = new Set(elements.map((element) => element.path));
  const folders = (content.files ?? [])
    .filter((element) => !element.file && !movedPaths.has(element.path))
    .sort(compareNames);

  list.scrollTop = 0;
  list.replaceChildren(
    ...folders.map(({ name, path: folderPath }) => {
      const button = createElement(
        "button",
        "name-row",
        createFileIcon(name, false),
        name
      );
      button.onclick = () => open(folderPath);
      return button;
    })
  );
  if (folders.length === 0) {
    list.append(createElement("div", "names-empty", TRANSLATIONS.no_folders));
  }

  // The elements are already in the folder of the page
  saveButton.disabled = content.not_found === true || path === getPagePath();
  if (isWindowOpen("move-modal")) (list.querySelector("button") ?? saveButton).focus();
}

function focusMoveFolder(offset) {
  const buttons = Array.from(document.querySelectorAll("#move-folders button"));
  const index = buttons.indexOf(document.activeElement);
  // Going down from the last folder there is the button to move
  const next = index === -1 && offset < 0 ? buttons.at(-1) : buttons[index + offset];
  if (next) next.focus();
  else if (offset > 0) document.getElementById("move-save").focus();
}

function openMoveParent() {
  const folders = ["/", ...getSubPaths(moveDestination)];
  if (folders.length > 1) openMoveFolder(folders.at(-2));
}
