import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getGlobal } from "./helpers/load.js";
import { file, isOpen, loadPage, names, openPage, press, settle } from "./helpers/page.js";
import { pausedAnswer } from "./helpers/uploads.js";

const byId = (id) => document.getElementById(id);
const input = () => document.querySelector("#view-file-content textarea");
const isShown = (id) => !byId(`view-file-${id}`).hidden;
const write = (text) => {
  input().value = text;
  input().dispatchEvent(new Event("input"));
};

// Opens a file and its editor. Returns the fake server
async function edit(name, content, handlers = {}) {
  const server = await openPage(
    { "/": [file(`/${name}`)] },
    { handlers: { "/download": () => ({ body: content }), "/edit": () => ({ body: { size: 7 } }), ...handlers } }
  );
  await getGlobal("openPreview")(file(`/${name}`));
  if (isShown("edit")) byId("view-file-edit").click();
  return server;
}
const saved = (server) => server.to("/edit").map(({ params, data }) => [params.path, data]);

beforeAll(() => {
  loadPage();
  for (const library of ["marked", "purify", "highlight"]) {
    const path = `server/flask/app/static/scripts/external/${library}.min.js`;
    window.eval(readFileSync(path, "utf8"));
  }
});
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("alert", vi.fn());
  vi.stubGlobal("confirm", vi.fn(() => true));
});
afterEach(async () => {
  confirm.mockReturnValue(true);
  getGlobal("closeModal")();
  await settle();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("editor", () => {
  it("saves the changes, and stays open", async () => {
    const server = await edit("a.py", "x = 1\n");
    expect(byId("view-file-save").disabled).toBe(true);
    write("x = 2\ny = 3\n");
    expect(document.querySelector(".editor code").textContent).toBe("x = 2\ny = 3\n\n");
    expect(document.querySelector(".editor .hljs-number")).not.toBeNull();
    expect(document.querySelector(".view-lines").dataset.lines).toBe("1\n2\n3");

    press("s", input(), { ctrlKey: true });
    await vi.waitFor(() => expect(byId("view-file-details").textContent).toContain("7.00"));
    expect(saved(server)).toEqual([["/a.py", "x = 2\ny = 3\n"]]);
    expect(byId("view-file-save").disabled).toBe(true);
    byId("view-file-save").onclick();
    expect(saved(server)).toHaveLength(1);

    press("Escape", input());
    expect([confirm.mock.calls.length, isOpen("view-file")]).toEqual([0, false]);
  });

  it.each([
    ["windows line breaks", "a\r\nb\r\n", "a\nb\n", "a\nb\nc", "a\r\nb\r\nc"],
    ["a BOM", "\ufeffa\n", "a\n", "b\n", "\ufeffb\n"],
  ])("keeps %s", async (_, content, shown, written, expected) => {
    const server = await edit("a.txt", content);
    expect(input().value).toBe(shown);
    write(written);
    byId("view-file-save").click();
    await vi.waitFor(() => expect(saved(server)).toEqual([["/a.txt", expected]]));
  });

  it("asks before losing the changes", async () => {
    await edit("a.txt", "a");
    write("b");
    confirm.mockReturnValue(false);
    press("Escape", input());
    byId("view-file-edit").click();
    history.back();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(3));
    expect([isOpen("view-file"), input().value]).toEqual([true, "b"]);

    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);

    confirm.mockReturnValue(true);
    history.back(); // The refused one was put back in the history
    await vi.waitFor(() => expect(isOpen("view-file")).toBe(false));
    expect(getGlobal("isEditing")()).toBe(false);
  });

  it("keeps the text if it can't be saved", async () => {
    await edit("a.txt", "a", { "/edit": () => ({ status: 401, body: { error: "Unauthorized" } }) });
    write("b");
    byId("view-file-save").click();
    await vi.waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect([input().value, byId("view-file-save").disabled]).toEqual(["b", false]);
  });

  it("what is written while saving is still to be saved", async () => {
    const answer = pausedAnswer({ body: { size: 1 } });
    await edit("a.txt", "a", { "/edit": answer.handler });
    write("b");
    byId("view-file-save").click();
    expect(byId("view-file-save").disabled).toBe(true);
    write("bc");
    answer.release();
    await vi.waitFor(() => expect(byId("view-file-save").disabled).toBe(false));
  });

  it("doesn't use the shortcuts of the preview", async () => {
    await edit("a.txt", "a");
    press("ArrowRight", input());
    press("e", input());
    press("d", input());
    expect(input()).not.toBeNull();
    expect([isShown("previous"), isShown("next")]).toEqual([false, false]);
  });

  it.each([
    ["ab", [1, 1], {}, "a    b"],
    ["  a\nb\n\nc", [3, 7], {}, "    a\n  b\n\nc"],
    ["  a\n  b", [0, 7], { shiftKey: true }, "a\nb"],
    ["\ta", [2, 2], { shiftKey: true }, "a"],
    ["a", [0, 0], { shiftKey: true }, "a"],
  ])("tab in %j", async (text, selection, options, expected) => {
    await edit("a.py", text);
    input().setSelectionRange(...selection);
    press("Tab", input(), options);
    expect(input().value).toBe(expected);
  });

  it("a new line has the same indentation", async () => {
    await edit("a.py", "  \ta");
    input().setSelectionRange(4, 4);
    press("Enter", input());
    expect(input().value).toBe("  \ta\n  \t");
  });
});

