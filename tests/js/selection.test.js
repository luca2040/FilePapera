import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getGlobal } from "./helpers/load.js";
import {
  click,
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
} from "./helpers/page.js";

const byId = (id) => document.getElementById(id);
const selected = () => getGlobal("getSelectedElements")().map(({ name }) => name);
const focused = () => document.activeElement.querySelector(".file-name")?.textContent;
const toggle = (name) => click(name, { ctrlKey: true });
const content = () => ({
  "/": [folder("/a"), folder("/b"), file("/c.txt"), file("/d.txt"), file("/e.zip")],
  "/a": [folder("/a/x")],
  "/a/x": [],
  "/b": [],
});
const moves = (server) => server.to("/reformat").map(({ params }) => params);

function pointer(type, name, pointerType, fields = {}) {
  const event = Object.assign(new Event(type, { bubbles: true }), {
    pointerType,
    clientX: 0,
    clientY: 0,
    ...fields,
  });
  row(name).querySelector(".file-info").dispatchEvent(event);
}

beforeAll(loadPage);
beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(async () => {
  document.body.dispatchEvent(
    Object.assign(new Event("pointerdown", { bubbles: true }), { pointerType: "mouse" })
  );
  vi.useRealTimers();
  await settle();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("selection bar", () => {
  it("is there only with something selected, and works on all of it", async () => {
    await openPage(content());
    const bar = byId("selection-bar");
    expect(bar.hidden).toBe(true);
    toggle("c.txt");
    toggle("a");
    expect(selected()).toEqual(["a", "c.txt"]);
    expect([bar.hidden, byId("selection-count").textContent]).toEqual([false, "Selected: 2"]);

    toggle("a");
    expect(selected()).toEqual(["c.txt"]);
    byId("selection-all").click();
    expect(selected()).toHaveLength(5);
    byId("selection-delete").click();
    expect(byId("delete-file-name").children).toHaveLength(5);
    byId("delete-file-cancel").click();
    expect(selected()).toHaveLength(5);
    byId("selection-clear").click();
    expect([selected(), bar.hidden]).toEqual([[], true]);
  });

  it.each([
    [["b", "d.txt"], "a", ["a", "b", "d.txt"]],
    [["a", "c.txt"], "e.zip", ["a", "c.txt", "d.txt", "e.zip"]],
    [["a", "e.zip"], "b", ["a", "b", "e.zip"]],
    [["a", "e.zip"], "d.txt", ["a", "d.txt", "e.zip"]],
    [["a", "c.txt"], "c.txt", ["a", "c.txt"]],
    [[], "b", ["b"]],
  ])("with %j, shift + click on %s reaches the nearest one", async (before, name, after) => {
    await openPage(content());
    before.forEach(toggle);
    click(name, { shiftKey: true });
    expect(selected()).toEqual(after);
  });

  it("ctrl is stronger than shift", async () => {
    await openPage(content());
    toggle("a");
    click("d.txt", { ctrlKey: true, shiftKey: true });
    expect(selected()).toEqual(["a", "d.txt"]);
  });

  it("the selection remains after a refresh, without what is gone", async () => {
    const folders = content();
    await openPage(folders);
    toggle("c.txt");
    toggle("d.txt");
    folders["/"] = folders["/"].filter(({ name }) => name !== "c.txt");
    await getGlobal("reloadFilesRequest")();
    expect(selected()).toEqual(["d.txt"]);
  });
});

it("closing the sidebar with a click outside keeps the selection", async () => {
  await openPage(content());
  click("c.txt");
  getGlobal("toggleSidebar")();
  document.querySelector(".sidebar-backdrop").click();
  expect(document.querySelector(".sidebar").classList.contains("active")).toBe(false);
  expect(selected()).toEqual(["c.txt"]);
});

describe("touch", () => {
  const tap = (name) => {
    pointer("pointerdown", name, "touch");
    pointer("pointerup", name, "touch");
    click(name);
  };
  const longPress = (name) => {
    pointer("pointerdown", name, "touch");
    vi.advanceTimersByTime(1000);
    pointer("pointerup", name, "touch");
    click(name);
  };

  it("a tap opens, and after a long press it selects", async () => {
    await openPage(content());
    vi.useFakeTimers();
    longPress("c.txt");
    expect(selected()).toEqual(["c.txt"]);
    expect(row("c.txt").draggable).toBe(false);
    tap("a");
    expect(selected()).toEqual(["a", "c.txt"]);
    tap("a");
    tap("c.txt");
    expect(selected()).toEqual([]);

    vi.useRealTimers();
    tap("a");
    await vi.waitFor(() => expect(names()).toEqual(["x"]));
  });

  it("scrolling is not a long press", async () => {
    await openPage(content());
    vi.useFakeTimers();
    pointer("pointerdown", "c.txt", "touch");
    pointer("pointermove", "c.txt", "touch", { clientY: 5 });
    pointer("pointermove", "c.txt", "touch", { clientY: 30 });
    vi.advanceTimersByTime(1000);
    pointer("pointerdown", "d.txt", "touch");
    pointer("pointercancel", "d.txt", "touch");
    vi.advanceTimersByTime(1000);
    expect(selected()).toEqual([]);
  });

  it("a mouse on the same device selects with a click", async () => {
    await openPage(content());
    tap("e.zip");
    pointer("pointerdown", "c.txt", "mouse");
    click("c.txt");
    expect(selected()).toEqual(["c.txt"]);
    expect(row("c.txt").draggable).toBe(true);
  });
});

describe("move window", () => {
  const folders = () => Array.from(byId("move-folders").querySelectorAll("button"));
  const openedFolders = (expected) =>
    vi.waitFor(() => expect(folders().map((button) => button.textContent)).toEqual(expected));

  it("moves the selection to the chosen folder", async () => {
    const server = await openPage(content());
    toggle("b");
    toggle("c.txt");
    byId("selection-move").click();
    expect(byId("move-title").textContent).toBe("Move 2 elements");
    await openedFolders(["a"]); // Not the one that is being moved
    expect(byId("move-save").disabled).toBe(true); // They are already here

    folders()[0].click();
    await openedFolders(["x"]);
    expect(byId("move-save").disabled).toBe(false);
    byId("move-save").click();
    expect(isOpen("move")).toBe(false);
    await vi.waitFor(() => expect(moves(server)).toHaveLength(2));
    expect(moves(server)).toEqual([
      { old_path: "/b", new_path: "/a/b" },
      { old_path: "/c.txt", new_path: "/a/c.txt" },
    ]);
  });

  it("goes back to the root, and moves a single file", async () => {
    const server = await openPage(content(), { url: "/index?path=/a" });
    clickAction("x", 2);
    expect(byId("move-title").textContent).toContain("x");
    await vi.waitFor(() => expect(byId("move-folders").textContent).toBe("No folders here"));
    byId("move-pathbar").querySelector(".path-folder").click();
    await openedFolders(["a", "b"]);
    expect(location.search).toBe("?path=/a"); // The page behind doesn't change
    byId("move-save").click();
    await vi.waitFor(() =>
      expect(moves(server)).toEqual([{ old_path: "/a/x", new_path: "//x" }])
    );
  });

  it("works with the keyboard", async () => {
    const server = await openPage(content());
    click("c.txt");
    press("m");
    await openedFolders(["a", "b"]);
    expect(document.activeElement.textContent).toBe("a");
    press("ArrowDown");
    expect(document.activeElement.textContent).toBe("b");
    document.activeElement.click();
    await vi.waitFor(() => expect(byId("move-pathbar").textContent).toContain("b"));
    await settle();
    press("Backspace");
    await openedFolders(["a", "b"]);
    press("Escape");
    expect(isOpen("move")).toBe(false);
    expect(moves(server)).toEqual([]);
  });
});

describe("keyboard", () => {
  it("moves and selects with the arrows", async () => {
    await openPage(content());
    press("ArrowDown");
    expect([selected(), focused()]).toEqual([["a"], "a"]);
    press("ArrowDown");
    expect(selected()).toEqual(["b"]);
    press("ArrowDown", undefined, { shiftKey: true });
    press("ArrowDown", undefined, { shiftKey: true });
    press("ArrowUp", undefined, { shiftKey: true });
    expect(selected()).toEqual(["b", "c.txt"]);
    press("ArrowDown", undefined, { ctrlKey: true });
    press("ArrowDown", undefined, { metaKey: true });
    expect([selected(), focused()]).toEqual([["b", "c.txt"], "e.zip"]);
    press(" ");
    expect(selected()).toEqual(["b", "c.txt", "e.zip"]);
    press("Home");
    press("ArrowUp");
    expect(selected()).toEqual(["a"]);
    press("End");
    expect(selected()).toEqual(["e.zip"]);
    press("a", undefined, { ctrlKey: true });
    expect(selected()).toHaveLength(5);
    press("Escape");
    expect([selected(), focused()]).toEqual([[], "e.zip"]);
  });

  it("shift + arrows keeps what was already selected", async () => {
    await openPage(content());
    click("a");
    toggle("c.txt");
    press("ArrowDown", undefined, { shiftKey: true });
    press("ArrowDown", undefined, { shiftKey: true });
    press("ArrowUp", undefined, { shiftKey: true });
    expect(selected()).toEqual(["a", "c.txt", "d.txt"]);
  });

  it("opens a folder, and goes back to it", async () => {
    await openPage(content());
    press("End");
    press("Home");
    press("Enter");
    await vi.waitFor(() => expect(names()).toEqual(["x"]));
    press("Backspace");
    await vi.waitFor(() => expect(names()).toHaveLength(5));
    expect(focused()).toBe("a");
    press("Backspace");
    await settle();
    expect(names()).toHaveLength(5);
  });

  it("works on the row with the cursor, if nothing is selected", async () => {
    await openPage(content());
    const download = vi.spyOn(globalThis, "downloadFile").mockImplementation(() => {});
    press("d");
    press("F2");
    press("m");
    expect(getGlobal("isModalOpen")()).toBe(false);

    press("ArrowDown");
    press("Escape");
    press("d");
    expect(download).toHaveBeenCalledExactlyOnceWith("/a");
    press("F2");
    expect(byId("file-rename-input").value).toBe("a");
    press("Delete");
    press("u", document.body);
    expect([isOpen("delete-file"), isOpen("upload-file")]).toEqual([false, false]);
    press("Escape");
    expect(focused()).toBe("a");
    press("Backspace", undefined, { metaKey: true });
    expect(document.activeElement.id).toBe("delete-file-save");
  });

  it("after deleting, the cursor is on the next row", async () => {
    const folders = content();
    await openPage(folders, {
      handlers: {
        "/delete": ({ params }) => {
          folders["/"] = folders["/"].filter(({ path }) => path !== params.target);
        },
      },
    });
    click("c.txt");
    press("Delete");
    document.activeElement.click();
    await vi.waitFor(() => expect(names()).toHaveLength(4));
    expect([focused(), selected()]).toEqual(["d.txt", []]);
  });

  it.each([
    ["u", "upload-file"],
    ["n", "folder-create"],
    ["t", "file-create"],
    ["?", "shortcuts"],
  ])("%s opens the window %s", async (key, id) => {
    await openPage(content());
    press(key, undefined, { ctrlKey: true });
    expect(isOpen(id)).toBe(false);
    press(key, undefined, { shiftKey: key === "?" });
    expect(isOpen(id)).toBe(true);
    press("Escape");
    expect(isOpen(id)).toBe(false);
  });

  it("changes the order, keeping the selection", async () => {
    await openPage(content());
    click("c.txt");
    press("S", undefined, { shiftKey: true });
    expect(names()).toEqual(["b", "a", "e.zip", "d.txt", "c.txt"]);
    press("s");
    expect(location.search).toContain("sortBy=1");
    expect(selected()).toEqual(["c.txt"]);
  });

  it("leaves enter and space to the buttons", async () => {
    await openPage(content());
    press("ArrowDown");
    press("Enter", byId("create-folder-button"));
    press(" ", byId("create-folder-button"));
    await settle();
    expect([names().length, selected()]).toEqual([5, ["a"]]);
  });

  it("every shortcut is explained, and none is used twice", async () => {
    await openPage(content());
    press("?");
    expect(byId("shortcuts-list").textContent).not.toContain("undefined");
    for (const { title, shortcuts } of getGlobal("SHORTCUT_GROUPS")) {
      const keys = shortcuts.flatMap((shortcut) => shortcut.keys);
      expect(new Set(keys).size, title).toBe(keys.length);
    }
  });
});
