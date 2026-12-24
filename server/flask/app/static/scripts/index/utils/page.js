// The state of the page is in its url:
// path: the open folder
// sortBy: 0 name, 1 date, 2 size
// viewOrder: true if the order is reversed
// notfound: present if the server didn't find the requested page

const SORT_OPTIONS = 3;

function getUrlParams() {
  return new URLSearchParams(window.location.search);
}

function getUrlWithParams(params) {
  return `${window.location.pathname}?${params}`;
}

function getPagePath() {
  return getUrlParams().get("path") || "/";
}

function isNotFoundPage() {
  return getUrlParams().get("notfound") === "true";
}

// Opens a folder, adding it to the history of the browser
function openFolder(path) {
  const params = getUrlParams();
  const isSamePage = getPagePath() === path && !isNotFoundPage();

  params.set("path", path);
  params.delete("notfound");
  if (!isSamePage) history.pushState(null, "", getUrlWithParams(params));

  return reloadFilesRequest();
}

function getFileViewOrder() {
  const params = getUrlParams();
  const sort = Number(params.get("sortBy"));

  return {
    sort: Number.isInteger(sort) && sort >= 0 && sort < SORT_OPTIONS ? sort : 0,
    reversed: params.get("viewOrder") === "true",
  };
}

// Replaces the current page in the history, to not have to go back through every order
function setFileViewOrder(sort, reversed) {
  const params = getUrlParams();
  params.set("sortBy", sort);
  params.set("viewOrder", reversed);
  history.replaceState(history.state, "", getUrlWithParams(params));
}

// Gets all the folders that lead to the given path
// Example: "/folder/subfolder/file" -> ["/folder", "/folder/subfolder", "/folder/subfolder/file"]
function getSubPaths(path) {
  const parts = path.split("/").filter((part) => part);
  return parts.map((_, index) => "/" + parts.slice(0, index + 1).join("/"));
}

function downloadFile(path) {
  const link = createElement("a");
  link.href = getDownloadUrl(path);
  link.download = "";
  link.click();
}

// Creates an html element. Strings given as children are shown as they are, never as html:
// use this instead of innerHTML, because file names can contain anything
function createElement(tag, className = "", ...children) {
  const element = document.createElement(tag);
  element.className = className;
  element.append(...children);
  return element;
}

// For the requests that change many files, and continue if one of them fails
function showFailure(failed) {
  if (failed.length === 0) return;
  const { path, error } = failed[0];
  showError(new RequestError(`${path}: ${error}`, 400));
}

// For errors that have no better place to be shown
function showError(error) {
  console.error(error);

  if (error.status === 401) {
    window.location.href = "/login";
    return;
  }

  // Leaving the page interrupts its requests, and that is not an error to show. If the
  // user is really leaving, the page is gone before the end of the delay
  const delay = error.status === 0 ? 1000 : 0;
  setTimeout(() => alert(`${TRANSLATIONS.problem_occurred} ${error.message}`), delay);
}
