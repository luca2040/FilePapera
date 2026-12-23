import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getGlobal } from "./helpers/load.js";
import {
  button,
  isVisible,
  list,
  loadUploadScripts,
  makeBigFile,
  makeFile,
  mockServer,
  pausedAnswer,
  resetUploads,
  statuses,
  waitForStatuses,
} from "./helpers/uploads.js";

const select = (files, path = "/") => getGlobal("onFileSelect")(path, files);
const uploadedNames = (server) =>
  server.to("/upload/file").map(({ data }) => data.get("file").name);

beforeAll(loadUploadScripts);
beforeEach(() => {
  resetUploads();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("queue", () => {
  it("uploads the files one at a time and reloads the page list once", async () => {
    let open = 0;
    let maxOpen = 0;
    const server = mockServer({
      "/upload/file": async () => {
        maxOpen = Math.max(maxOpen, ++open);
        await Promise.resolve();
        open--;
      },
    });

    await select([makeFile("a"), makeFile("b"), makeFile("c")]);

    expect(uploadedNames(server)).toEqual(["a", "b", "c"]);
    expect(maxOpen).toBe(1);
    expect(statuses()).toEqual(["done", "done", "done"]);
    expect(reloadFilesRequest).toHaveBeenCalledTimes(1);
  });

  it("does nothing when no file is selected", async () => {
    const server = mockServer();
    await select([]);
    expect(server.requests).toEqual([]);
    expect(list()).toEqual([]);
  });

  it("uploads files added while others are uploading, without a second run", async () => {
    const first = pausedAnswer();
    const server = mockServer({
      "/upload/file": ({ data }) => data.get("file").name === "a" && first.handler(),
    });

    const run = select([makeFile("a")]);
    await waitForStatuses(["uploading"]);
    await select([makeFile("b")]);
    expect(statuses()).toEqual(["uploading", "queued"]);

    first.release();
    await run;
    expect(uploadedNames(server)).toEqual(["a", "b"]);
    expect(statuses()).toEqual(["done", "done"]);
  });

  it("uploads files added during the final reload", async () => {
    mockServer();
    reloadFilesRequest.mockImplementationOnce(() => select([makeFile("b")]));

    await select([makeFile("a")]);

    expect(statuses()).toEqual(["done", "done"]);
    expect(getGlobal("isProcessing")).toBe(false);
  });

  it("shows the error of a failed file and continues with the others", async () => {
    mockServer({
      "/upload/file": ({ data }) =>
        data.get("file").name === "a" && { status: 400, body: { error: "Disk broken" } },
    });

    await select([makeFile("a"), makeFile("b")]);

    expect(statuses()).toEqual(["error", "done"]);
    expect(list()[0].row.statusText.textContent).toBe("Disk broken");
  });

  it("does not reload the page list if nothing was uploaded", async () => {
    mockServer({ "/upload/file": () => ({ status: 500 }) });
    await select([makeFile("a")]);
    expect(reloadFilesRequest).not.toHaveBeenCalled();
  });
});

describe("check of the selected files", () => {
  it("asks before overwriting, and overwrites only what was confirmed", async () => {
    const server = mockServer({
      "/upload/available-files": ({ data }) => ({
        body: {
          storageError: false,
          responseJSON: data.data
            .filter(({ filepath }) => !filepath.endsWith("new"))
            .map(({ id }) => ({ id, isfile: true, isfolder: false })),
        },
      }),
    });

    await select([makeFile("old1"), makeFile("new"), makeFile("old2")]);
    expect(statuses()).toEqual(["exists", "done", "exists"]);
    expect(uploadedNames(server)).toEqual(["new"]);

    list()[2].row.retryButton.click();
    await waitForStatuses(["exists", "done", "done"]);
    expect(uploadedNames(server)).toEqual(["new", "old2"]);
  });

  it("blocks a file with the same name of a folder", async () => {
    const server = mockServer({
      "/upload/available-files": ({ data }) => ({
        body: {
          storageError: false,
          responseJSON: [{ id: data.data[0].id, isfile: false, isfolder: true }],
        },
      }),
    });

    await select([makeFile("a")]);

    expect(statuses()).toEqual(["blocked"]);
    expect(list()[0].row.retryButton.hidden).toBe(true);
    expect(["replace", "retry", "cancel"].map(button).some(isVisible)).toBe(false);
    expect(server.to("/upload/file")).toEqual([]);
  });

  it("shows a single error when the storage is full", async () => {
    mockServer({
      "/upload/available-files": () => ({
        body: { storageError: true, responseJSON: [] },
      }),
    });

    await select([makeFile("a"), makeFile("b")]);

    expect(statuses()).toEqual(["blocked"]);
    expect(list()[0].row.container.textContent).toContain("Storage full");
  });

  it("uploads nothing if the check fails, without touching running uploads", async () => {
    const running = pausedAnswer();
    let checks = 0;
    const server = mockServer({
      "/upload/available-files": () =>
        ++checks === 1
          ? { body: { storageError: false, responseJSON: [] } }
          : { status: 500 },
      "/upload/file": running.handler,
    });

    const run = select([makeFile("a")]);
    await waitForStatuses(["uploading"]);
    await select([makeFile("b")]);
    expect(statuses()).toEqual(["uploading", "blocked"]);

    running.release();
    await run;
    expect(uploadedNames(server)).toEqual(["a"]);
  });
});

describe("folders", () => {
  it("keeps the subfolder of small and large files", async () => {
    const server = mockServer();

    await select(
      [
        makeFile("photos/2024/small.jpg", { folder: true }),
        makeBigFile("photos/2024/big.mov", { folder: true }),
      ],
      "/dest"
    );

    const checked = server.to("/upload/available-files")[0].data.data;
    expect(checked.map(({ filepath }) => filepath)).toEqual([
      "/dest/photos/2024/small.jpg",
      "/dest/photos/2024/big.mov",
    ]);
    expect(uploadedNames(server)).toEqual(["photos/2024/small.jpg"]);
    expect(server.to("/upload/initiate")[0].data).toMatchObject({
      filename: "photos/2024/big.mov",
      target_path: "/dest",
    });
  });
});

describe("drag and drop", () => {
  // Like the browser, a folder gives its content a few elements at a time
  const fileEntry = (path) => ({
    isFile: true,
    fullPath: path,
    file: (resolve) => resolve(makeFile(path)),
  });
  const folderEntry = (path, children) => ({
    isDirectory: true,
    fullPath: path,
    createReader: () => {
      const left = [...children];
      return { readEntries: (resolve) => resolve(left.splice(0, 100)) };
    },
  });
  const drop = (entries, path = "/") => {
    const items = entries.map((entry) => ({ webkitGetAsEntry: () => entry }));
    return getGlobal("uploadFilesFromDragEvent")({ dataTransfer: { items } }, path);
  };

  beforeEach(() => {
    document.body.insertAdjacentHTML("beforeend", '<button id="upload-file-button">');
  });

  it("keeps the structure of the folders", async () => {
    const server = mockServer();

    await drop([
      folderEntry("/photos", [
        fileEntry("/photos/a.jpg"),
        folderEntry("/photos/2024", [fileEntry("/photos/2024/a.jpg")]),
        folderEntry("/photos/empty", []),
      ]),
      fileEntry("/alone.txt"),
    ]);

    expect(uploadedNames(server)).toEqual([
      "photos/a.jpg",
      "photos/2024/a.jpg",
      "alone.txt",
    ]);
    expect(statuses()).toEqual(["done", "done", "done"]);
  });

  it("reads all the files of a big folder", async () => {
    mockServer();
    const files = Array.from({ length: 250 }, (_, i) => fileEntry(`/big/${i}`));
    await drop([folderEntry("/big", files)]);
    expect(list().map((item) => item.relativePath)).toEqual(
      files.map((file) => file.fullPath.slice(1))
    );
  });

  it("opens the upload window before reading the files", async () => {
    mockServer();
    const opened = vi.fn();
    document.getElementById("upload-file-button").onclick = opened;
    const run = drop([fileEntry("/a")]);
    expect(opened).toHaveBeenCalledTimes(1);
    await run;
  });

  it("shows an error if a file can't be read, and uploads nothing", async () => {
    const server = mockServer();
    const broken = { ...fileEntry("/dir/b"), file: (_, reject) => reject(new Error("no")) };

    await drop([folderEntry("/dir", [fileEntry("/dir/a"), broken])]);

    expect(statuses()).toEqual(["blocked"]);
    expect(list()[0].row.container.textContent).toContain("Error reading the file.");
    expect(server.requests).toEqual([]);
  });
});

describe("cancel and retry", () => {
  it("cancels everything that is pending, and nothing else", async () => {
    const paused = pausedAnswer();
    const server = mockServer({
      "/upload/available-files": ({ data }) => ({
        body: {
          storageError: false,
          responseJSON: [{ id: data.data[3].id, isfile: true, isfolder: false }],
        },
      }),
      "/upload/file": ({ data }) => data.get("file").name === "b" && paused.handler(),
    });

    const run = select(["a", "b", "c", "existing"].map((name) => makeFile(name)));
    await waitForStatuses(["done", "uploading", "queued", "exists"]);
    button("cancel").click();
    expect(statuses()).toEqual(["done", "cancelled", "cancelled", "exists"]);
    await run;

    // The state must stay the same after the aborted upload ends
    expect(statuses()).toEqual(["done", "cancelled", "cancelled", "exists"]);
    expect(server.to("/upload/file")[1].xhr.aborted).toBe(true);
    expect(uploadedNames(server)).toEqual(["a", "b"]);
    expect(isVisible(button("cancel"))).toBe(false);
  });

  it("retry all does not overwrite the files waiting for confirmation", async () => {
    let shouldFail = true;
    const server = mockServer({
      "/upload/available-files": ({ data }) => ({
        body: {
          storageError: false,
          responseJSON: [{ id: data.data[1].id, isfile: true, isfolder: false }],
        },
      }),
      "/upload/file": () => shouldFail && { status: 400 },
    });

    await select([makeFile("a"), makeFile("existing")]);
    expect(statuses()).toEqual(["error", "exists"]);
    expect([isVisible(button("retry")), isVisible(button("replace"))]).toEqual([true, true]);

    shouldFail = false;
    button("retry").click();
    await waitForStatuses(["done", "exists"]);
    expect(isVisible(button("retry"))).toBe(false);

    button("replace").click();
    await waitForStatuses(["done", "done"]);
    expect(uploadedNames(server)).toEqual(["a", "a", "existing"]);
  });

  it("can retry right after cancelling, even before the old upload stopped", async () => {
    const hash = pausedAnswer("b".repeat(64));
    computeFileHash.mockImplementationOnce(hash.handler);
    const server = mockServer();

    const run = select([makeFile("a")]);
    await waitForStatuses(["hashing"]);
    list()[0].row.removeButton.click();
    list()[0].row.retryButton.click();
    expect(statuses()).toEqual(["queued"]);

    hash.release();
    await run;
    expect(statuses()).toEqual(["done"]);
    expect(server.to("/upload/file")).toHaveLength(1);
  });

  it("does not upload a file cancelled while hashing", async () => {
    const hash = pausedAnswer("a".repeat(64));
    computeFileHash.mockImplementationOnce(hash.handler);
    const server = mockServer();

    const run = select([makeBigFile("a"), makeFile("b")]);
    await waitForStatuses(["hashing", "queued"]);
    list()[0].row.removeButton.click();
    hash.release();
    await run;

    expect(statuses()).toEqual(["cancelled", "done"]);
    expect(server.to("/upload/initiate")).toEqual([]);
  });

  it("removes a cancelled file from the list with a second click", async () => {
    const paused = pausedAnswer();
    mockServer({ "/upload/file": paused.handler });

    const run = select([makeFile("a")]);
    await waitForStatuses(["uploading"]);
    const { removeButton, container } = list()[0].row;
    removeButton.click();
    expect(container.isConnected).toBe(true);
    removeButton.click();
    expect(container.isConnected).toBe(false);
    expect(list()).toEqual([]);
    await run;
  });

  it("reopening the window hides completed files but keeps the failed ones", async () => {
    mockServer({
      "/upload/file": ({ data }) => data.get("file").name === "a" && { status: 400 },
    });
    await select([makeFile("a"), makeFile("b")]);
    getGlobal("clearFinishedUploads")();
    expect(statuses()).toEqual(["error"]);
  });
});

describe("list rows", () => {
  it("shows the name of the file as text, not as html", async () => {
    mockServer();
    const name = "<img src=x onerror=alert(1)>.txt";
    await select([makeFile(name)]);
    const { container } = list()[0].row;
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".upload-row-name").textContent).toBe(name);
  });

  it("shows the real progress, starting from zero in every phase", async () => {
    const hash = pausedAnswer("a".repeat(64));
    computeFileHash.mockImplementationOnce((file, onProgress) => {
      onProgress(0.5);
      return hash.handler();
    });
    const paused = pausedAnswer();
    const server = mockServer({ "/upload/file": paused.handler });

    const run = select([makeFile("a")]);
    await waitForStatuses(["hashing"]);
    const { progressBar, statusText } = list()[0].row;
    expect(progressBar.style.transform).toBe("scaleX(0.5)");
    expect(statusText.textContent).toBe("Checking 50%");

    hash.release();
    await waitForStatuses(["uploading"]);
    expect(progressBar.style.transform).toBe("scaleX(0)");

    await vi.waitFor(() => expect(server.to("/upload/file")).toHaveLength(1));
    server.to("/upload/file")[0].progress(25);
    expect(progressBar.style.transform).toBe("scaleX(0.25)");
    expect(statusText.textContent).toBe("Uploading 25%");

    paused.release();
    await run;
    expect(progressBar.style.transform).toBe("scaleX(1)");
    expect(statusText.textContent).toBe("Uploaded");
  });
});

describe("leaving the page", () => {
  const leave = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it("asks for confirmation only while uploading, without cancelling anything", async () => {
    const paused = pausedAnswer();
    const server = mockServer({ "/upload/chunk": paused.handler });

    expect(leave()).toBe(false);
    const run = select([makeBigFile("a")]);
    await vi.waitFor(() => expect(server.to("/upload/chunk")).toHaveLength(3));

    // The user can still choose to stay
    expect(leave()).toBe(true);
    expect(server.to("/upload/cancel")).toEqual([]);

    window.dispatchEvent(new Event("pagehide"));
    expect(server.to("/upload/cancel")).toHaveLength(1);
    expect(server.to("/upload/cancel")[0].options.keepalive).toBe(true);

    paused.release();
    await run;
    expect(leave()).toBe(false);
  });
});
