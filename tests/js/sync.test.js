import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getGlobal } from "./helpers/load.js";
import { isOpen, loadPage, openPage, settle } from "./helpers/page.js";
import { drop, fileEntry, folderEntry, statuses, waitForStatuses } from "./helpers/uploads.js";

const questions = () => Array.from(document.querySelectorAll(".sync-question"));
const answer = (label, question = questions()[0]) =>
  Array.from(question.querySelectorAll("button"))
    .find((button) => button.textContent === label)
    .click();
const waitForQuestion = () => vi.waitFor(() => expect(questions()).toHaveLength(1));

const photos = () =>
  folderEntry("/photos", [
    fileEntry("/photos/a.jpg"),
    folderEntry("/photos/new", [fileEntry("/photos/new/b.jpg")]),
    folderEntry("/photos/empty", []),
  ]);
const missing = [
  { path: "/dir/photos/old", file: false },
  { path: "/dir/photos/<b>x.jpg", file: true },
  { path: "/dir/photos/._a.jpg", file: true, hidden: true },
];
const missingPaths = missing.map(({ path }) => path);

// a.jpg and alone.txt are already on the server
const start = (handlers = {}) =>
  openPage(
    { "/": [] },
    {
      handlers: {
        "/upload/compare-folders": () => ({ body: { existing: ["photos"], missing } }),
        "/upload/available-files": ({ data }) => ({
          body: {
            storageError: false,
            responseJSON: data.data
              .filter(({ filepath }) => /a\.jpg|alone/.test(filepath))
              .map(({ id }) => ({ id, isfolder: false, isfile: true })),
          },
        }),
        ...handlers,
      },
    }
  );

