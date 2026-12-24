import { readFileSync } from "node:fs";
import { vi } from "vitest";
import { getGlobal, loadScript } from "./load.js";

const MB = 1024 * 1024;

export function loadUploadScripts() {
  globalThis.TRANSLATIONS = JSON.parse(
    readFileSync("server/flask/app/lang/en.json", "utf8")
  );
  Element.prototype.scrollIntoView = () => {}; // Not implemented by jsdom

  loadScript("index/upload.js");
  loadScript("index/ui/uploadList.js");
  loadScript("index/utils/api.js");
}

export function resetUploads() {
  document.body.innerHTML = `
    <button id="main-replace-button"></button>
    <button id="main-retry-button"></button>
    <button id="main-cancel-button"></button>
    <div id="new-files-uploading-list"></div>`;
  getGlobal("filesToProcessList").length = 0;
  getGlobal("activeChunkedUploads").clear();
  globalThis.reloadFilesRequest = vi.fn().mockResolvedValue(undefined);
  globalThis.computeFileHash = vi.fn().mockResolvedValue("a".repeat(64));
}

// The size is fake, to test large files without allocating them
export function makeFile(name, { size = 1, folder } = {}) {
  const file = new File(["x"], name.split("/").pop());
  Object.defineProperty(file, "size", { value: size });
  Object.defineProperty(file, "webkitRelativePath", { value: folder ? name : "" });
  file.slice = (start, end) => ({ size: Math.min(end, size) - start });
  return file;
}

export const makeBigFile = (name, options) =>
  makeFile(name, { size: 12 * MB, ...options });

export const fileEntry = (path) => ({
  isFile: true,
  fullPath: path,
  file: (resolve) => resolve(makeFile(path)),
});
/** Like in the browser, it gives its content a few elements at a time */
export const folderEntry = (path, children) => ({
  isDirectory: true,
  fullPath: path,
  createReader: () => {
    const left = [...children];
    return { readEntries: (resolve) => resolve(left.splice(0, 100)) };
  },
});
/** Drops files and folders of the computer on the given folder of the server */
export const drop = (entries, path = "/") => {
  const items = entries.map((entry) => ({ webkitGetAsEntry: () => entry }));
  return getGlobal("uploadFilesFromDragEvent")({ dataTransfer: { items } }, path);
};

export const list = () => getGlobal("filesToProcessList");
export const statuses = () => list().map((item) => item.status);
export const button = (id) => document.getElementById(`main-${id}-button`);
export const isVisible = (element) => element.style.display !== "none";
export const waitForStatuses = (expected) =>
  vi.waitFor(() => {
    if (statuses().join() !== expected.join()) {
      throw new Error(`Expected ${expected}, got ${statuses()}`);
    }
  });

/**
 * Replaces fetch and XMLHttpRequest with a fake server.
 * By default every request works. `handlers` can replace the answer of a route:
 * a function that receives the request and returns { status, body }, or a promise
 * to keep the request open.
 */
export function mockServer(handlers = {}) {
  const requests = [];
  const answers = {
    "/upload/available-files": () => ({
      body: { storageError: false, responseJSON: [] },
    }),
    "/upload/initiate": ({ data }) => ({
      body: {
        upload_id: "id-" + data.filename,
        chunk_size: 5 * MB,
        total_chunks: Math.ceil(data.total_size / (5 * MB)),
      },
    }),
    "/upload/compare-folders": () => ({ body: { existing: [], missing: [] } }),
    "/upload/status": () => ({ body: { status: "completed" } }),
    "/move": () => ({ body: { failed: [] } }),
    "/delete": () => ({ body: { failed: [] } }),
    ...handlers,
  };

  const handle = async (request) => {
    requests.push(request);
    const answer = await answers[request.route]?.(request);
    return { status: 200, body: {}, ...answer };
  };
  const parse = (url) => {
    const { pathname, searchParams } = new URL(url, "http://localhost");
    return { route: pathname, params: Object.fromEntries(searchParams) };
  };

  const isJSON = ({ headers }) => headers?.["Content-Type"] === "application/json";

  vi.stubGlobal("fetch", async (url, options = {}) => {
    const { status, body } = await handle({
      ...parse(url),
      data: isJSON(options) ? JSON.parse(options.body) : options.body,
      options,
    });
    return {
      ok: status < 300,
      status,
      json: async () => body,
      text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
      // A body that is not a string is made of the bytes of a file
      arrayBuffer: async () =>
        typeof body === "string" ? new TextEncoder().encode(body) : body,
    };
  });

  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      upload = {};
      open(_, url) {
        this.request = parse(url);
      }
      async send(body) {
        const progress = (loaded) =>
          this.upload.onprogress?.({ lengthComputable: true, loaded, total: 100 });
        Object.assign(this.request, { data: body, progress, xhr: this });
        const { status, body: answer } = await handle(this.request);
        if (this.aborted) return;
        this.status = status;
        this.responseText = JSON.stringify(answer);
        if (status === 0) this.onerror();
        else this.onload();
        this.onloadend();
      }
      abort() {
        this.aborted = true;
        this.onabort();
        this.onloadend();
      }
    }
  );

  return {
    requests,
    to: (route) => requests.filter((request) => request.route === route),
  };
}

/** An answer that stays open until release() is called */
export function pausedAnswer(answer = {}) {
  let release;
  const promise = new Promise((resolve) => (release = () => resolve(answer)));
  return { handler: () => promise, release };
}
