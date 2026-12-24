// The smoke in the background. It follows the mouse, and what happens to the files.
// It's only a decoration, so it stops every time that it could be a problem

const SMOKE_KEY = "smoke"; // In localStorage: "off" if the user turned it off

const SMOKE_STRENGTH = 0.17; // Behind the text, so it can't be much more than this
const SMOKE_EVENT_STRENGTH = 0.42; // It lasts only a moment
const SMOKE_MAX_WIDTH = 1920;

// On pages higher than this, the mouse moves a smaller part of the smoke
const SMOKE_POINTER_HEIGHT = 700;

// Without any input the smoke becomes a figure, then after some time everything stops
const SMOKE_FIGURE_DELAY_MS = 25000;
const SMOKE_SLEEP_DELAY_MS = 30000;

const SMOKE_FRAME_MS = 1000 / 60;
const SMOKE_TOUCH_FRAME_MS = 1000 / 30; // The phones have a battery
const SMOKE_CHECKED_FRAMES = 60;

// The values that decide what the smoke does. simulation is null if it was never started
const smoke = {
  simulation: null,
  isBroken: false, // Not available, or too slow
  isBatteryLow: false,
  quality: 0,
  request: null, // Of the next frame, null when it's stopped
  lastFrame: 0,
  lastInput: 0,
  speed: 0, // From 0 when it sleeps to 1
  strength: 0,
  figure: 0,
  upload: 0,
  uploadEnd: 0,
  pull: 0,
  pullEnd: 0,
  wind: 0,
  pointer: null, // {x, y}
  lastPointer: null,
  puffs: [],
  frameTimes: [],
  slowChecks: 0,
};

