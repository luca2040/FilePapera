import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getGlobal } from "./helpers/load.js";
import { file, loadPage, openPage } from "./helpers/page.js";

const call = (name, ...args) => getGlobal(name)(...args);
let smoke;
let now;
let frame;
let media;
let isHidden;

// Runs the frames that the browser would show in the given time
function run(ms, frameTime = 1000 / 60) {
  for (const end = now + ms; now < end && frame; ) {
    now += frameTime;
    const callback = frame;
    frame = null;
    callback(now);
  }
}

const isRunning = () => smoke.request !== null;
const move = (x, y) =>
  window.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: y }));

beforeAll(() => {
  loadPage();
  smoke = getGlobal("smoke");
  // There is no WebGL here: it only remembers how it's used
  globalThis.FakeSimulation = class {
    time = 0;
    qualities = [];
    steps = [];
    resize = (width, height, quality) => this.qualities.push(quality);
    step = (dt, input) => this.steps.push({ dt, input });
    show = () => {};
  };
  call("listenForSmoke");
});

beforeEach(() => {
  now = 1000;
  frame = null;
  isHidden = false;
  media = { reduced: false, coarse: false };
  localStorage.clear();
  document.getElementById("smoke")?.remove();
  Object.assign(smoke, {
    simulation: new FakeSimulation(),
    isBroken: false,
    isBatteryLow: false,
    quality: 0,
    request: null,
    lastInput: now,
    speed: 0,
    figure: 0,
    upload: 0,
    uploadEnd: 0,
    pointer: null,
    puffs: [],
    frameTimes: [],
    slowChecks: 0,
  });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(document, "hidden", "get").mockImplementation(() => isHidden);
  vi.stubGlobal("requestAnimationFrame", (callback) => ((frame = callback), 1));
  vi.stubGlobal("cancelAnimationFrame", () => (frame = null));
  window.matchMedia = (query) => ({
    matches: query.includes("reduced-motion") ? media.reduced : media.coarse,
  });
  Object.defineProperty(navigator, "hardwareConcurrency", { value: 8, configurable: true });
});
afterEach(() => {
  call("stopSmokeFrames");
  delete window.matchMedia;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("when it runs", () => {
  it.each([
    ["the user prefers less motion", () => (media.reduced = true)],
    ["the user turned it off", () => localStorage.setItem("smoke", "off")],
    ["the page is not visible", () => (isHidden = true)],
    ["the battery is low", () => (smoke.isBatteryLow = true)],
    ["it was too slow", () => (smoke.isBroken = true)],
    [
      "the device is weak",
      () => Object.defineProperty(navigator, "hardwareConcurrency", { value: 2, configurable: true }),
    ],
  ])("not if %s", (_, change) => {
    call("updateSmoke");
    expect(isRunning()).toBe(true);
    change();
    call("updateSmoke");
    expect(isRunning()).toBe(false);
  });

  it("stops while a preview is open", async () => {
    vi.unstubAllGlobals();
    await openPage({ "/": [file("/a.zzz")] });
    smoke.simulation = new FakeSimulation();
    smoke.isBroken = false;
    call("updateSmoke");
    expect(isRunning()).toBe(true);
    await call("openPreview", file("/a.png"));
    expect(isRunning()).toBe(false);
    call("closeModal");
    await vi.waitFor(() => expect(isRunning()).toBe(true));
  });

  it("without WebGL the page works, and there is no button for it", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.unstubAllGlobals();
    smoke.simulation = null;
    await openPage({ "/": [] });
    expect(smoke.isBroken).toBe(true);
    expect(document.getElementById("smoke-button").hidden).toBe(true);
    expect(document.querySelector("canvas")).toBeNull();
  });

  it("its button remembers the choice", async () => {
    vi.unstubAllGlobals();
    await openPage({ "/": [] });
    const button = document.getElementById("smoke-button");
    expect([button.ariaPressed, isRunning()]).toEqual(["true", true]);
    button.click();
    expect([button.ariaPressed, isRunning()]).toEqual(["false", false]);
    expect(localStorage.getItem("smoke")).toBe("off");
    button.click();
    expect([button.ariaPressed, isRunning()]).toEqual(["true", true]);
  });
});

describe("speed", () => {
  it("lowers the quality on a slow device, then gives up", () => {
    const onBroken = vi.fn();
    document.addEventListener("smokebroken", onBroken, { once: true });
    const { qualities } = smoke.simulation;
    call("updateSmoke");
    run(60 * 50 * 2 + 100, 50);
    expect(qualities).toEqual([getGlobal("SMOKE_QUALITIES")[1]]);
    run(60000, 50);
    expect(qualities).toHaveLength(2);
    expect([smoke.isBroken, isRunning()]).toEqual([true, false]);
    expect(onBroken).toHaveBeenCalledTimes(1);
  });

  it("isn't changed by a few slow frames", () => {
    call("updateSmoke");
    for (let i = 0; i < 20; i++) {
      run(500);
      run(100, 100);
    }
    expect(smoke.simulation.qualities).toEqual([]);
  });

  it("uses half of the frames on a phone", () => {
    media.coarse = true;
    call("updateSmoke");
    run(1000);
    expect(smoke.simulation.steps.length).toBeLessThan(35);
  });
});

describe("what it does", () => {
  it("becomes a figure without input, then sleeps until the mouse moves", () => {
    call("updateSmoke");
    run(20000);
    expect(smoke.figure).toBeLessThan(0.01);
    run(15000);
    expect(smoke.figure).toBeGreaterThan(0.9);
    run(60000);
    expect(isRunning()).toBe(false);

    move(10, 10);
    expect(isRunning()).toBe(true);
    run(2000);
    expect(smoke.figure).toBeLessThan(0.01);
    expect(smoke.speed).toBeGreaterThan(0.9);
  });

  it("follows the mouse, without jumping from where it was before", () => {
    const last = () => smoke.simulation.steps.at(-1).input;
    call("updateSmoke");
    move(100, 100);
    run(10);
    expect(last().pointerSpeed).toEqual([0, 0]);
    move(120, 100);
    run(10);
    expect(last().pointerSpeed[0]).toBeGreaterThan(0);
    expect(last().pointerSpeed[1]).toBeCloseTo(0);
    run(10);
    expect(last().pointerSpeed).toEqual([0, 0]);
  });

  it("shows the uploads, and the added or deleted files", async () => {
    vi.unstubAllGlobals();
    // No frame runs by itself, or it would use the puffs before they are checked
    vi.stubGlobal("requestAnimationFrame", (callback) => ((frame = callback), 1));
    const folders = { "/": [file("/a"), file("/b")] };
    await openPage(folders);
    smoke.puffs = [];
    folders["/"] = ["/a", "/b", "/c"].map((path) => file(path));
    await reloadFilesRequest();
    expect(smoke.puffs.map(({ color }) => color)).toEqual(["green"]);

    smoke.puffs = [];
    folders["/"] = folders["/"].slice(0, 2);
    await reloadFilesRequest();
    expect(smoke.puffs.map(({ color }) => color)).toEqual(["purple"]);

    call("onSmokeFrame", (now += 17));
    expect(smoke.simulation.steps.at(-1).input.puffShapes[0]).toBe(1);
    expect(smoke.puffs).toEqual([]); // Only once

    call("feedSmoke");
    run(300);
    expect(smoke.upload).toBeLessThan(0.4); // It begins slowly
    run(1700);
    expect(smoke.upload).toBeGreaterThan(0.7);
    run(5000);
    expect(smoke.upload).toBeLessThan(0.05);
  });

  it("follows the files dragged on an element that stops the events", () => {
    const target = document.createElement("div");
    target.ondragover = target.ondrop = (event) => event.stopPropagation();
    document.body.append(target);
    const drag = (type) =>
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 50, clientY: 60 }));

    call("updateSmoke");
    drag("dragover");
    run(150);
    expect(smoke.pointer).toEqual({ x: 50, y: 60 });
    expect(smoke.pull).toBeGreaterThan(0.5);
    drag("drop");
    expect(smoke.puffs[0]).toMatchObject({ x: 50, y: 60, color: "purple" });
    run(700);
    expect(smoke.pull).toBeGreaterThan(0.5); // The vortex stays for a moment
    run(2000);
    expect(smoke.pull).toBeLessThan(0.01);
  });

  it("the mouse moves a smaller part of the smoke on a big screen", () => {
    const sizeOn = (height) => {
      vi.stubGlobal("innerHeight", height);
      return call("getSmokeInput", 0.016).pointerSize;
    };
    expect(sizeOn(600)).toBe(1);
    // Smaller in pixels too, not only compared to the page
    expect(sizeOn(1400) * 1400).toBeLessThan(sizeOn(700) * 700);
  });

  it("sends every puff, also when there are more than in one frame", () => {
    const count = getGlobal("SMOKE_PUFFS") + 2;
    call("updateSmoke");
    for (let i = 0; i < count; i++) call("puffSmoke", document.body, "green");
    run(10);
    expect(smoke.puffs).toHaveLength(2);
    run(10);
    expect(smoke.puffs).toHaveLength(0);
  });
});
