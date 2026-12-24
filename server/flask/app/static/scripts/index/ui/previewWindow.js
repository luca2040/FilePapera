// The window that shows the preview of a file. Its content is created in fileview.js

// The longest side of the vectorial images that are smaller, or that have no size
const MIN_SVG_SIZE = 512;

// The file that is open, to find the previous and the next one
let previewedPath = null;

// {width, height} of the open image, null while it's not known or for the other files
let previewedImageSize = null;

// Size of the open image compared to its real one, null when it fits in the window
let zoomScale = null;

// The fingers, or the mouse button, that are on the image: {x, y} for each pointerId
const imagePointers = new Map();

// Where the current movement of the pointers started
let imageGesture = null;

// Speed of the last movement, in pixels per ms: the image continues to move after it
let imageSpeed = { x: 0, y: 0 };

// True if the last click on the image was the end of a movement
let wasDragged = false;

function isPreviewOpen() {
  return previewedPath !== null;
}

function getPreviewContainer() {
  return document.getElementById("view-file-content");
}

// Opens the window, or changes the file if it's already open
function showPreviewWindow(element, type, content) {
  const container = getPreviewContainer();
  const title = document.getElementById("view-file-title");
  previewedPath = element.path;
  resetZoom();

  title.textContent = element.name;
  title.title = element.name; // The whole name, if there is no space for it
  showPreviewDetails(formatFileSize(element.size));
  forgetEditor();
  for (const button of ["zoom", "edit", "save"]) {
    document.getElementById(`view-file-${button}`).hidden = true;
  }
  document.getElementById("view-file-download").onclick = () => downloadFile(element.path);
  document.getElementById("view-file-zoom").onclick = () => toggleZoom();

  stopLoading(container);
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
  forgetEditor();
  resetZoom();
  stopLoading(container);
  container.replaceChildren();
  setPreviewShape(null);
}

