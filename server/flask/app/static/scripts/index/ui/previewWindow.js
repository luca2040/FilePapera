// The window that shows the preview of a file. Its content is created in fileview.js

// The longest side of the vectorial images that are smaller, or that have no size
const MIN_SVG_SIZE = 512;

// The file that is open, to find the previous and the next one
let previewedPath = null;

// {width, height} of the open image, null while it's not known or for the other files
let previewedImageSize = null;

// True if the last click on the image was the end of a drag
let wasDragged = false;

function getPreviewContainer() {
  return document.getElementById("view-file-content");
}

// Opens the window, or changes the file if it's already open
function showPreviewWindow(element, type, content) {
  const container = getPreviewContainer();
  const title = document.getElementById("view-file-title");
  previewedPath = element.path;
  previewedImageSize = null;

  title.textContent = element.name;
  title.title = element.name; // The whole name, if there is no space for it
  showPreviewDetails(formatFileSize(element.size));
  document.getElementById("view-file-zoom").hidden = true;
  document.getElementById("view-file-download").onclick = () => downloadFile(element.path);
  document.getElementById("view-file-zoom").onclick = () => toggleZoom();

  stopImageLoading(container);
  // Between two images the window keeps its size until the new one is known
  container.className = `view-content scrollable ${type} loading`;
  container.scrollTop = 0;
  container.scrollLeft = 0;
  container.replaceChildren(
    createElement("div", "loading-container", createElement("div", "loading-icon")),
    content
  );

  updatePreviewNavigation();
  openModal("view-file-modal");

  // To scroll with the keyboard. If a button is being used, the focus stays there
  const { activeElement } = document;
  if (!activeElement.closest("#view-file-modal") || activeElement.hidden) {
    container.focus();
  }
}

// Called every time the windows are closed
function clearPreview() {
  if (previewedPath === null) return;

  const container = getPreviewContainer();
  previewedPath = null;
  stopImageLoading(container);
  container.replaceChildren();
  setPreviewSize(null);
}

// Removing an image from the page is not enough to stop its download
function stopImageLoading(container) {
  container.querySelectorAll("img").forEach((image) => {
    image.onload = image.onerror = null;
    image.removeAttribute("src");
  });
}

function hidePreviewLoader(content) {
  if (!content.isConnected) return;

  const container = getPreviewContainer();
  container.classList.remove("loading");
  container.querySelector(".loading-container")?.remove();
}

function showPreviewMessage(content, message) {
  if (!content.isConnected) return;

  setPreviewSize(null);
  content.className = "view-message";
  content.replaceChildren(message);
  hidePreviewLoader(content);
}

function showPreviewDetails(...details) {
  document
    .getElementById("view-file-details")
    .replaceChildren(...details.map((detail) => createElement("span", "", detail)));
}

////////////////////////////////////////
// Previous and next file

function getPreviewableFiles() {
  return getAllRows()
    .map((row) => rowElements.get(row))
    .filter((element) => element.file && getPreviewType(element));
}

// offset: 1 for the next file, -1 for the previous one
function getPreviewNeighbor(offset) {
  const files = getPreviewableFiles();
  const index = files.findIndex(({ path }) => path === previewedPath);
  return index === -1 ? null : files[index + offset] ?? null;
}

function movePreview(offset) {
  const element = getPreviewNeighbor(offset);
  if (element) openPreview(element);
}

function updatePreviewNavigation() {
  for (const [id, offset] of [["view-file-previous", -1], ["view-file-next", 1]]) {
    const button = document.getElementById(id);
    button.hidden = !getPreviewNeighbor(offset);
    button.onclick = () => movePreview(offset);
  }
}

function onPreviewKey(event) {
  // With alt or cmd the arrows go back in the browser. With a zoomed image they move it
  const hasModifier = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
  if (previewedPath === null || hasModifier || isPreviewZoomed()) return;

  if (event.key === "ArrowLeft") movePreview(-1);
  else if (event.key === "ArrowRight") movePreview(1);
}

