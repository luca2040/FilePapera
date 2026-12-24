import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getGlobal } from "./helpers/load.js";
import {
  clickAction,
  file,
  folder,
  isOpen,
  loadPage,
  names,
  openPage,
  press,
  row,
  settle,
  toasts,
} from "./helpers/page.js";
import { list, makeFile, mockServer, pausedAnswer, resetUploads } from "./helpers/uploads.js";

const byId = (id) => document.getElementById(id);
const menu = () => byId("actions-menu");
const labels = () => Array.from(menu().querySelectorAll("button"), (button) => button.textContent);
const content = () => ({ "/": [folder("/dir"), file("/a.txt", { size: 2 }), file("/b.jpg")] });
const rightClick = (name) =>
  row(name)
    .querySelector(".file-info")
    .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));

beforeAll(loadPage);
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  vi.useRealTimers();
  getGlobal("closeActionsMenu")();
  await settle();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("menu of the actions", () => {
  it("opens with the right button, and selects the element", async () => {
    await openPage(content());
    rightClick("a.txt");
    expect(labels()).toEqual(["Download", "Rename", "Move", "Create a public link", "Delete"]);
    expect(getGlobal("getSelectedElements")().map(({ name }) => name)).toEqual(["a.txt"]);
  });

  it("has only the actions for many elements when it's opened on a selection", async () => {
    await openPage(content());
    getGlobal("setSelectedRows")([row("a.txt"), row("b.jpg")]);
    rightClick("b.jpg");
    expect(labels()).toEqual(["Move", "Delete"]);
    menu().querySelectorAll("button")[1].click();
    expect(isOpen("delete-file")).toBe(true);
    expect(byId("delete-file-name").children).toHaveLength(2);
  });

  it("is used with the arrows, and Escape keeps the selection", async () => {
    await openPage(content());
    rightClick("a.txt");
    press("ArrowUp", menu());
    expect(document.activeElement.textContent).toBe("Delete");
    press("ArrowDown");
    expect(document.activeElement.textContent).toBe("Download");
    press("Escape");
    expect(menu()).toBeNull();
    expect(getGlobal("getSelectedElements")()).toHaveLength(1);
    expect(document.activeElement).toBe(row("a.txt"));
  });

  it("closes with its button, a click somewhere else or a scroll", async () => {
    await openPage(content());
    const button = row("dir").querySelector(".file-menu-button");
    button.click();
    expect(menu()).not.toBeNull();
    button.click();
    expect(menu()).toBeNull();
    button.click();
    byId("main-total-div").click();
    expect(menu()).toBeNull();
    button.click();
    byId("main-total-div").dispatchEvent(new Event("scroll"));
    expect(menu()).toBeNull();
  });
});

describe("list of the files", () => {
  it("is sorted by its columns, a second click reverses the order", async () => {
    await openPage({ "/": [file("/a", { size: 3 }), file("/b", { size: 1 }), file("/c", { size: 2 })] });
    const column = (sort) => document.querySelector(`.sort-button[data-sort="${sort}"]`);
    expect(column(0).ariaPressed).toBe("true");
    column(2).click();
    expect(names()).toEqual(["b", "c", "a"]);
    expect([column(0).ariaPressed, column(2).ariaPressed]).toEqual(["false", "true"]);
    column(2).click();
    expect(names()).toEqual(["a", "c", "b"]);
    expect(column(2).classList.contains("reversed")).toBe(true);
    column(0).click(); // Another column starts from its normal order
    expect(names()).toEqual(["a", "b", "c"]);
  });

  it.each([
    ["photo.JPG", "fa-file-image"],
    ["backup.tar.gz", "fa-file-zipper"],
    ["main.py", "fa-file-code"],
    ["unknown.zzz", "fa-file"],
  ])("%s has its icon", (name, icon) => {
    expect(getGlobal("createFileIcon")(name).classList.contains(icon)).toBe(true);
    expect(getGlobal("createFileIcon")(name, false).classList.contains("fa-folder")).toBe(true);
  });

  it("says what to do in an empty folder", async () => {
    await openPage({ "/": [] });
    expect(document.querySelector(".empty-folder").textContent).toContain(TRANSLATIONS.empty_folder);
  });

  it("marks what was not there before, only in the same folder", async () => {
    const folders = { ...content(), "/dir": [file("/dir/x")] };
    await openPage(folders, { url: "/index?path=/dir" });
    await getGlobal("openFolder")("/");
    expect(document.querySelector(".file-container.new")).toBeNull();
    folders["/"] = [...folders["/"], file("/new")];
    await reloadFilesRequest();
    expect(Array.from(document.querySelectorAll(".new .file-name"), (e) => e.textContent)).toEqual(["new"]);
    await getGlobal("openFolder")("/dir");
    expect(document.querySelector(".file-container.new")).toBeNull();
  });

  it("opens a folder that is not in its parent anymore", async () => {
    await openPage({ "/": [], "/gone": [file("/gone/a")] }, { url: "/index?path=/gone" });
    expect(names()).toEqual(["a"]);
    expect(toasts()).toEqual([]);
  });
});