describe("what can be edited", () => {
  it.each([
    ["an old encoding", [0x63, 0xe9], "c\u00e9"],
    ["a binary file", [1, 0, 2], "This file doesn't contain text."],
  ])("not %s", async (_, bytes, shown) => {
    await edit("noextension", Uint8Array.from(bytes).buffer);
    expect(byId("view-file-content").textContent).toBe(shown);
    expect([isShown("edit"), input()]).toEqual([false, null]);
  });

  it("a new file is opened in the editor", async () => {
    const files = [];
    const server = await openPage(
      { "/": files, "/dir": files },
      { url: "/index?path=/dir", handlers: { "/new/file": () => void files.push(file("/dir/n.md")), "/download": () => ({ body: "" }) } }
    );
    byId("create-file-button").click();
    byId("file-create-input").value = "n.md";
    byId("file-create-save").click();
    await vi.waitFor(() => expect(input()).not.toBeNull());
    expect(server.to("/new/file")[0].params).toEqual({ path: "/dir", name: "n.md" });
    expect(server.to("/download")[0].params.filepath).toBe("/dir/n.md");
    expect([isOpen("file-create"), isOpen("view-file")]).toEqual([false, true]);
    await vi.waitFor(() => expect(names()).toEqual(["n.md"]));
  });

  it("a new file of another type is only created", async () => {
    const server = await openPage({ "/": [] });
    byId("create-file-button").click();
    byId("file-create-input").value = "a.zip";
    byId("file-create-save").click();
    await vi.waitFor(() => expect(server.to("/list").length).toBeGreaterThan(1));
    expect(getGlobal("isModalOpen")()).toBe(false);
  });

  it("tells if the name is already used", async () => {
    await openPage(
      { "/": [] },
      { handlers: { "/new/file": () => ({ status: 409, body: { error: "x", type: 2 } }) } }
    );
    byId("create-file-button").click();
    byId("file-create-input").value = "a.txt";
    byId("file-create-save").click();
    await vi.waitFor(() =>
      expect(byId("file-create-error").textContent).toBe(TRANSLATIONS.element_already_named)
    );
    expect(isOpen("file-create")).toBe(true);
  });
});

describe("video and audio", () => {
  it.each([["a.mp4", "video"], ["a.mp3", "audio"]])("%s", async (name, tag) => {
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    await openPage({ "/": [] });
    getGlobal("openPreview")(file(`/${name}`, { size: 5e9 }));
    const media = byId("view-file-content").querySelector(tag);
    Object.defineProperty(media, "videoWidth", { value: tag === "video" ? 1920 : undefined });
    Object.defineProperty(media, "videoHeight", { value: 1080 });
    media.onloadedmetadata();
    expect(document.querySelector("#view-file-content .loading-container")).toBeNull();
    expect(byId("view-file-modal").style.getPropertyValue("--image-width")).toBe(
      tag === "video" ? "1920" : ""
    );
    getGlobal("closeModal")();
    expect(media.hasAttribute("src")).toBe(false); // Or it would still be downloading
  });
});
