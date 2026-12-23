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
import { pausedAnswer } from "./helpers/uploads.js";

const byId = (id) => document.getElementById(id);
const selected = () => getGlobal("getSelectedElements")().map(({ name }) => name);
const treeNodes = () => document.querySelectorAll("#main-node-group .node").length;
const isNotFoundShown = () => !!document.querySelector(".path-separator.error");

beforeAll(loadPage);
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("alert", vi.fn());
});
afterEach(async () => {
  await settle(); // Going back in the history is not immediate
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("helpers", () => {
  it.each([
    [0, "0 B"],
    [512, "512.00\u00a0B"],
    [1024, "1.00\u00a0KB"],
    [1024 ** 2, "1.00\u00a0MB"],
    [1024 ** 3, "1.00\u00a0GB"],
    [1024 ** 4, "1024.00\u00a0GB"],
  ])("formats a size of %i bytes", (bytes, text) => {
    expect(getGlobal("formatFileSize")(bytes)).toBe(text);
  });

  it.each([
    ["/", []],
    ["a/b", ["/a", "/a/b"]],
    ["/a/b/c", ["/a", "/a/b", "/a/b/c"]],
  ])("finds the folders that lead to %s", (path, subPaths) => {
    expect(getGlobal("getSubPaths")(path)).toEqual(subPaths);
  });
});

describe("file names", () => {
  const evil = '<img src=x onerror="alert(1)">.txt';

  it("are never used as html", async () => {
    await openPage({ "/": [file(`/${evil}`), folder("/<b>dir")] });
    const images = document.images.length;
    expect(names()).toEqual(["<b>dir", evil]);
    expect(document.querySelector("#main-node-group .node b")).toBeNull();

    clickAction(evil, 2);
    expect(byId("delete-file-name").textContent).toBe(evil);
    getGlobal("closeModal")();
    await settle();
    clickAction(evil, 1);
    expect(byId("file-rename-input").value).toBe(evil);
    expect(document.images.length).toBe(images);
  });
});

describe("order", () => {
  const content = [
    folder("/b", { sort_date: 1 }),
    folder("/A", { sort_date: 2 }),
    file("/c.txt", { size: 3, sort_date: 9 }),
    file("/B.txt", { size: 1, sort_date: 8 }),
    file("/a.txt", { size: 2, sort_date: 10 }),
  ];

  it.each([
    ["sortBy=0&viewOrder=false", ["A", "b", "a.txt", "B.txt", "c.txt"]],
    ["sortBy=0&viewOrder=true", ["b", "A", "c.txt", "B.txt", "a.txt"]],
    ["sortBy=1&viewOrder=false", ["b", "A", "B.txt", "c.txt", "a.txt"]],
    ["sortBy=2&viewOrder=false", ["B.txt", "a.txt", "c.txt", "A", "b"]],
    ["sortBy=2&viewOrder=true", ["c.txt", "a.txt", "B.txt", "A", "b"]],
    ["sortBy=7&viewOrder=x", ["A", "b", "a.txt", "B.txt", "c.txt"]],
  ])("with %s", async (query, expected) => {
    await openPage({ "/": content }, { url: `/index?${query}` });
    expect(names()).toEqual(expected);
  });

  it("changes without asking the server and without filling the history", async () => {
    const server = await openPage({ "/": content });
    click("c.txt");
    const [requests, entries] = [server.requests.length, history.length];

    const [sortButton, orderButton] = document.querySelectorAll(".sort-button");
    orderButton.click();
    expect(names()).toEqual(["b", "A", "c.txt", "B.txt", "a.txt"]);
    sortButton.click();
    expect(names()).toEqual(["A", "b", "a.txt", "c.txt", "B.txt"]);

    expect(location.search).toBe("?sortBy=1&viewOrder=true");
    expect(selected()).toEqual([]); // The click was outside of the files
    expect([server.requests.length, history.length]).toEqual([requests, entries]);
  });
});

describe("navigation", () => {
  const folders = {
    "/": [folder("/a"), folder("/z")],
    "/a": [folder("/a/b")],
    "/a/b": [file("/a/b/c.txt")],
  };

  it("opens a folder, and goes back", async () => {
    await openPage(folders);
    row("a").querySelector(".file-info").ondblclick();
    await vi.waitFor(() => expect(names()).toEqual(["b"]));
    expect(location.search).toBe("?path=%2Fa");
    expect(treeNodes()).toBe(2); // The content of the open folder is not in the tree

    history.back();
    await vi.waitFor(() => expect(names()).toEqual(["a", "z"]));
  });

  it("doesn't fill the history when refreshing", async () => {
    await openPage(folders, { url: "/index?path=/a" });
    const entries = history.length;
    await getGlobal("reloadFilesRequest")();
    await getGlobal("openFolder")("/a");
    expect(history.length).toBe(entries);
  });

  it("leaves the not found page", async () => {
    await openPage(folders, { url: "/index?notfound=true" });
    expect(isNotFoundShown()).toBe(true);
    byId("root-node").click();
    await vi.waitFor(() => expect(names()).toEqual(["a", "z"]));

    history.back();
    await vi.waitFor(() => expect(isNotFoundShown()).toBe(true));
    history.forward();
    await vi.waitFor(() => expect(names()).toEqual(["a", "z"]));
  });

  it("shows when a folder doesn't exist", async () => {
    await openPage(folders, { url: "/index?path=/gone" });
    expect(isNotFoundShown()).toBe(true);
    expect(treeNodes()).toBe(0);
  });

  it("ignores the answers of an older refresh", async () => {
    const slow = pausedAnswer({ body: { files: folders["/a"] } });
    await openPage(folders, {
      handlers: {
        "/list": ({ params }) =>
          params.path === "/a" ? slow.handler() : { body: { files: folders[params.path] } },
      },
    });

    const opening = getGlobal("openFolder")("/a");
    history.back(); // Before the folder is loaded
    await settle();
    slow.release();
    await opening;
    await settle();

    expect(location.search).toBe("");
    expect(names()).toEqual(["a", "z"]);
  });

  it("doesn't duplicate the tree with two refreshes at once", async () => {
    await openPage(folders, { url: "/index?path=/a/b" });
    expect(treeNodes()).toBe(3);
    const reload = getGlobal("reloadFilesRequest");
    await Promise.all([reload(), reload()]);
    expect(treeNodes()).toBe(3);
  });

  it("shows the errors of the server", async () => {
    const answer = { status: 200, body: { files: [] } };
    await openPage({}, { handlers: { "/list": () => answer } });
    Object.assign(answer, { status: 500, body: { error: "Server error" } });
    await getGlobal("reloadFilesRequest")();
    await settle();
    expect(alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Server error"));
  });
});

describe("selection", () => {
  const content = ["a", "b", "c", "d"].map((name) => file(`/${name}`));

  it("works with ctrl, cmd and shift", async () => {
    await openPage({ "/": content });
    click("a");
    click("b");
    expect(selected()).toEqual(["b"]);
    click("d", { ctrlKey: true });
    expect(selected()).toEqual(["b", "d"]);
    click("d", { metaKey: true });
    expect(selected()).toEqual(["b"]);
    click("d", { shiftKey: true });
    expect(selected()).toEqual(["b", "c", "d"]);
    byId("main-total-div").click();
    expect(selected()).toEqual([]);
  });

  it("doesn't exist on touch screens, where a tap opens the file", async () => {
    vi.spyOn(globalThis, "isTouchDevice").mockReturnValue(true);
    await openPage({ "/": [folder("/dir")], "/dir": content });
    click("dir");
    await vi.waitFor(() => expect(names()).toEqual(["a", "b", "c", "d"]));
  });
});

describe("windows", () => {
  const content = () => ({ "/": [file("/photo (1).txt"), folder("/dir")] });

  it("close when going back, without a refresh", async () => {
    const server = await openPage(content());
    const requests = server.requests.length;
    clickAction("dir", 1);
    expect(isOpen("file-rename")).toBe(true);
    history.back();
    await vi.waitFor(() => expect(isOpen("file-rename")).toBe(false));
    expect(server.requests.length).toBe(requests);
  });

  it("don't leave the folder when closed twice", async () => {
    await openPage(content(), { url: "/index?path=/" });
    history.pushState(null, "", "/index?path=/&here");
    clickAction("dir", 1);
    const close = document.querySelector("#file-rename-modal [data-close-modal]");
    close.click();
    close.click();
    await settle();
    expect(location.search).toBe("?path=/&here");
    expect(history.state).toBeNull();
  });

  it("rename a file, changing only the characters that can't be used", async () => {
    const folders = { "/dir": [file("/dir/photo (1).txt")], "/": [folder("/dir")] };
    const server = await openPage(folders, { url: "/index?path=/dir" });
    clickAction("photo (1).txt", 1);
    const input = byId("file-rename-input");
    input.value = "50% (à)/b\\+.txt";
    input.oninput();
    expect(input.value).toBe("50% (à)_b_+.txt");
    press("Enter", input);
    await vi.waitFor(() => expect(isOpen("file-rename")).toBe(false));

    const [request] = server.to("/reformat");
    expect(request.options.method).toBe("POST");
    expect(request.params).toEqual({
      old_path: "/dir/photo (1).txt",
      new_path: "/dir/50% (à)_b_+.txt",
    });
  });

  it.each([
    ["/reformat", "file-rename", 3, "element_already_named"],
    ["/reformat", "file-rename", undefined, "server_error"],
    ["/new/folder", "folder-create", 2, "folder_already_exists"],
    ["/new/folder", "folder-create", 1, "invalid_name"],
  ])("show the errors of %s", async (route, prefix, type, message) => {
    const answer = () => ({ status: 400, body: { error: "Error", type } });
    await openPage(content(), { handlers: { [route]: answer } });
    if (prefix === "file-rename") clickAction("dir", 1);
    else byId("create-folder-button").click();

    byId(`${prefix}-save`).click();
    await vi.waitFor(() =>
      expect(byId(`${prefix}-error`).textContent).toBe(TRANSLATIONS[message])
    );
    expect(isOpen(prefix)).toBe(true);
  });

  it("create a folder in the open one", async () => {
    const server = await openPage({ "/": [], "/a": [] }, { url: "/index?path=/a" });
    byId("create-folder-button").click();
    byId("folder-create-input").value = "new";
    byId("folder-create-save").click();
    await vi.waitFor(() => expect(isOpen("folder-create")).toBe(false));
    expect(server.to("/new/folder")[0].params).toEqual({ path: "/a", name: "new" });
  });

  it("close the menu of a file after choosing an action", async () => {
    await openPage(content());
    row("dir").querySelector(".file-actions-dropdown-open button").click();
    const menu = row("dir").querySelector(".file-actions-dropdown-element");
    expect(menu.classList.contains("show")).toBe(true);
    menu.querySelectorAll("button")[1].click();
    expect(isOpen("file-rename")).toBe(true);
    expect(menu.classList.contains("show")).toBe(false);
  });
});

describe("deleting", () => {
  const content = () => ["a", "b", "c"].map((name) => file(`/${name}`));

  it("refreshes only after everything was deleted", async () => {
    const folders = { "/": content() };
    const server = await openPage(folders, {
      handlers: {
        "/delete": async ({ params }) => {
          await settle();
          folders["/"] = folders["/"].filter(({ path }) => path !== params.target);
        },
      },
    });
    click("a");
    click("c", { ctrlKey: true });
    press("Delete");
    expect(isOpen("delete-file")).toBe(true);
    expect(server.to("/delete")).toEqual([]);

    byId("delete-file-save").click();
    await vi.waitFor(() => expect(names()).toEqual(["b"]));
    expect(server.to("/delete").map(({ params }) => params.target)).toEqual(["/a", "/c"]);
  });

  it("ignores the key when there is nothing to delete", async () => {
    await openPage({ "/": content() });
    press("Delete");
    expect(isOpen("delete-file")).toBe(false);

    click("a");
    clickAction("a", 1);
    press("Delete", byId("file-rename-input"));
    press("Delete");
    expect(isOpen("delete-file")).toBe(false);
  });
});

describe("moving", () => {
  const drop = (element, types = ["text/plain"]) => {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    event.dataTransfer = { types, items: [] };
    element.dispatchEvent(event);
  };
  const content = [folder("/dir"), file("/a"), file("/b"), file("/c")];

  it("moves the selected files, and lists the ones already there", async () => {
    const server = await openPage(
      { "/": content },
      {
        handlers: {
          "/reformat": ({ params }) =>
            params.old_path === "/a" && { status: 400, body: { error: "Exists", type: 3 } },
        },
      }
    );
    click("a");
    click("b", { ctrlKey: true });
    drop(row("dir").querySelector(".file-info"));

    await vi.waitFor(() => expect(isOpen("delete-file")).toBe(true));
    expect(server.to("/reformat").map(({ params }) => params.new_path)).toEqual([
      "/dir/a",
      "/dir/b",
    ]);
    expect(byId("delete-file-name").textContent).toBe("a");
    expect(byId("delete-file-cancel").style.display).toBe("none");
    byId("delete-file-save").click();
    expect(isOpen("delete-file")).toBe(false);
  });

  it("doesn't move a folder into itself", async () => {
    const server = await openPage({ "/": content });
    click("dir");
    drop(row("dir").querySelector(".file-info"));
    await settle();
    expect(server.to("/reformat")).toEqual([]);
  });

  it("uploads the files that come from outside", async () => {
    await openPage({ "/": content });
    drop(byId("main-files-div"), ["Files"]);
    expect(isOpen("upload-file")).toBe(true);
  });
});
