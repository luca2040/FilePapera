import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getGlobal } from "./helpers/load.js";
import { file, isOpen, loadPage, openPage, settle } from "./helpers/page.js";
import { pausedAnswer } from "./helpers/uploads.js";

const MB = 1024 * 1024;
const content = () => document.getElementById("view-file-content");
const preview = (name, fields) => getGlobal("openPreview")(file(`/${name}`, fields));
const openWith = (text) =>
  openPage({ "/": [] }, { handlers: { "/download": () => ({ body: text }) } });

beforeAll(() => {
  loadPage();
  // The libraries look for a module system before using the global scope
  for (const library of ["marked", "purify", "highlight"]) {
    const path = `server/flask/app/static/scripts/external/${library}.min.js`;
    window.eval(readFileSync(path, "utf8"));
  }
});
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await settle();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("type of preview", () => {
  it.each([
    ["README.md", "markdown"],
    ["a.TXT", "text"],
    [".gitignore", "text"],
    ["a.jpeg", "image"],
    ["a.svg", "image"],
    ["a.pdf", "pdf"],
    ["main.py", "code"],
    ["Dockerfile", "code"],
    ["file.zzz", null],
    ["noextension", null],
  ])("%s", (name, type) => {
    expect(getGlobal("getPreviewType")({ name, size: 1 })).toBe(type);
  });

  it.each([
    ["a.md", MB],
    ["a.py", MB],
    ["a.png", 50 * MB],
    ["a.pdf", 500 * MB],
  ])("%s has a size limit", (name, limit) => {
    const getPreviewType = getGlobal("getPreviewType");
    expect(getPreviewType({ name, size: limit })).not.toBeNull();
    expect(getPreviewType({ name, size: limit + 1 })).toBeNull();
  });
});

describe("content", () => {
  it("of code is shown as it is", async () => {
    const code = "const a = 1;\n```\n<img src=x onerror=alert(1)>\n```\n";
    await openWith(code);
    await preview("a.js");
    expect(isOpen("view-file")).toBe(true);
    expect(content().textContent).toBe(code);
    expect(content().querySelector("img")).toBeNull();
    expect(content().querySelector("code .hljs-keyword").textContent).toBe("const");
    expect(content().classList.contains("cdbg")).toBe(true);
  });

  it("of text is shown as it is", async () => {
    await openWith("<b>a</b>\n  b");
    await preview("a.txt");
    expect(content().innerHTML).toBe("&lt;b&gt;a&lt;/b&gt;\n  b");
  });

  it("of markdown can't run scripts", async () => {
    await openWith("# Title\n<img src=x onerror=alert(1)><script>alert(1)</script>");
    await preview("a.md");
    expect(content().querySelector("h1").textContent).toBe("Title");
    expect(content().innerHTML).not.toMatch(/onerror|script/);
  });

  it("can't be replaced by a file that was opened before", async () => {
    const slow = pausedAnswer({ body: "old" });
    await openPage(
      { "/": [] },
      {
        handlers: {
          "/download": ({ params }) =>
            params.filepath === "/old.txt" ? slow.handler() : { body: "new" },
        },
      }
    );
    const old = preview("old.txt");
    await preview("new.txt");
    slow.release();
    await old;
    expect(content().textContent).toBe("new");
  });

  it("shows an error if it can't be loaded", async () => {
    await openPage({ "/": [] }, { handlers: { "/download": () => ({ status: 404 }) } });
    await preview("a.txt");
    expect(content().textContent).toBe(TRANSLATIONS.error_loading_file);
  });

  it("of an image appears when it's loaded", async () => {
    await openPage({ "/": [] });
    preview("a.png");
    const image = content().querySelector("img");
    expect(image.style.display).toBe("none");
    expect(content().querySelector(".loading-container")).not.toBeNull();
    image.onload();
    expect(image.style.display).toBe("block");
    expect(content().querySelector(".loading-container")).toBeNull();

    preview("broken.png");
    content().querySelector("img").onerror();
    expect(content().textContent).toBe(TRANSLATIONS.error_loading_image);
  });

  it("of a pdf is asked as a pdf, and appears when it's loaded", async () => {
    await openPage({ "/": [] });
    preview("a.pdf");
    const frame = content().querySelector("iframe");
    const { searchParams } = new URL(frame.src);
    expect(Object.fromEntries(searchParams)).toEqual({ filepath: "/a.pdf", pdf: "true" });
    expect(frame.style.display).toBe("none");
    frame.onload();
    expect(frame.style.display).toBe("block");
    expect(content().querySelector(".loading-container")).toBeNull();
  });

  it("is not opened for other files", async () => {
    await openPage({ "/": [] });
    preview("a.zip");
    expect(isOpen("view-file")).toBe(false);
  });

  it("of files with special characters is requested correctly", async () => {
    await openPage({ "/": [] });
    preview("a+b & 100%.png");
    const url = new URL(content().querySelector("img").src);
    expect(url.searchParams.get("filepath")).toBe("/a+b & 100%.png");
  });
});
