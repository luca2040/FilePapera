// What is around the list of files: path bar, folder tree and used storage

////////////////////////////////////////
// Path bar

function createReturnButton(onclick) {
  const button = createElement(
    "button",
    "view-button file-path-return",
    createElement("i", "fa fa-arrow-up")
  );
  button.ariaLabel = button.title = TRANSLATIONS.shortcut_parent;
  button.onclick = onclick;
  return button;
}

// The one of the page opens the folders. The ones in the windows have:
// clickable: if false it only shows the path
// onOpen: what to do with the path of the clicked folder
function createPathBar(path, { clickable = true, onOpen = null } = {}) {
  const isInWindow = !clickable || onOpen !== null;
  const open = onOpen ?? openFolder;
  const bar = createElement("div", "file-path-info no-text-select");

  const folders = ["/", ...getSubPaths(path)];
  for (const folder of folders) {
    const name = folder === "/" ? TRANSLATIONS.root_folder : folder.split("/").pop();
    const span = createElement(clickable ? "button" : "span", "path-folder", name);

    if (clickable) {
      span.onclick = () => open(folder);
      if (!isInWindow) makeDropTarget(span, folder);
    }

    if (folder !== "/") bar.append(createElement("i", "fa fa-chevron-right path-separator"));
    bar.append(span);
  }

  // If the path is too long, the end is more important than the start
  requestAnimationFrame(() => (bar.scrollLeft = bar.scrollWidth));

  const container = createElement(
    "div",
    `file-path-container ${isInWindow ? "in-window" : ""}`,
    bar
  );
  if (!isInWindow && folders.length > 1) {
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
    "toolbar",
    createElement(
      "div",
      "file-path-container",
      createReturnButton(() => openFolder("/")),
      createElement("div", "file-path-info no-text-select", message)
    )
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
        const isOpen = element.path === openFolders[level];
        const icon = createElement("i", `fa fa-fw ${isOpen ? "fa-folder-open" : "fa-folder"}`);
        const node = createElement("button", "node", icon, createElement("span", "", element.name));
        node.title = element.name;
        node.onclick = () => openFolder(element.path);
        makeDropTarget(node, element.path);

        const item = createElement("li", "", node);
        if (element.path === path) {
          node.classList.add("current");
        } else if (isOpen) {
          node.classList.add("current-less");
          item.append(createElement("ul", "", ...createLevel(level + 1)));
        }
        return item;
      });
  };

  const root = document.getElementById("root-node");
  root.className = `node ${openFolders.length ? "current-less" : "current"}`;
  root.onclick = () => openFolder("/");
  makeDropTarget(root, "/");

  document.getElementById("main-node-group").replaceChildren(...createLevel(0));
  document.querySelector(".tree .node.current")?.scrollIntoView({ block: "nearest" });
}

////////////////////////////////////////
// Used storage

function displayStorage({ used_size, max_size }) {
  const used = (used_size / max_size) * 100;
  const percent = `${used.toFixed(1)}%`;

  document.getElementById("storage").dataset.level =
    used >= 95 ? "full" : used >= 85 ? "high" : "normal";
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
