import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getGlobal } from "./helpers/load.js";
import { file, folder, isOpen, loadPage, openPage, press, settle } from "./helpers/page.js";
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
    ["LICENSE", "text"],
    ["Makefile", "code"],
    ["page.html", "code"],
    ["clip.MP4", "video"],
    ["song.flac", "audio"],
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
    expect(content().querySelector(".view-lines").dataset.lines).toBe("1\n2\n3\n4");
  });

  it("of text is shown as it is", async () => {
    await openWith("<b>a</b>\n  b");
    await preview("a.txt");
    expect(content().firstChild.innerHTML).toBe("&lt;b&gt;a&lt;/b&gt;\n  b");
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

  it("of an image is visible while it loads, together with the loading wheel", async () => {
    await openPage({ "/": [] });
    preview("a.png");
    const image = content().querySelector("img");
    expect(content().querySelector(".loading-container")).not.toBeNull();
    image.onload();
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
    expect(frame.style.visibility).toBe("hidden");
    frame.onload();
    expect(frame.style.visibility).toBe("");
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

describe("window", () => {
  const byId = (id) => document.getElementById(id);
  const files = [
    file("/a.png", { size: 2048 }),
    file("/b.zip"),
    file("/c.txt"),
    folder("/dir.txt"),
    file("/d.png"),
  ];
  const open = () => openPage({ "/": files }, { handlers: { "/download": () => ({ body: "text" }) } });
  const title = () => byId("view-file-title").textContent;
  const isShown = (id) => !byId(id).hidden;

  // jsdom doesn't load images and has no layout
  const load = (width, height) => {
    const image = content().querySelector("img");
    Object.defineProperty(image, "naturalWidth", { value: width });
    Object.defineProperty(image, "naturalHeight", { value: height });
    image.onload();
    return image;
  };
  const imageSize = () =>
    ["width", "height"].map((side) =>
      byId("view-file-modal").style.getPropertyValue(`--image-${side}`)
    );
  beforeEach(() => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(800);
  });

  it("goes through the files that can be opened, in the order of the page", async () => {
    await open();
    const entries = history.length;
    await preview("a.png");
    expect([isShown("view-file-previous"), isShown("view-file-next")]).toEqual([false, true]);
    byId("view-file-next").click();
    expect(title()).toBe("c.txt");
    press("ArrowRight");
    expect(title()).toBe("d.png");
    expect([isShown("view-file-previous"), isShown("view-file-next")]).toEqual([true, false]);
    press("ArrowRight");
    expect(title()).toBe("d.png");
    press("ArrowLeft");
    expect(title()).toBe("c.txt");

    expect(history.length).toBeLessThanOrEqual(entries + 1); // Going back closes it
  });

  it("closes with esc, and forgets the file", async () => {
    await open();
    await preview("a.png");
    load(300, 200);
    const image = content().querySelector("img");
    press("Escape");
    expect(isOpen("view-file")).toBe(false);
    expect(content().childNodes).toHaveLength(0);
    expect(image.hasAttribute("src")).toBe(false); // Or it would still be downloading
    expect(imageSize()).toEqual(["", ""]);
    press("ArrowRight");
    expect(isOpen("view-file")).toBe(false);
  });

  it("takes the shape of the image, and shows its size", async () => {
    await open();
    preview("a.png", { size: 2048 });
    expect(byId("view-file-details").textContent).toBe("2.00\u00a0KB");
    load(4000, 3000);
    expect(imageSize()).toEqual(["4000", "3000"]);
    const details = Array.from(byId("view-file-details").children, (e) => e.textContent);
    expect(details).toEqual(["4000 \u00d7 3000", "2.00\u00a0KB"]);
  });

  it.each([
    [24, 12, ["512", "256"]],
    [0, 0, ["512", "512"]],
    [2000, 1000, ["2000", "1000"]],
  ])("enlarges vectorial images of %i x %i", async (width, height, size) => {
    await open();
    preview("a.svg");
    load(width, height);
    expect(imageSize()).toEqual(size);
  });

  it("goes back to the normal size if an image can't be loaded", async () => {
    await open();
    preview("a.png");
    load(300, 200);
    preview("d.png");
    content().querySelector("img").onerror();
    expect(imageSize()).toEqual(["", ""]);
  });

  it("zooms only the images that are larger than it", async () => {
    await open();
    const isZoomed = () => content().classList.contains("zoomed");
    preview("a.png");
    load(300, 200).click();
    expect([isShown("view-file-zoom"), isZoomed()]).toEqual([false, false]);

    preview("d.png");
    const image = load(4000, 3000);
    expect(isShown("view-file-zoom")).toBe(true);
    image.click();
    expect(isZoomed()).toBe(true);
    press("ArrowLeft"); // Moves the image
    expect(title()).toBe("d.png");
    byId("view-file-zoom").click();
    expect(isZoomed()).toBe(false);

    image.click();
    preview("a.png");
    expect(isZoomed()).toBe(false);
  });

  it("zooms with two fingers", async () => {
    await open();
    preview("d.png");
    load(4000, 3000);
    const scale = () => Number(content().style.getPropertyValue("--zoom"));
    const finger = (type, pointerId, clientX) =>
      content().dispatchEvent(
        Object.assign(new Event(type), { pointerId, clientX, clientY: 0, pointerType: "touch" })
      );
    const pinch = (from, to) => {
      finger("pointerdown", 1, 0);
      finger("pointerdown", 2, from);
      finger("pointermove", 2, to);
    };
    const release = () => [1, 2].forEach((id) => finger("pointerup", id, 0));

    pinch(100, 200);
    const zoomed = scale();
    expect(zoomed).toBeGreaterThan(0.4);
    expect(zoomed).toBeLessThan(0.6); // Twice the scale to fit 4000 x 3000 in 1000 x 800
    release();
    content().querySelector("img").click(); // It was not a tap
    expect(scale()).toBe(zoomed);

    pinch(100, 10000);
    expect(scale()).toBe(1);
    finger("pointermove", 2, 1);
    release();
    expect(content().classList.contains("zoomed")).toBe(false);
  });

  it("downloads the open file", async () => {
    await open();
    await preview("c.txt");
    const download = vi.spyOn(globalThis, "downloadFile").mockImplementation(() => {});
    byId("view-file-download").click();
    expect(download).toHaveBeenCalledExactlyOnceWith("/c.txt");
  });

  it("opens the links of a markdown file in a new page", async () => {
    await openWith("[link](https://example.com)");
    await preview("a.md");
    expect(content().querySelector("a").target).toBe("_blank");
  });

  it("closes with a click outside, but not when a selection ends there", async () => {
    await open();
    await preview("c.txt");
    const background = byId("view-file-modal");
    const press = (element) =>
      element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));

    press(content());
    background.click();
    expect(isOpen("view-file")).toBe(true);

    press(background);
    background.click();
    expect(isOpen("view-file")).toBe(false);
  });
});