it("a message disappears with a click, or after some time", async () => {
  await openPage(content());
  vi.useFakeTimers();
  getGlobal("showToast")("<b>first</b>");
  getGlobal("showToast")("second");
  expect(toasts()).toEqual(["<b>first</b>", "second"]);
  document.querySelector(".toast").click();
  expect(toasts()).toEqual(["second"]);
  vi.advanceTimersByTime(10000);
  expect(toasts()).toEqual([]);
});

it("reopening the window removes the uploaded files, if everything is finished", async () => {
  await openPage({ "/": [] });
  getGlobal("filesToProcessList").length = 0;
  const paused = pausedAnswer();
  mockServer({ "/upload/file": paused.handler, "/list": () => ({ body: { files: [] } }) });
  globalThis.computeFileHash = vi.fn().mockResolvedValue("a".repeat(64));

  const run = getGlobal("onFileSelect")("/", [makeFile("a")]);
  await vi.waitFor(() => expect(list()[0]?.status).toBe("uploading"));
  getGlobal("openUploadWindow")("/");
  expect(list()).toHaveLength(1);
  getGlobal("closeModal")();
  await settle();
  paused.release();
  await run;
  getGlobal("openUploadWindow")("/");
  expect(list()).toHaveLength(0);
  getGlobal("closeModal")();
});

it.each([
  ["archive.tar.gz", file, "archive.tar"],
  [".env", file, ".env"],
  ["photos.2024", folder, "photos.2024"],
])("renaming %s selects what usually changes", async (name, create, selected) => {
  await openPage({ "/": [create(`/${name}`)] });
  clickAction(name, 1);
  const input = byId("file-rename-input");
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(selected);
  getGlobal("closeModal")();
});

it("the delete button names the action and is the dangerous one", async () => {
  await openPage(content());
  clickAction("a.txt", 4);
  const save = byId("delete-file-save");
  expect(save.textContent).toBe(TRANSLATIONS.delete_label);
  expect(save.classList.contains("dangerous")).toBe(true);
});