////////////////////////////////////////
// Images

// The css uses the size to give the window the shape of the image
function setPreviewSize(size) {
  const { style } = document.getElementById("view-file-modal");
  previewedImageSize = size;

  for (const side of ["width", "height"]) {
    if (size) style.setProperty(`--image-${side}`, size[side]);
    else style.removeProperty(`--image-${side}`);
  }
}

function setPreviewImage(image, isVectorial) {
  // Vectorial images may have no size, and can be enlarged without getting blurry
  const width = image.naturalWidth || MIN_SVG_SIZE;
  const height = image.naturalHeight || MIN_SVG_SIZE;
  const scale = isVectorial ? Math.max(1, MIN_SVG_SIZE / Math.max(width, height)) : 1;

  setPreviewSize({ width: width * scale, height: height * scale });
  if (!isVectorial) {
    const fileSize = document.getElementById("view-file-details").lastChild.textContent;
    showPreviewDetails(`${width} \u00d7 ${height}`, fileSize);
  }

  image.onclick = (event) => {
    if (!wasDragged) toggleZoom(event);
  };
  image.onpointerdown = startImageDrag;
  updateZoom();
}

////////////////////////////////////////
// Zoom

function isPreviewZoomed() {
  return getPreviewContainer().classList.contains("zoomed");
}

// Returns true if the image is larger than the space for it
function canZoom() {
  if (!previewedImageSize) return false;

  const modal = document.getElementById("view-file-modal");
  const header = modal.querySelector(".view-header");
  const style = getComputedStyle(modal);
  const padding = (side) => parseFloat(style[`padding${side}`]) || 0;

  const width = modal.clientWidth - padding("Left") - padding("Right");
  const height =
    modal.clientHeight - padding("Top") - padding("Bottom") - header.offsetHeight;
  return previewedImageSize.width > width || previewedImageSize.height > height;
}

// To be called when the image or the size of the page changes
function updateZoom() {
  const container = getPreviewContainer();
  const isZoomable = canZoom();
  if (!isZoomable) container.classList.remove("zoomed");
  container.classList.toggle("zoomable", isZoomable);

  const button = document.getElementById("view-file-zoom");
  button.hidden = !isZoomable;
  button.ariaPressed = String(isPreviewZoomed());
  button.querySelector("i").className = isPreviewZoomed()
    ? "fa fa-magnifying-glass-minus"
    : "fa fa-magnifying-glass-plus";
}

// Shows the image at its real size, or back to fit in the window.
// event: the click on the image, to keep the same point visible. Without it, the center
function toggleZoom(event = null) {
  if (!canZoom()) return;

  const container = getPreviewContainer();
  const area = container.querySelector("img").getBoundingClientRect();
  const x = event ? (event.clientX - area.left) / area.width : 0.5;
  const y = event ? (event.clientY - area.top) / area.height : 0.5;

  const isZoomed = container.classList.toggle("zoomed");
  updateZoom();
  if (isZoomed) {
    container.scrollLeft = x * container.scrollWidth - container.clientWidth / 2;
    container.scrollTop = y * container.scrollHeight - container.clientHeight / 2;
  }
}

// Moves a zoomed image with the mouse. Touch screens already do it
function startImageDrag(event) {
  wasDragged = false;
  if (!isPreviewZoomed() || event.pointerType !== "mouse" || event.button !== 0) return;

  const container = getPreviewContainer();
  const image = event.target;
  const { clientX, clientY } = event;
  const { scrollLeft, scrollTop } = container;
  image.setPointerCapture(event.pointerId);

  image.onpointermove = (move) => {
    const [x, y] = [move.clientX - clientX, move.clientY - clientY];
    if (Math.hypot(x, y) > 4) wasDragged = true;
    if (!wasDragged) return;

    container.classList.add("dragging");
    container.scrollLeft = scrollLeft - x;
    container.scrollTop = scrollTop - y;
  };
  image.onpointerup = image.onpointercancel = () => {
    image.onpointermove = null;
    container.classList.remove("dragging");
  };
}
