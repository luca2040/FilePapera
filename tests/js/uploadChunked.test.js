import { createHash } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getGlobal, loadScript } from "./helpers/load.js";
import {
  list,
  loadUploadScripts,
  makeBigFile,
  mockServer,
  pausedAnswer,
  resetUploads,
  statuses,
  waitForStatuses,
} from "./helpers/uploads.js";

const MB = 1024 * 1024;
const select = (files, path = "/") => getGlobal("onFileSelect")(path, files);
const sentChunks = (server) =>
  server.to("/upload/chunk").map(({ params }) => Number(params.chunk_index));

let computeFileHash;
let realSleep;

beforeAll(() => {
  loadUploadScripts();
  computeFileHash = getGlobal("computeFileHash");
  realSleep = getGlobal("sleep");
});
beforeEach(() => {
  resetUploads();
  // Don't really wait between attempts
  globalThis.sleep = vi.fn((ms, signal) => realSleep(0, signal));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("chunked upload", () => {
  it("sends every chunk once with its size, then completes", async () => {
    const server = mockServer();

    await select([makeBigFile("a", { size: 23 * MB })]);

    expect(statuses()).toEqual(["done"]);
    expect(sentChunks(server)).toEqual([0, 1, 2, 3, 4]);
    expect(server.to("/upload/chunk").map(({ data }) => data.size / MB)).toEqual([
      5, 5, 5, 5, 3,
    ]);
    expect(server.to("/upload/complete")).toHaveLength(1);
    expect(server.to("/upload/cancel")).toEqual([]);
    expect(getGlobal("activeChunkedUploads").size).toBe(0);
  });

  it("uses a single request up to 10 MB", async () => {
    const server = mockServer();
    await select([makeBigFile("a", { size: 10 * MB })]);
    expect(server.to("/upload/file")).toHaveLength(1);
    expect(server.to("/upload/initiate")).toEqual([]);
  });

  it("sends at most 3 chunks at the same time and sums their progress", async () => {
    const paused = pausedAnswer();
    const server = mockServer({ "/upload/chunk": paused.handler });

    const run = select([makeBigFile("a", { size: 20 * MB })]);
    await vi.waitFor(() => expect(server.to("/upload/chunk")).toHaveLength(3));
    server.to("/upload/chunk").forEach(({ progress }) => progress(40));
    // 40% of 3 chunks out of 4
    expect(list()[0].row.statusText.textContent).toBe("Uploading 30%");

    paused.release();
    await run;
    expect(statuses()).toEqual(["done"]);
  });

  it("waits for the merge to finish", async () => {
    const merged = pausedAnswer({ body: { status: "completed" } });
    let polls = 0;
    const server = mockServer({
      "/upload/status": () =>
        ++polls < 3 ? { body: { status: "merging" } } : merged.handler(),
    });

    const run = select([makeBigFile("a")]);
    await waitForStatuses(["merging"]);
    merged.release();
    await run;

    expect(statuses()).toEqual(["done"]);
    expect(server.to("/upload/status")).toHaveLength(3);
  });

  it("shows the error of the merge", async () => {
    mockServer({
      "/upload/status": () => ({ body: { status: "error", error: "Hash mismatch" } }),
    });
    await select([makeBigFile("a")]);
    expect(list()[0]).toMatchObject({ status: "error", error: "Hash mismatch" });
  });
});

describe("chunk errors", () => {
  it("stops everything on a permanent error, shows it and frees the server", async () => {
    const server = mockServer({
      "/upload/chunk": ({ params }) =>
        params.chunk_index === "1"
          ? { status: 400, body: { error: "Disk broken" } }
          : new Promise(() => {}),
    });

    await select([makeBigFile("a", { size: 40 * MB })]);

    expect(list()[0]).toMatchObject({ status: "error", error: "Disk broken" });
    expect(sentChunks(server)).toEqual([0, 1, 2]);
    expect(server.to("/upload/chunk")[0].xhr.aborted).toBe(true);
    expect(server.to("/upload/complete")).toEqual([]);
    expect(server.to("/upload/cancel")).toHaveLength(1);
  });

  it.each([
    ["server errors", { status: 503 }],
    ["network errors", { status: 0 }],
  ])("retries after %s", async (_, failure) => {
    let failures = 2;
    const server = mockServer({
      "/upload/chunk": ({ params }) =>
        params.chunk_index === "0" && failures-- > 0 && failure,
    });

    await select([makeBigFile("a")]);

    expect(statuses()).toEqual(["done"]);
    expect(sentChunks(server).filter((index) => index === 0)).toHaveLength(3);
  });

  it("gives up after too many attempts", async () => {
    const server = mockServer({
      "/upload/chunk": ({ params }) => params.chunk_index === "0" && { status: 503 },
    });
    await select([makeBigFile("a")]);
    expect(list()[0]).toMatchObject({ status: "error", error: "HTTP 503" });
    expect(sentChunks(server).filter((index) => index === 0)).toHaveLength(9);
  });

  it("does not retry when the storage is full", async () => {
    const server = mockServer({ "/upload/initiate": () => ({ status: 507 }) });
    await select([makeBigFile("a")]);
    expect(list()[0]).toMatchObject({ status: "error", error: "Storage full" });
    expect(server.to("/upload/initiate")).toHaveLength(1);
  });
});

describe("cancel", () => {
  it.each(["/upload/initiate", "/upload/chunk", "/upload/complete", "/upload/status"])(
    "works during %s, also on the server",
    async (route) => {
      const paused = pausedAnswer({
        body: { upload_id: "id-a", chunk_size: 5 * MB, total_chunks: 3 },
      });
      const server = mockServer({ [route]: paused.handler });

      const run = select([makeBigFile("a")]);
      await vi.waitFor(() => expect(server.to(route)).not.toEqual([]));
      list()[0].row.removeButton.click();
      paused.release();
      await run;

      expect(statuses()).toEqual(["cancelled"]);
      expect(server.to("/upload/cancel").map(({ data }) => data)).toEqual([
        { upload_id: "id-a" },
      ]);
      expect(reloadFilesRequest).not.toHaveBeenCalled();
    }
  );

  it("stops waiting for the next attempt", async () => {
    const server = mockServer({ "/upload/chunk": () => ({ status: 503 }) });
    globalThis.sleep = vi.fn((ms, signal) => realSleep(1e6, signal));

    const run = select([makeBigFile("a")]);
    await vi.waitFor(() => expect(sleep).toHaveBeenCalledTimes(3));
    list()[0].row.removeButton.click();
    await run; // Would never end if it was still waiting

    expect(statuses()).toEqual(["cancelled"]);
    expect(server.to("/upload/chunk")).toHaveLength(3);
  });
});

describe("computeFileHash", () => {
  const content = Buffer.alloc(2.5 * MB, "abc");
  const expected = createHash("sha256").update(content).digest("hex");
  // jsdom files can't be read, so use the ones of node
  const file = new (process.getBuiltinModule("node:buffer").Blob)([content]);

  beforeAll(() => {
    globalThis.JS_SHA256_NO_NODE_JS = true; // Behave like in a browser
    loadScript("external/sha256.min.js");
  });

  it("uses the browser when possible", async () => {
    vi.stubGlobal("crypto", process.getBuiltinModule("node:crypto").webcrypto);
    const signal = new AbortController().signal;
    expect(await computeFileHash(file, () => {}, signal)).toBe(expected);
  });

  it("reads the file in pieces without crypto.subtle, reporting the progress", async () => {
    vi.stubGlobal("crypto", {});
    const progress = [];
    const signal = new AbortController().signal;
    expect(await computeFileHash(file, (p) => progress.push(p), signal)).toBe(expected);
    expect(progress).toEqual([0.4, 0.8, 1]);
  });

  it("can be interrupted", async () => {
    vi.stubGlobal("crypto", {});
    const controller = new AbortController();
    const hash = computeFileHash(file, () => controller.abort(), controller.signal);
    await expect(hash).rejects.toThrow();
  });
});

it("stays cancelled if the server answers after the cancel", async () => {
  const paused = pausedAnswer({ body: { status: "completed" } });
  const server = mockServer({ "/upload/status": paused.handler });
  const run = select([makeBigFile("a")]);
  await vi.waitFor(() => expect(server.to("/upload/status")).toHaveLength(1));

  getGlobal("cancelUploads")(list());
  paused.release();
  await run;
  expect(statuses()).toEqual(["cancelled"]);
});