beforeAll(loadPage);
beforeEach(() => {
  vi.stubGlobal("alert", vi.fn());
  vi.spyOn(console, "error").mockImplementation(() => {});
  globalThis.computeFileHash = vi.fn().mockResolvedValue("a".repeat(64));
  const uploads = getGlobal("filesToProcessList");
  uploads.splice(0, uploads.length);
});
afterEach(async () => {
  questions().forEach((question) => answer(TRANSLATIONS.cancel_label, question));
  await settle();
  getGlobal("filesToProcessList").length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("dropping a folder that is already on the server", () => {
  it("asks what to do, showing what would be deleted", async () => {
    const server = await start();
    const run = drop([photos()], "/dir");
    await waitForQuestion();

    expect(server.to("/upload/compare-folders")[0].data).toEqual({
      path: "/dir",
      folders: ["photos", "photos/new", "photos/empty"],
      files: ["photos/a.jpg", "photos/new/b.jpg"],
    });
    const rows = Array.from(document.querySelectorAll(".sync-missing div"));
    expect(rows.map((row) => row.textContent)).toEqual(missingPaths);
    expect(rows.map((row) => row.className)).toEqual([
      "add-folder-icon",
      "add-file-icon",
      "add-file-icon hidden-file",
    ]);
    expect(document.activeElement.textContent).toBe(TRANSLATIONS.only_upload_label);

    // Nothing happens before the answer, also if the window is closed and opened again
    getGlobal("closeModal")();
    await settle();
    getGlobal("openUploadWindow")("/");
    expect(questions()).toHaveLength(1);
    expect(server.to("/upload/available-files")).toEqual([]);

    answer(TRANSLATIONS.cancel_label);
    await run;
    expect(questions()).toEqual([]);
    expect(statuses()).toEqual([]);
    expect(server.to("/delete")).toEqual([]);
  });

  it("only upload: asks before replacing, and deletes nothing", async () => {
    const server = await start();
    const run = drop([photos()], "/dir");
    await waitForQuestion();
    answer(TRANSLATIONS.only_upload_label);
    await run;
    expect(statuses()).toEqual(["exists", "done"]);
    expect(server.to("/delete")).toEqual([]);
  });

  it("sync: replaces the files of the folder, then deletes the other ones", async () => {
    const server = await start();
    const run = drop([photos(), fileEntry("/alone.txt")], "/dir");
    await waitForQuestion();
    answer(TRANSLATIONS.sync_label);
    await run;

    // What is not in the folder is not part of the sync
    expect(statuses()).toEqual(["done", "done", "exists"]);
    expect(server.to("/delete")).toHaveLength(1);
  });

  it("sync: deletes only once, after the last upload and before the refresh", async () => {
    const server = await start();
    const run = drop([photos()], "/dir");
    await waitForQuestion();
    const before = server.requests.length;
    answer(TRANSLATIONS.sync_label);
    await run;

    const routes = server.requests.slice(before).map(({ route }) => route);
    expect(routes.slice(0, 5)).toEqual([
      "/upload/available-files",
      "/upload/file",
      "/upload/file",
      "/delete",
      "/list",
    ]);
    expect(server.to("/delete").map(({ data }) => data)).toEqual([{ paths: missingPaths }]);

    await drop([fileEntry("/other")]);
    expect(server.to("/delete")).toHaveLength(1);
  });

  it("sync: deletes nothing until a failed upload works", async () => {
    let isBroken = true;
    const server = await start({
      "/upload/file": ({ data }) =>
        isBroken && data.get("file").name === "photos/new/b.jpg"
          ? { status: 400, body: { error: "Hash mismatch" } }
          : {},
    });
    const run = drop([photos()], "/dir");
    await waitForQuestion();
    answer(TRANSLATIONS.sync_label);
    await run;
    expect(statuses()).toEqual(["done", "error"]);
    expect(server.to("/delete")).toEqual([]);

    isBroken = false;
    document.getElementById("main-retry-button").click();
    await waitForStatuses(["done", "done"]);
    await vi.waitFor(() => expect(server.to("/delete")).toHaveLength(1));
  });

  it("sync: deletes nothing if there is no space, or a file is removed from the list", async () => {
    const server = await start({
      "/upload/available-files": () => ({ body: { storageError: true, responseJSON: [] } }),
    });
    const run = drop([photos()], "/dir");
    await waitForQuestion();
    answer(TRANSLATIONS.sync_label);
    await run;
    expect(statuses()).toEqual(["blocked"]);
    document.querySelector(".upload-row .cancel-files-colored").click();
    await drop([fileEntry("/other")]); // Not enough space for this one too
    await settle();
    expect(server.to("/delete")).toEqual([]);
  });

  it("sync: with an empty folder deletes everything", async () => {
    const server = await start();
    const run = drop([folderEntry("/photos", [])], "/dir");
    await waitForQuestion();
    answer(TRANSLATIONS.sync_label);
    await run;
    expect(server.to("/upload/file")).toEqual([]);
    expect(server.to("/delete")).toHaveLength(1);
  });

  it("sync: shows what could not be deleted", async () => {
    await start({
      "/delete": () => ({ body: { failed: [{ path: "/dir/photos/old", error: "Not found" }] } }),
    });
    const run = drop([photos()], "/dir");
    await waitForQuestion();
    answer(TRANSLATIONS.sync_label);
    await run;
    await vi.waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(alert.mock.calls[0][0]).toContain("/dir/photos/old: Not found");
  });

  it("doesn't ask if there is nothing to delete, and uploads like any other file", async () => {
    const server = await start({
      "/upload/compare-folders": () => ({ body: { existing: ["photos"], missing: [] } }),
    });
    await drop([photos()], "/dir");
    expect(questions()).toEqual([]);
    expect(statuses()).toEqual(["exists", "done"]);
    expect(server.to("/delete")).toEqual([]);
  });
});

describe("dropping something else", () => {
  it("doesn't ask for new folders, or without folders", async () => {
    const server = await start({
      "/upload/compare-folders": () => ({ body: { existing: [], missing: [] } }),
    });
    await drop([folderEntry("/new", [fileEntry("/new/b")])]);
    expect(statuses()).toEqual(["done"]);
    await drop([fileEntry("/c")]);
    expect(statuses()).toEqual(["done"]);
    expect(server.to("/upload/compare-folders")).toHaveLength(1);
    expect(isOpen("upload-file")).toBe(true);
  });

  it("uploads nothing if the folders can't be compared", async () => {
    const server = await start({
      "/upload/compare-folders": () => ({ status: 500, body: { error: "Server error" } }),
    });
    await drop([photos()]);
    expect(statuses()).toEqual(["blocked"]);
    expect(server.to("/upload/available-files")).toEqual([]);
  });
});
