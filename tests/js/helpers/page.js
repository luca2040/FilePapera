import { readFileSync } from "node:fs";
import { vi } from "vitest";
import { getGlobal, loadScript } from "./load.js";
import { mockServer } from "./uploads.js";

const SCRIPTS = [
  "fileview.js",
  "script.js",
  "upload.js",
  "ui/dragDrop.js",
  "ui/editor.js",
  "ui/files.js",
  "ui/linksWindow.js",
  "ui/modals.js",
  "ui/moveWindow.js",
  "ui/navigation.js",
  "ui/previewWindow.js",
  "ui/selection.js",
  "ui/shortcuts.js",
  "ui/uploadList.js",
  "utils/api.js",
  "utils/constants.js",
  "utils/page.js",
];

/** Loads the real page with all of its scripts, in the same order as the bundle */
export function loadPage() {
  globalThis.TRANSLATIONS = JSON.parse(
    readFileSync("server/flask/app/lang/en.json", "utf8")
  );
  Element.prototype.scrollIntoView = () => {}; // Not implemented by jsdom
  // Node has its own, which hides the one of the page and doesn't work without a file
  Object.defineProperty(globalThis, "localStorage", {
    value: globalThis.jsdom.window.localStorage,
    configurable: true,
  });
  setPageHtml();
  SCRIPTS.forEach((script) => loadScript(`index/${script}`));
}

function setPageHtml() {
  const html = readFileSync("server/flask/app/templates/index.html", "utf8");
  const body = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
  document.body.innerHTML = body.replace(/{%.*?%}|{{.*?}}|<script.*?<\/script>/gs, "");
}

export const file = (path, fields = {}) => ({
  name: path.split("/").pop(),
  path,
  file: true,
  size: 1,
  creation_date: "2026-01-01",
  sort_date: 1,
  ...fields,
});
export const folder = (path, fields = {}) =>
  file(path, { file: false, size: null, ...fields });

/**
 * Opens the page at the given url. `folders` is the content of the server: its keys are the
 * paths, and it can be changed during the test.
 */
export async function openPage(folders, { url = "/index", handlers = {} } = {}) {
  setPageHtml();
  Object.assign(getGlobal("cursor"), { path: null, index: -1 }); // Like when the page is really loaded
  history.replaceState(null, "", url);
  const server = mockServer({
    "/list": ({ params }) => ({
      body: folders[params.path] ? { files: folders[params.path] } : { not_found: true },
    }),
    "/storage": () => ({ body: { used_size: 512, max_size: 1024 } }),
    ...handlers,
  });
  document.dispatchEvent(new Event("DOMContentLoaded"));
  await vi.waitFor(() => {
    if (!document.querySelector(".storage-text")) throw new Error("Page not loaded");
  });
  return server;
}

export const names = () =>
  Array.from(document.querySelectorAll("#all-files-container .file-name"), (name) => name.textContent);
export const row = (name) =>
  getGlobal("getAllRows")().find((r) => r.querySelector(".file-name").textContent === name);
export const click = (name, options) =>
  row(name)
    .querySelector(".file-info")
    .dispatchEvent(new MouseEvent("click", { bubbles: true, ...options }));
/** index: 0 download, 1 rename, 2 move, 3 public link, 4 delete */
export const clickAction = (name, index) =>
  row(name).querySelectorAll(".file-actions button")[index].click();
export const isOpen = (modal) =>
  document.getElementById(`${modal}-modal`).style.display === "flex";
export const press = (key, target = document.activeElement, options = {}) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options })
  );
export const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