// Last, because resetUploads() replaces some functions of the page
describe("total of the uploads", () => {
  const MB = 1024 * 1024;
  const addItems = (...sizes) => {
    const items = sizes.map((size, i) =>
      getGlobal("createUploadItem")(makeFile(`${i}`, { size }), "/")
    );
    getGlobal("addToUploadList")(items);
    return items;
  };
  const totals = () => getGlobal("getUploadTotals")();
  const setStatus = (item, status) => getGlobal("setUploadStatus")(item, status);
  const progress = (item, value) => getGlobal("renderUploadProgress")(item, value);

  beforeEach(() => {
    resetUploads();
    getGlobal("renderUploadSummary")(); // Forgets the speed of the previous test
  });

  it("counts only what was sent, not what was checked", () => {
    const [a, b] = addItems(3 * MB, MB);
    setStatus(a, "hashing");
    progress(a, 0.5);
    expect(totals()).toMatchObject({ isRunning: true, current: 1, total: 2, sentBytes: 0 });
    setStatus(a, "uploading");
    progress(a, 0.5);
    expect(totals().sentBytes).toBe(1.5 * MB);
    setStatus(a, "done");
    expect(totals()).toMatchObject({ current: 2, sentBytes: 3 * MB, totalBytes: 4 * MB });
    setStatus(b, "done");
    expect(totals()).toMatchObject({ isRunning: false, current: 2, total: 2, fraction: 1 });
  });

  it("leaves out the files that need the user, but says how many they are", () => {
    const [a, b, c] = addItems(MB, MB, MB);
    setStatus(a, "exists");
    setStatus(b, "error");
    setStatus(c, "cancelled");
    expect(totals()).toMatchObject({ isRunning: false, total: 0, toCheck: 2 });
    getGlobal("renderUploadSummary")();
    expect(byId("upload-summary").hidden).toBe(false);
    expect(byId("upload-summary-title").textContent).toBe("To check: 2");
  });

  it("cancel all empties the queue, also of what waits for the user", () => {
    const items = addItems(MB, MB, MB, MB, MB);
    const cancel = byId("main-cancel-button");
    ["done", "exists", "error", "uploading", "cancelled"].forEach((status, i) =>
      setStatus(items[i], status)
    );
    const abort = vi.fn();
    items[3].abortController = { abort };

    getGlobal("updateUploadButtons")();
    expect([cancel.style.display, cancel.textContent]).toEqual(["flex", "Cancel all"]);
    cancel.click();
    expect(abort).toHaveBeenCalledTimes(1);
    expect(list()).toEqual([items[0]]);
    expect(cancel.style.display).toBe("none");
  });

  it.each(["exists", "error", "blocked", "cancelled", "queued"])(
    "cancel all is there also if the only file is %s",
    (status) => {
      const [item] = addItems(MB);
      setStatus(item, status);
      getGlobal("updateUploadButtons")();
      getGlobal("renderUploadSummary")();
      expect(byId("upload-summary").hidden).toBe(false);
      byId("main-cancel-button").click();
      getGlobal("renderUploadSummary")();
      expect([list().length, byId("upload-summary").hidden]).toEqual([0, true]);
      expect(byId("upload-pill").hidden).toBe(true);
    }
  );

  it("works with empty files", () => {
    const [a] = addItems(0, 0);
    setStatus(a, "done");
    expect(totals().fraction).toBe(0.5);
  });

  it("shows the speed and the time left", () => {
    let time = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => time);
    const [a] = addItems(100 * MB);
    setStatus(a, "uploading");
    getGlobal("renderUploadSummary")();
    for (let i = 1; i <= 4; i++) {
      time += 500;
      progress(a, i * 0.05);
      getGlobal("renderUploadSummary")();
    }
    const details = Array.from(byId("upload-summary-details").children, (e) => e.textContent);
    expect(details[0]).toBe("20.00\u00a0MB of 100.00\u00a0MB");
    expect(details[1]).toBe("10.00\u00a0MB/s");
    expect(details[2]).toContain("10 sec"); // 80 MB at 10 MB/s, rounded up to 5 seconds
  });

  it.each([
    [0, "5 sec"],
    [31, "35 sec"],
    [90, "2 min"],
    [5400, "1.5 hr"],
  ])("%i seconds are %s", (seconds, text) => {
    expect(getGlobal("formatDuration")(seconds)).toBe(text);
  });

  it("the pill is on the page only while the window is closed", async () => {
    const pill = byId("upload-pill");
    const [a, b] = addItems(MB, MB);
    const render = () => getGlobal("renderUploadSummary")();
    render();
    expect([pill.hidden, pill.dataset.state]).toEqual([false, "running"]);
    getGlobal("openUploadWindow")("/");
    expect(pill.hidden).toBe(true);
    getGlobal("closeModal")();
    await settle();
    expect(pill.hidden).toBe(false);

    setStatus(a, "done");
    setStatus(b, "exists");
    render();
    expect([pill.dataset.state, pill.textContent.trim()]).toEqual(["warning", "To check: 1"]);

    vi.useFakeTimers();
    setStatus(b, "uploading");
    render();
    setStatus(b, "done");
    render();
    expect(pill.dataset.state).toBe("done");
    vi.advanceTimersByTime(6000);
    expect(pill.hidden).toBe(true);
  });

  it("the uploaded files go down only after a moment", async () => {
    await new Promise((resolve) => setTimeout(resolve, 800)); // Of the previous tests
    vi.useFakeTimers();
    const [a, b] = addItems(1, 1);
    const isSettled = ({ row }) => row.container.classList.contains("settled");
    setStatus(a, "done");
    setStatus(b, "done");
    expect(isSettled(a)).toBe(false);
    setStatus(b, "queued"); // Uploaded again in the meantime
    vi.advanceTimersByTime(1000);
    expect([a, b].map(isSettled)).toEqual([true, false]);
  });
});
