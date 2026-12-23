// What is around the list of files: path bar, folder tree and used storage

////////////////////////////////////////
// Path bar

function createReturnButton(onclick) {
  const button = createElement(
    "button",
    "upload-file file-path-return no-margin-bottom",
    createElement("i", "fa fa-level-up return-span")
  );
  button.style.marginRight = "10px";
  button.onclick = onclick;
  return createElement("div", "", button);
}

// clickable: if false it only shows the path
function createPathBar(path, { clickable = true } = {}) {
  const bar = createElement(
    "div",
    `file-path-info no-text-select ${clickable ? "no-margin-bottom" : "dark"}`
  );

  const folders = ["/", ...getSubPaths(path)];
  for (const folder of folders) {
    const name = folder === "/" ? "/" : folder.split("/").pop();
    const span = createElement("span", "path-folder", name);

    if (clickable) {
      span.onclick = () => openFolder(folder);
      makeDropTarget(span, folder);
    } else {
      span.classList.add("no-selection");
    }

    bar.append(span, createElement("span", "path-separator", ">"));
  }

  const container = createElement("div", "file-path-container", bar);
  if (clickable && folders.length > 1) {
    container.prepend(createReturnButton(() => openFolder(folders.at(-2))));
  }
  return container;
}

function createNotFoundBar() {
  const message = createElement(
    "span",
    "path-separator error",
    TRANSLATIONS.path_not_found
  );

  return createElement(
    "div",
    "file-path-container",
    createReturnButton(() => openFolder("/")),
    createElement("div", "file-path-info no-text-select no-margin-bottom", message)
  );
}

////////////////////////////////////////
// Folder tree

// Returns the content of all the folders that lead to the given path, without the last one
function loadTreeFolders(path) {
  const parents = ["/", ...getSubPaths(path)].slice(0, -1);
  return Promise.all(parents.map(loadFileList));
}

// folders: result of loadTreeFolders
function displayFolderTree(path, folders) {
  const openFolders = getSubPaths(path);

  const createLevel = (level) => {
    const elements = folders[level]?.files ?? [];

    return elements
      .filter((element) => !element.file)
      .map((element) => {
        const node = createElement("div", "node");
        node.onclick = () => openFolder(element.path);
        makeDropTarget(node, element.path);

        const item = createElement("li", "", node);
        if (element.path === path) {
          node.classList.add("current");
        } else if (element.path === openFolders[level]) {
          node.classList.add("current-less");
          item.append(createElement("ul", "", ...createLevel(level + 1)));
        }
        return item;
      });
  };

  const root = document.getElementById("root-node");
  root.className = `node node-main ${openFolders.length ? "current-less" : "current"}`;
  root.onclick = () => openFolder("/");
  makeDropTarget(root, "/");

  document.getElementById("main-node-group").replaceChildren(...createLevel(0));
  scrollTree();
}

// Keeps the open folder visible
function scrollTree() {
  const tree = document.querySelector(".tree");
  tree.scrollLeft = tree.scrollWidth;
}

////////////////////////////////////////
// Used storage

function displayStorage({ used_size, max_size }) {
  const percent = `${((used_size / max_size) * 100).toFixed(1)}%`;

  document.getElementById("storage-bar-progress").style.width = percent;
  document
    .getElementById("storage-bar-info")
    .replaceChildren(
      createElement(
        "span",
        "storage-text",
        `${formatFileSize(used_size)} / ${formatFileSize(max_size)}`
      ),
      createElement("span", "storage-percentage", percent)
    );
}

////////////////////////////////////////
// Sidebar, on small screens

function toggleSidebar() {
  document.querySelector(".sidebar").classList.toggle("active");
}

function closeSidebar() {
  document.querySelector(".sidebar").classList.remove("active");
}
