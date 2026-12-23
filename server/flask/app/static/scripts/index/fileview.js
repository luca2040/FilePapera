// Preview of the files

const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "gif", "bmp", "svg", "webp", "ico"];
const TEXT_EXTENSIONS = ["txt", "gitignore"];

const MB = 1024 * 1024;

// For each type of preview, the largest file that can be opened and the classes of the window
const PREVIEW_TYPES = {
  markdown: { maxSize: MB, className: "y w" },
  text: { maxSize: MB, className: "x y text-preview" },
  code: { maxSize: MB, className: "x y cdbg" },
  image: { maxSize: 50 * MB, className: "y-image" },
  pdf: { maxSize: 500 * MB, className: "" },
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

  return type && size <= PREVIEW_TYPES[type].maxSize ? type : null;
}

function openPreview(element) {
  const type = getPreviewType(element);
  if (!type) return;

  const loader = createElement(
    "div",
    "loading-container",
    createElement("div", "loading-icon")
  );

  // A new container for each file: if another one is opened before this is loaded, this one
  // is not in the page anymore and can't replace it
  const container = createElement(
    "div",
    `view-modal-element scrollable ${PREVIEW_TYPES[type].className}`,
    loader
  );
  container.id = "view-file-content";
  document.getElementById("view-file-content").replaceWith(container);
  document.getElementById("view-file-title").textContent = element.name;
  openModal("view-file-modal");

  if (type === "image") displayImage(element, container, loader);
  else if (type === "pdf") displayPdf(element, container, loader);
  else return displayText(element, type, container);
}

function displayImage({ path }, container, loader) {
  const image = createElement("img", "view-image");
  image.style.display = "none";
  image.onload = () => {
    loader.remove();
    image.style.display = "block";
  };
  image.onerror = () => container.replaceChildren(TRANSLATIONS.error_loading_image);
  image.src = getDownloadUrl(path);
  container.append(image);
}

function displayPdf({ path }, container, loader) {
  const frame = createElement("iframe", "view-pdf");
  frame.style.display = "none";
  frame.onload = () => {
    loader.remove();
    frame.style.display = "block";
  };
  frame.src = getDownloadUrl(path, { pdf: true });
  container.append(frame);
}

async function displayText({ path, name }, type, container) {
  let text;
  try {
    text = await loadText(path);
  } catch (error) {
    console.error(error);
    container.replaceChildren(TRANSLATIONS.error_loading_file);
    return;
  }

  if (type === "text") {
    container.replaceChildren(text);
  } else if (type === "code") {
    const code = createElement("code", `language-${getCodeLanguage(name)}`, text);
    container.replaceChildren(createElement("pre", "", code));
  } else {
    // Markdown can contain html, and with it also scripts
    container.innerHTML = DOMPurify.sanitize(marked.parse(text));
  }

  container.querySelectorAll("pre code").forEach((code) => hljs.highlightElement(code));
}
