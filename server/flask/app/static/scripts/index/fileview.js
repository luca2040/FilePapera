// Preview of the files: which ones can be opened, and how their content is shown.
// The window around them is in ui/previewWindow.js

const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "gif", "bmp", "svg", "webp", "ico"];
const TEXT_EXTENSIONS = ["txt", "gitignore"];

const MB = 1024 * 1024;

// For each type of preview, the largest file that can be opened
const PREVIEW_MAX_SIZES = {
  markdown: MB,
  text: MB,
  code: MB,
  image: 50 * MB,
  pdf: 500 * MB,
};

function getFileExtension(name) {
  return name.includes(".") ? name.split(".").pop().toLowerCase() : "";
}

// Returns the language of a file with code, or null
function getCodeLanguage(name) {
  const extension = getFileExtension(name);
  const language = MD_LANGUAGES.find(
    ({ ext, name: names }) =>
      ext.includes(extension) || names?.includes(name.toLowerCase())
  );
  return language?.lang ?? null;
}

// Returns null if the file can't be opened
function getPreviewType({ name, size }) {
  const extension = getFileExtension(name);
  let type;

  if (extension === "md") type = "markdown";
  else if (extension === "pdf") type = "pdf";
  else if (TEXT_EXTENSIONS.includes(extension)) type = "text";
  else if (IMAGE_EXTENSIONS.includes(extension)) type = "image";
  else if (getCodeLanguage(name)) type = "code";

  return type && size <= PREVIEW_MAX_SIZES[type] ? type : null;
}

function openPreview(element) {
  const type = getPreviewType(element);
  if (!type) return;

  // A new element for each file: if another one is opened before this is loaded, this one
  // is not in the page anymore and can't replace it
  const content = createElement("div");
  showPreviewWindow(element, type, content);

  if (type === "image") displayImage(element, content);
  else if (type === "pdf") displayPdf(element, content);
  else return displayText(element, type, content);
}

function displayImage({ path, name }, content) {
  const image = createElement("img");
  image.alt = name;
  image.draggable = false; // Or it couldn't be moved with the mouse when zoomed

  // The size is known long before the end of the loading. The window takes its shape
  // immediately, and the image appears inside of it
  const sizeCheck = setInterval(() => {
    if (!image.isConnected) clearInterval(sizeCheck);
    else if (image.naturalWidth) setSize();
  }, 50);
  const setSize = () => {
    clearInterval(sizeCheck);
    if (image.isConnected) setPreviewImage(image, getFileExtension(name) === "svg");
  };

  image.onload = () => {
    setSize();
    image.classList.add("loaded");
    hidePreviewLoader(content);
  };
  image.onerror = () => {
    clearInterval(sizeCheck);
    showPreviewMessage(content, TRANSLATIONS.error_loading_image);
  };
  image.src = getDownloadUrl(path);
  content.append(image);
}

function displayPdf({ path, name }, content) {
  const frame = createElement("iframe");
  frame.title = name;
  frame.style.visibility = "hidden"; // It would be white
  frame.onload = () => {
    hidePreviewLoader(content);
    frame.style.visibility = "";
  };
  frame.src = getDownloadUrl(path, { pdf: true });
  content.append(frame);
}

async function displayText({ path, name }, type, content) {
  let text;
  try {
    text = await loadText(path);
  } catch (error) {
    console.error(error);
    showPreviewMessage(content, TRANSLATIONS.error_loading_file);
    return;
  }

  if (type === "text") {
    content.replaceChildren(text);
  } else if (type === "code") {
    const code = createElement("code", `language-${getCodeLanguage(name)}`, text);
    content.replaceChildren(createElement("pre", "", createLineNumbers(text), code));
  } else {
    // Markdown can contain html, and with it also scripts
    content.innerHTML = DOMPurify.sanitize(marked.parse(text));
    // Or following a link would leave the page
    content.querySelectorAll("a").forEach((link) => {
      link.target = "_blank";
      link.rel = "noopener";
    });
  }

  content.querySelectorAll("pre code").forEach((code) => hljs.highlightElement(code));
  hidePreviewLoader(content);
}

function createLineNumbers(text) {
  // The last line break doesn't start a new line
  const count = text.replace(/\n$/, "").split("\n").length;
  const numbers = createElement("div", "view-lines");
  numbers.dataset.lines = Array.from({ length: count }, (_, i) => i + 1).join("\n");
  return numbers;
}
