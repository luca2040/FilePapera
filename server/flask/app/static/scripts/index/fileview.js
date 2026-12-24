// Preview of the files: which ones can be opened, and how their content is shown.
// The window around them is in ui/previewWindow.js

const EXTENSIONS = {
  markdown: ["md", "markdown"],
  pdf: ["pdf"],
  image: "jpg jpeg jfif png apng gif bmp svg webp avif ico".split(" "),
  video: "mp4 m4v webm mov mkv ogv".split(" "),
  audio: "mp3 m4a aac wav ogg oga opus flac".split(" "),
  text: (
    "txt text log csv tsv srt vtt rst env conf cfg config properties lock " +
    "gitignore gitattributes gitmodules dockerignore editorconfig npmrc htaccess"
  ).split(" "),
};

const MB = 1024 * 1024;

// For each type of preview, the largest file that can be opened
const PREVIEW_MAX_SIZES = {
  markdown: MB,
  text: MB,
  code: MB,
  image: 50 * MB,
  pdf: 500 * MB,
  video: Infinity, // Only the part that is being watched is loaded
  audio: Infinity,
};

const EDITABLE_TYPES = ["markdown", "text", "code"];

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
function getPreviewType({ name, size, hidden }) {
  if (hidden) return null; // The content of "._photo.jpg" is not an image

  const extension = getFileExtension(name);
  let type = Object.keys(EXTENSIONS).find((key) => EXTENSIONS[key].includes(extension));

  if (!type && getCodeLanguage(name)) type = "code";
  // Files like LICENSE. If the content is something else, displayText tells it
  if (!type && !extension) type = "text";

  return type && size <= PREVIEW_MAX_SIZES[type] ? type : null;
}

// edit: to open a text file directly in the editor
function openPreview(element, { edit = false } = {}) {
  const type = getPreviewType(element);
  if (!type) return;

  // A new element for each file: if another one is opened before this is loaded, this one
  // is not in the page anymore and can't replace it
  const content = createElement("div");
  showPreviewWindow(element, type, content);

  if (type === "image") displayImage(element, content);
  else if (type === "pdf") displayPdf(element, content);
  else if (type === "video" || type === "audio") displayMedia(element, type, content);
  else return displayText(element, type, content, edit);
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

function displayMedia({ path }, type, content) {
  const media = createElement(type);
  media.controls = true;
  media.preload = "metadata";

  media.onloadedmetadata = () => {
    if (!media.isConnected) return;
    if (media.videoWidth) {
      setPreviewShape({ width: media.videoWidth, height: media.videoHeight });
    }
    hidePreviewLoader(content);
  };
  // The browser may not know the format
  media.onerror = () => showPreviewMessage(content, TRANSLATIONS.error_playing_file);
  media.src = getDownloadUrl(path);
  content.append(media);
}

// Returns null if it's not a text
function decodeText(buffer) {
  let text;
  let isEditable = true;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer);
  } catch (_) {
    // An old encoding. It can be shown, but it would be damaged by saving it as utf-8
    text = new TextDecoder("windows-1252").decode(buffer);
    isEditable = false;
  }
  return text.includes("\0") ? null : { text, isEditable };
}

async function displayText(element, type, content, edit) {
  const { path, name } = element;
  let decoded;
  try {
    decoded = decodeText(await loadContent(path));
  } catch (error) {
    console.error(error);
    showPreviewMessage(content, TRANSLATIONS.error_loading_file);
    return;
  }
  if (!content.isConnected) return;
  if (!decoded) {
    showPreviewMessage(content, TRANSLATIONS.not_a_text);
    return;
  }

  const startEditor = () => openEditor(element, type, decoded.text);
  if (decoded.isEditable) allowEditing(startEditor);
  if (edit) return startEditor();

  const text = decoded.text.replace(/^\ufeff/, "");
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
  const numbers = createElement("div", "view-lines");
  // The last line break doesn't start a new line
  setLineNumbers(numbers, text.replace(/\n$/, "").split("\n").length);
  return numbers;
}

function setLineNumbers(numbers, count) {
  numbers.dataset.lines = Array.from({ length: count }, (_, i) => i + 1).join("\n");
}
