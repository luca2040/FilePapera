// Moving files by dragging them, and uploading the ones dragged from outside the browser

function isFileDrag(event) {
  // Not from the items, because some browsers hide them until the drop
  return Array.from(event.dataTransfer.types).includes("Files");
}

// Lets the user drop on the element, to move or upload to the given folder.
// highlighted: the element to highlight during the drag
// accepts: receives the event, returns false to ignore it
function makeDropTarget(element, path, { highlighted = element, accepts } = {}) {
  element.ondragover = (event) => {
    if (accepts && !accepts(event)) return;
    event.preventDefault();
    event.stopPropagation();
    highlighted.classList.add("dragged-over");
  };

  element.ondragleave = () => highlighted.classList.remove("dragged-over");

  element.ondrop = async (event) => {
    event.preventDefault();
    highlighted.classList.remove("dragged-over");
    if (accepts && !accepts(event)) return;
    event.stopPropagation();

    if (isFileDrag(event)) await uploadFilesFromDragEvent(event, path);
    else await moveElements(getSelectedElements(), path);
  };
}

async function moveElements(elements, folder) {
  const names = new Map(elements.map(({ path, name }) => [path, name]));
  let alreadyPresent = [];

  try {
    const { failed } = await movePaths([...names.keys()], folder);
    alreadyPresent = failed.filter(({ type }) => type === 3).map(({ path }) => names.get(path));
    showFailure(failed.filter(({ type }) => type !== 3));
  } catch (error) {
    showError(error);
  }

  await reloadFilesRequest();

  if (alreadyPresent.length > 0) {
    openNamesModal(TRANSLATIONS.files_already_there, alreadyPresent);
  }
}

// The image that follows the mouse. With more files it looks like a stack
function createDragImage(row) {
  const overlay = row.cloneNode(false);
  overlay.append(row.querySelector(".file-info").cloneNode(true));

  const container = createElement("div", "", overlay);
  container.style.position = "absolute";
  container.style.top = "-9999px";
  document.body.append(container);

  if (getSelectedRows().length > 1) {
    const { width, height } = getComputedStyle(overlay);
    const secondOverlay = overlay.cloneNode(false);
    Object.assign(secondOverlay.style, {
      position: "absolute",
      top: "15px",
      left: "15px",
      opacity: "0.8",
      width,
      height,
    });
    container.append(secondOverlay);
  }

  return container;
}