// Removing an image or a video from the page is not enough to stop its download
function stopLoading(container) {
  container.querySelectorAll("img, video, audio").forEach((element) => {
    element.onload = element.onerror = null;
    element.removeAttribute("src");
    element.load?.();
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

  resetZoom();
  setPreviewShape(null);
  document.getElementById("view-file-edit").hidden = true;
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

////////////////////////////////////////
// Images

// The css uses the size to give the window the shape of the image, or of the video
function setPreviewShape(size) {
  const { style } = document.getElementById("view-file-modal");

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

  previewedImageSize = { width: width * scale, height: height * scale };
  setPreviewShape(previewedImageSize);
  if (!isVectorial) {
    const fileSize = document.getElementById("view-file-details").lastChild.textContent;
    showPreviewDetails(`${width} \u00d7 ${height}`, fileSize);
  }

  image.onclick = (event) => {
    if (!wasDragged) toggleZoom(event);
  };
  const container = getPreviewContainer();
  container.onpointerdown = onImagePointerDown;
  container.onpointermove = onImagePointerMove;
  container.onpointerup = container.onpointercancel = onImagePointerUp;
  updateZoom();
}

////////////////////////////////////////
// Zoom

// How much an image that fits in the window can be enlarged with two fingers
const MAX_PINCH_ZOOM = 4;
const DRAG_THRESHOLD = 4;

function isPreviewZoomed() {
  return zoomScale !== null;
}

function resetZoom() {
  const container = getPreviewContainer();
  previewedImageSize = null;
  imagePointers.clear();
  imageGesture = null;
  container.onpointerdown = container.onpointermove = null;
  container.onpointerup = container.onpointercancel = null;
  container.classList.remove("dragging");
  setZoomScale(null);
}

function setZoomScale(scale) {
  const container = getPreviewContainer();
  zoomScale = scale;
  container.classList.toggle("zoomed", scale !== null);
  if (scale === null) container.style.removeProperty("--zoom");
  else container.style.setProperty("--zoom", scale);
}

// The scale of the image when all of it is visible
function getFitScale() {
  const modal = document.getElementById("view-file-modal");
  const header = modal.querySelector(".view-header");
  const style = getComputedStyle(modal);
  const padding = (side) => parseFloat(style[`padding${side}`]) || 0;

  const width = modal.clientWidth - padding("Left") - padding("Right");
  const height =
    modal.clientHeight - padding("Top") - padding("Bottom") - header.offsetHeight;
  return Math.min(1, width / previewedImageSize.width, height / previewedImageSize.height);
}

// To be called when the image, its zoom or the size of the page change
function updateZoom() {
  if (!previewedImageSize) return;

  const fitScale = getFitScale();
  if (isPreviewZoomed() && zoomScale < fitScale * 1.02) setZoomScale(null);

  const isZoomable = fitScale < 1;
  getPreviewContainer().classList.toggle("zoomable", isZoomable);

  const button = document.getElementById("view-file-zoom");
  button.hidden = !isZoomable && !isPreviewZoomed();
  button.ariaPressed = String(isPreviewZoomed());
  button.querySelector("i").className = isPreviewZoomed()
    ? "fa fa-magnifying-glass-minus"
    : "fa fa-magnifying-glass-plus";
}

// Which point of the image is at the given position of the screen, from 0 to 1
function getImagePoint(x, y) {
  const area = getPreviewContainer().querySelector("img").getBoundingClientRect();
  return { x: (x - area.left) / area.width, y: (y - area.top) / area.height };
}

// Scrolls the zoomed image to have one of its points at the given position of the screen
function showImagePoint(point, x, y) {
  const container = getPreviewContainer();
  const area = container.querySelector("img").getBoundingClientRect();
  container.scrollLeft += area.left + point.x * area.width - x;
  container.scrollTop += area.top + point.y * area.height - y;
}

// Shows the image at its real size, or back to fit in the window.
// event: the click on the image, to have that point in the center
function toggleZoom(event = null) {
  if (!previewedImageSize) return;

  if (isPreviewZoomed()) {
    setZoomScale(null);
  } else if (getFitScale() < 1) {
    const point = event ? getImagePoint(event.clientX, event.clientY) : { x: 0.5, y: 0.5 };
    setZoomScale(1);
    const area = getPreviewContainer().getBoundingClientRect();
    showImagePoint(point, area.left + area.width / 2, area.top + area.height / 2);
  }
  updateZoom();
}

////////////////////////////////////////
// Moving the image with the mouse or a finger, and zooming with two

// The point between the first two pointers, and their distance. With only one it's 0
function getPointersPosition() {
  const [a, b = a] = imagePointers.values();
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    distance: Math.hypot(a.x - b.x, a.y - b.y),
  };
}

// Also when a finger is added or lifted, or the image would jump
function startImageGesture() {
  const start = getPointersPosition();
  imageGesture = {
    start,
    last: { ...start, time: performance.now() },
    point: getImagePoint(start.x, start.y),
    scale: zoomScale ?? getFitScale(),
  };
}

function onImagePointerDown(event) {
  if (event.pointerType === "mouse" && event.button !== 0) return;

  if (imagePointers.size === 0) wasDragged = false;
  imageSpeed = { x: 0, y: 0 };
  imagePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  startImageGesture();
}

function onImagePointerMove(event) {
  if (!imagePointers.has(event.pointerId)) return;
  imagePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

  const container = getPreviewContainer();
  const { start, last, point, scale } = imageGesture;
  const { x, y, distance } = getPointersPosition();

  if (imagePointers.size > 1) {
    const fitScale = getFitScale();
    const maxScale = Math.max(1, fitScale * MAX_PINCH_ZOOM);
    const newScale = (scale * distance) / Math.max(1, start.distance);
    wasDragged = true;
    setZoomScale(Math.min(maxScale, Math.max(fitScale, newScale)));
  } else {
    if (!isPreviewZoomed()) return;
    if (Math.hypot(x - start.x, y - start.y) > DRAG_THRESHOLD) wasDragged = true;
    if (!wasDragged) return;
    // Not before, or the click would not be on the image
    container.setPointerCapture(event.pointerId);
  }

  container.classList.add("dragging");
  showImagePoint(point, x, y);

  const time = performance.now();
  const elapsed = Math.max(1, time - last.time);
  imageSpeed = { x: (last.x - x) / elapsed, y: (last.y - y) / elapsed };
  imageGesture.last = { x, y, time };
}

function onImagePointerUp(event) {
  if (!imagePointers.delete(event.pointerId)) return;
  if (imagePointers.size > 0) {
    startImageGesture();
    imageSpeed = { x: 0, y: 0 };
    return;
  }

  getPreviewContainer().classList.remove("dragging");
  updateZoom();

  // If the finger was still before being lifted, the image doesn't have to move
  const isStill = performance.now() - imageGesture.last.time > 50;
  const isReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (event.pointerType !== "mouse" && !isStill && !isReduced) slideImage();
}

// The image slows down until it stops, or until it's touched again
function slideImage() {
  const container = getPreviewContainer();
  let lastTime = performance.now();

  const move = (time) => {
    const elapsed = Math.max(0, time - lastTime);
    lastTime = time;
    if (!isPreviewZoomed() || Math.hypot(imageSpeed.x, imageSpeed.y) < 0.02) return;

    container.scrollLeft += imageSpeed.x * elapsed;
    container.scrollTop += imageSpeed.y * elapsed;
    const slowdown = Math.exp(-elapsed / 325);
    imageSpeed = { x: imageSpeed.x * slowdown, y: imageSpeed.y * slowdown };
    requestAnimationFrame(move);
  };
  requestAnimationFrame(move);
}