function isMotionReduced() {
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function isSmokeEnabled() {
  return localStorage.getItem(SMOKE_KEY) !== "off";
}

// If false, there is no reason to show the button that turns it on and off
function isSmokeSupported() {
  const isWeak = navigator.hardwareConcurrency <= 2 || navigator.deviceMemory <= 2;
  return !smoke.isBroken && !isWeak && !isMotionReduced();
}

// The windows with a preview cover the page, and a video needs the graphics card
function canSmokeRun() {
  const isCovered = document.hidden || Boolean(globalThis.isPreviewOpen?.());
  return isSmokeSupported() && isSmokeEnabled() && !smoke.isBatteryLow && !isCovered;
}

function setSmokeEnabled(isEnabled) {
  localStorage.setItem(SMOKE_KEY, isEnabled ? "on" : "off");
  smoke.lastInput = performance.now();
  updateSmoke();
}

// To be called when something that could start or stop the smoke has changed
function updateSmoke() {
  const isVisible = isSmokeSupported() && isSmokeEnabled();
  if (!canSmokeRun()) stopSmokeFrames();
  else if (smoke.request === null) startSmokeFrames();
  document.getElementById("smoke")?.classList.toggle("visible", isVisible && !smoke.isBroken);
}

// greeting: starts with the figure, without waiting
function startSmoke({ greeting = false } = {}) {
  smoke.lastInput = performance.now() - (greeting ? SMOKE_FIGURE_DELAY_MS : 0);
  listenForSmoke();
  updateSmoke();
}

////////////////////////////////////////
// Frames

function startSmokeFrames() {
  try {
    if (!smoke.simulation) createSmoke();
  } catch (error) {
    console.info("No smoke in the background:", error.message);
    return breakSmoke();
  }
  smoke.lastFrame = performance.now();
  smoke.lastPointer = null;
  smoke.frameTimes = [];
  smoke.request = requestAnimationFrame(onSmokeFrame);
}

function stopSmokeFrames() {
  if (smoke.request !== null) cancelAnimationFrame(smoke.request);
  smoke.request = null;
}

function breakSmoke() {
  smoke.isBroken = true;
  stopSmokeFrames();
  updateSmoke();
  document.dispatchEvent(new Event("smokebroken"));
}

function createSmoke() {
  const canvas = document.createElement("canvas");
  canvas.id = "smoke";
  canvas.ariaHidden = "true";
  canvas.addEventListener("webglcontextlost", breakSmoke);

  const color = getComputedStyle(document.documentElement).backgroundColor;
  const background = (color.match(/\d+/g) ?? [0, 0, 0]).slice(0, 3).map((value) => value / 255);
  smoke.simulation = new SmokeSimulation(canvas, background);
  smoke.quality = isTouchDevice() ? 1 : 0;
  resizeSmoke();
  document.body.prepend(canvas);
  canvas.getBoundingClientRect(); // Applies the style now, to see the transition
}

function isTouchDevice() {
  return Boolean(window.matchMedia?.("(pointer: coarse)").matches);
}

function resizeSmoke() {
  const scale = Math.min(1, SMOKE_MAX_WIDTH / window.innerWidth);
  smoke.simulation?.resize(
    Math.max(1, Math.round(window.innerWidth * scale)),
    Math.max(1, Math.round(window.innerHeight * scale)),
    SMOKE_QUALITIES[smoke.quality]
  );
}

function onSmokeFrame(now) {
  smoke.request = requestAnimationFrame(onSmokeFrame);

  const frameTime = isTouchDevice() ? SMOKE_TOUCH_FRAME_MS : SMOKE_FRAME_MS;
  const elapsed = now - smoke.lastFrame;
  if (elapsed < frameTime - 3) return; // The screen is faster than needed
  smoke.lastFrame = now;

  checkSmokeSpeed(elapsed, frameTime);
  if (smoke.request === null) return;

  // After a pause it must not jump forward
  const dt = Math.min(elapsed, 1000 / 30) / 1000;
  updateSmokeState(dt, now);
  smoke.simulation.step(dt * smoke.speed, getSmokeInput(dt));
  smoke.simulation.show(
    SMOKE_STRENGTH * smoke.strength,
    SMOKE_EVENT_STRENGTH * smoke.strength
  );

  if (isSmokeAsleep(now) && smoke.speed < 0.01) stopSmokeFrames();
}

// If the device can't keep up the quality is lowered, and in the end the smoke is turned off
function checkSmokeSpeed(elapsed, frameTime) {
  if (elapsed > 250) return; // The page was not visible, or busy with something else
  smoke.frameTimes.push(elapsed);
  if (smoke.frameTimes.length < SMOKE_CHECKED_FRAMES) return;

  // The median, because a few slow frames are normal
  const median = smoke.frameTimes.sort((a, b) => a - b)[SMOKE_CHECKED_FRAMES / 2];
  smoke.frameTimes = [];
  smoke.slowChecks = median > frameTime * 1.6 ? smoke.slowChecks + 1 : 0;
  if (smoke.slowChecks < 2) return;

  smoke.slowChecks = 0;
  if (smoke.quality === SMOKE_QUALITIES.length - 1) return breakSmoke();
  smoke.quality++;
  resizeSmoke();
}

////////////////////////////////////////
// What happens in it

function isSmokeAsleep(now) {
  return now - smoke.lastInput > SMOKE_FIGURE_DELAY_MS + SMOKE_SLEEP_DELAY_MS;
}

function updateSmokeState(dt, now) {
  // Goes to the target in about the given seconds
  const approach = (value, target, seconds) =>
    target + (value - target) * Math.exp((-3 * dt) / seconds);

  const isIdle = now - smoke.lastInput > SMOKE_FIGURE_DELAY_MS;
  smoke.figure = approach(smoke.figure, isIdle ? 1 : 0, isIdle ? 4 : 0.5);
  smoke.speed = approach(smoke.speed, isSmokeAsleep(now) ? 0 : 1, isSmokeAsleep(now) ? 5 : 0.6);
  smoke.strength = approach(smoke.strength, 1, 3);
  smoke.upload = approach(smoke.upload, now < smoke.uploadEnd ? 1 : 0, 2.5);
  smoke.pull = approach(smoke.pull, now < smoke.pullEnd ? 1 : 0, 0.4);
  smoke.wind = approach(smoke.wind, 0, 0.5);
}

// Where the figure appears: x and y of the center, and its size. It's in the element with
// data-smoke-figure or, if its value is "above", over the top border, which is its water
function getSmokeFigureArea() {
  const element = document.querySelector("[data-smoke-figure]");
  if (!element) return [0, 0, 1];

  const height = window.innerHeight;
  const { left, top, width } = element.getBoundingClientRect();
  const isAbove = element.dataset.smokeFigure === "above";
  const size = isAbove ? Math.min(top, width) * 1.05 : Math.min(height * 0.62, width * 0.85);
  const y = isAbove ? top - size * 0.28 : height * 0.56;
  // Slowly up and down, as if it was on the water
  const floating = Math.sin(smoke.simulation.time * 0.9) * 0.006;
  return [(left + width / 2) / height, 1 - y / height + floating, Math.max(size, 1) / height];
}

// The values for the shaders. Positions are in heights of the page, from the bottom left
function getSmokeInput(dt) {
  const height = window.innerHeight;
  const toPosition = ({ x, y }) => [x / height, 1 - y / height];

  const pointer = smoke.pointer ?? { x: -9999, y: -9999 };
  const from = toPosition(smoke.lastPointer ?? pointer);
  const to = toPosition(pointer);
  smoke.lastPointer = smoke.pointer;
  const speed = [(to[0] - from[0]) / dt, (to[1] - from[1]) / dt];

  const puffs = new Float32Array(SMOKE_PUFFS * 4).fill(1);
  const puffShapes = new Float32Array(SMOKE_PUFFS * 4);
  for (let i = 0; i < SMOKE_PUFFS; i++) {
    const puff = smoke.puffs[i];
    if (!puff) {
      puffs.set([0, 0, 1, 0], i * 4);
      continue;
    }
    puffs.set([...toPosition(puff), puff.radius / height, puff.strength], i * 4);
    puffShapes.set([puff.color === "purple" ? 1 : 0, puff.halfWidth / height], i * 4);
  }
  smoke.puffs = smoke.puffs.slice(SMOKE_PUFFS);

  return {
    pointer: [...from, ...to],
    pointerSize: Math.min(1, SMOKE_POINTER_HEIGHT / height) ** 1.5,
    pointerSpeed: speed,
    pointerSmoke: Math.min(Math.hypot(...speed), 2) * 1.6,
    pull: smoke.pull,
    wind: smoke.wind,
    upload: smoke.upload,
    figure: [...getSmokeFigureArea(), smoke.figure],
    puffs,
    puffShapes,
  };
}

// A cloud that comes out of an element, "green" or "purple"
function puffSmoke(element, color, strength = 1) {
  if (smoke.request === null) return;
  const { left, top, width, height } = element.getBoundingClientRect();
  addPuff(left + width / 2, top + height / 2, width, color, strength);
}

// Like the other one, but only its borders, for the ones that cover the page
function puffSmokeAround(element, color, strength = 1.5) {
  if (smoke.request === null) return;
  const { left, top, bottom, width } = element.getBoundingClientRect();
  addPuff(left + width / 2, top, width, color, strength);
  addPuff(left + width / 2, bottom, width, color, strength);
}

function addPuff(x, y, width, color, strength) {
  const radius = 26;
  smoke.puffs.push({ x, y, radius, halfWidth: Math.max(0, width / 2 - radius), strength, color });
}

// To be called again and again while something is being uploaded
function feedSmoke() {
  smoke.uploadEnd = performance.now() + 2500; // To see it also if the upload is quick
}

////////////////////////////////////////
// Events

function wakeSmoke() {
  smoke.lastInput = performance.now();
  if (smoke.simulation && smoke.request === null) updateSmoke();
}

function listenForSmoke() {
  const onMove = ({ clientX, clientY }) => {
    smoke.pointer = { x: clientX, y: clientY };
    wakeSmoke();
  };
  const forget = () => (smoke.pointer = smoke.lastPointer = null);

  window.addEventListener("pointermove", onMove, { passive: true });
  window.addEventListener(
    "pointerdown",
    (event) => {
      if (event.pointerType !== "mouse") forget(); // It's not a movement from the last point
      onMove(event);
    },
    { passive: true }
  );
  window.addEventListener("pointercancel", forget);
  document.documentElement.addEventListener("pointerleave", forget);
  window.addEventListener("keydown", wakeSmoke);

  // Files dragged over the page, and then dropped. In the capture phase, because the elements
  // that receive them stop the events
  window.addEventListener(
    "dragover",
    (event) => {
      onMove(event);
      smoke.pullEnd = performance.now() + 200;
    },
    { capture: true }
  );
  window.addEventListener(
    "drop",
    ({ clientX, clientY }) => {
      if (smoke.request === null) return;
      smoke.pullEnd = performance.now() + 900; // To see the vortex also after a quick drop
      addPuff(clientX, clientY, 120, "purple", 2);
    },
    { capture: true }
  );

  // The lists drag the air with them
  let lastScroll = { element: null, top: 0 };
  document.addEventListener(
    "scroll",
    ({ target }) => {
      const top = target.scrollTop ?? 0;
      if (lastScroll.element === target) {
        const wind = smoke.wind + (top - lastScroll.top) * 0.012;
        smoke.wind = Math.max(-4, Math.min(4, wind));
        wakeSmoke();
      }
      lastScroll = { element: target, top };
    },
    { capture: true, passive: true }
  );

  document.addEventListener("visibilitychange", updateSmoke);
  window.matchMedia?.("(prefers-reduced-motion: reduce)").addEventListener?.("change", updateSmoke);

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeSmoke();
      wakeSmoke();
    }, 150);
  });

  // Only some browsers have it
  navigator.getBattery?.().then((battery) => {
    const update = () => {
      smoke.isBatteryLow = !battery.charging && battery.level <= 0.2;
      updateSmoke();
    };
    battery.addEventListener("levelchange", update);
    battery.addEventListener("chargingchange", update);
    update();
  }, () => {});
}
