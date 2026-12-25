"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function element(tagName = "div") {
  const attrs = new Map();
  const styles = new Map();
  const listeners = new Map();
  return {
    tagName: tagName.toUpperCase(),
    children: [],
    dataset: {},
    disabled: false,
    styles,
    style: {
      setProperty(name, value) { styles.set(name, value); },
      getPropertyValue(name) { return styles.get(name) || ""; },
    },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    hasAttribute(name) { return attrs.has(name); },
    addEventListener(name, cb) {
      const list = listeners.get(name) || [];
      list.push(cb);
      listeners.set(name, list);
    },
    dispatch(name, event = {}) {
      for (const cb of listeners.get(name) || []) cb({ preventDefault() {}, ...event });
    },
    contains(node) {
      return node === this || this.children.some((child) => child.contains?.(node));
    },
    appendChild(child) { this.children.push(child); return child; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    remove() {},
  };
}

test("a controls UI error keeps a video-only popout open", async () => {
  const pageListeners = {};
  const windowListeners = {};
  let onMessage;
  let closed = 0;
  let pipReady = false;
  const pipDocument = {
    documentElement: element("html"),
    body: element("body"),
    createElement: (tag) => element(tag),
    createElementNS: () => { throw Error("Meet blocked an icon"); },
  };
  const pipWindow = {
    document: pipDocument,
    closed: false,
    setTimeout() {},
    addEventListener(name) { if (name === "pagehide") pipReady = true; },
    close() { closed += 1; this.closed = true; },
  };
  const window = {
    documentPictureInPicture: { requestWindow: async () => pipWindow },
    addEventListener(name, callback) { windowListeners[name] = callback; },
  };
  window.top = window;
  const document = {
    visibilityState: "visible",
    querySelectorAll: () => [],
    addEventListener(name, callback) { pageListeners[name] = callback; },
  };
  const browser = {
    storage: {
      local: { get: async (defaults) => defaults },
      onChanged: { addListener() {} },
    },
    runtime: { onMessage: { addListener(callback) { onMessage = callback; } } },
  };
  const context = vm.createContext({
    browser, document, window,
    globalThis: {
      MeetPopoutMuteState: {},
      MeetPopoutParticipantTiles: { collect: () => [] },
    },
    console: { warn() {}, error() {}, log() {} },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
  });
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "..", "src", "content.js"), "utf8"),
    context,
    { filename: "content.js" }
  );
  await Promise.resolve();
  await onMessage({ type: "meet-popout:open-docpip" });
  pageListeners.click();
  for (let attempt = 0; !pipReady && attempt < 10; attempt += 1) await Promise.resolve();

  assert.equal(pipReady, true);
  assert.equal(closed, 0);
  assert.equal(pipDocument.body.children.length, 1);
  assert.equal(pipDocument.body.children[0].textContent, "Waiting for a Meet video");

  // A pagehide from the opener is not an instruction to close a newly opened
  // Document PiP window; Firefox manages its lifetime on real navigation.
  windowListeners.pagehide();
  assert.equal(closed, 0);
});

test("Doc PiP immediately populates gallery, button states, hover colors, and bar auto-hide", async () => {
  const pageListeners = {};
  let onMessage;
  let pipReady = false;
  const pipTimers = new Map();
  let nextTimerId = 1;

  const pipDocument = {
    title: "",
    documentElement: element("html"),
    body: element("body"),
    createElement: (tag) => {
      const el = element(tag);
      if (tag === "video") {
        el.paused = false;
        el.play = () => Promise.resolve();
      }
      return el;
    },
    createElementNS: (_ns, tag) => element(tag),
  };
  const pipWindow = {
    document: pipDocument,
    closed: false,
    setTimeout(cb) {
      const id = nextTimerId++;
      pipTimers.set(id, cb);
      return id;
    },
    clearTimeout(id) {
      pipTimers.delete(id);
    },
    addEventListener(name) { if (name === "pagehide") pipReady = true; },
    close() { this.closed = true; },
  };

  const micBtn = {
    matches: () => true,
    getAttribute: (k) => k === "aria-label" ? "Turn on microphone" : k === "data-is-muted" ? "true" : null,
    hasAttribute: (k) => k === "data-is-muted",
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: () => null,
  };
  const camBtn = {
    matches: () => true,
    getAttribute: (k) => k === "aria-label" ? "Turn off camera" : k === "data-is-muted" ? "false" : null,
    hasAttribute: (k) => k === "data-is-muted",
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: () => null,
  };

  const screenTrack = { id: "scr-1", enabled: true, readyState: "live", label: "Screen 1" };
  const collected = [
    { id: "p1", name: "Presenter", photo: null, track: screenTrack, video: {}, self: false, screen: true, area: 1000 },
    { id: "p2", name: "Alex", photo: null, track: null, video: null, self: false, screen: false, area: 400 },
    { id: "p3", name: "Pat", photo: null, track: null, video: null, self: false, screen: false, area: 400 },
    { id: "p4", name: "Lee", photo: null, track: null, video: null, self: false, screen: false, area: 400 },
    { id: "p5", name: "Kim", photo: null, track: null, video: null, self: false, screen: false, area: 400 },
  ];

  const window = {
    documentPictureInPicture: { requestWindow: async () => pipWindow },
    addEventListener() {},
  };
  window.top = window;
  const document = {
    title: "Weekly Standup - Google Meet",
    visibilityState: "visible",
    querySelectorAll: (selector) => {
      if (selector === "[data-is-muted]") return [micBtn, camBtn];
      return [];
    },
    addEventListener(name, callback) { pageListeners[name] = callback; },
  };
  const browser = {
    storage: {
      local: { get: async (defaults) => defaults },
      onChanged: { addListener() {} },
    },
    runtime: { onMessage: { addListener(callback) { onMessage = callback; } } },
  };
  class FakeMediaStream {
    constructor(tracks = []) { this._tracks = tracks; }
    getVideoTracks() { return this._tracks; }
  }
  const context = vm.createContext({
    browser, document, window,
    MediaStream: FakeMediaStream,
    globalThis: {
      MeetPopoutMuteState: {
        initialShadowMuted: (m) => (typeof m === "boolean" ? m : true),
        fromMeetState: () => ({ action: "none" }),
      },
      MeetPopoutParticipantTiles: {
        collect: () => collected,
        select: (items) => items.slice(0, 4),
      },
    },
    console: { warn() {}, error() {}, log() {} },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
  });
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "..", "src", "content.js"), "utf8"),
    context,
    { filename: "content.js" }
  );
  await Promise.resolve();
  await onMessage({ type: "meet-popout:open-docpip" });
  pageListeners.click();
  for (let attempt = 0; !pipReady && attempt < 10; attempt += 1) await Promise.resolve();

  // Title, gallery, overflow badge, and button states are populated immediately
  // without waiting for the 1s poll interval.
  assert.equal(pipDocument.title, "Weekly Standup - Google Meet");
  const [, gallery, overflow, , bar] = pipDocument.body.children;
  assert.equal(gallery.children.length, 4);
  assert.equal(gallery.styles.get("display"), "grid");
  assert.equal(overflow.textContent, "+1 more");
  assert.equal(overflow.styles.get("display"), "block");
  // Screen-share tile uses object-fit: contain so slides are not cropped.
  assert.equal(gallery.children[0].children[0].styles.get("object-fit"), "contain");

  const [galleryBtn, micPipBtn, camPipBtn, leaveBtn] = bar.children;
  // Mic is muted (red), camera is on (neutral), gallery is active (blue).
  assert.equal(micPipBtn.styles.get("background"), "#d93025");
  assert.equal(camPipBtn.styles.get("background"), "rgba(255,255,255,0.16)");
  assert.equal(galleryBtn.styles.get("background"), "#1a73e8");

  // Hovering and leaving Leave and Gallery buttons restores their exact colors.
  leaveBtn.dispatch("mouseenter");
  assert.equal(leaveBtn.styles.get("background"), "#e5544a");
  leaveBtn.dispatch("mouseleave");
  assert.equal(leaveBtn.styles.get("background"), "#d93025");

  galleryBtn.dispatch("mouseenter");
  assert.equal(galleryBtn.styles.get("background"), "#3384ec");
  galleryBtn.dispatch("mouseleave");
  assert.equal(galleryBtn.styles.get("background"), "#1a73e8");

  // Switching to stage view hides the +1 more overflow badge.
  galleryBtn.dispatch("click");
  assert.equal(gallery.styles.get("display"), "none");
  assert.equal(overflow.styles.get("display"), "none");

  // Hovering the body cancels the initial auto-hide timer so the bar stays visible.
  assert.equal(bar.styles.get("opacity"), "1");
  pipDocument.body.dispatch("mouseenter");
  assert.equal(pipTimers.size, 0);
  assert.equal(bar.styles.get("opacity"), "1");
  pipDocument.body.dispatch("mouseleave");
  assert.equal(bar.styles.get("opacity"), "0");
});

test("Doc PiP camera toggle updates button state via pipWindow timers while Meet tab is hidden", async () => {
  const pageListeners = {};
  let onMessage;
  let pipReady = false;
  let cameraMuted = false;
  let pipIntervalCount = 0;
  const pipTimeouts = [];
  let nextTimerId = 1;

  const pipDocument = {
    title: "",
    documentElement: element("html"),
    body: element("body"),
    createElement: (tag) => {
      const el = element(tag);
      if (tag === "video") {
        el.paused = false;
        el.play = () => Promise.resolve();
      }
      return el;
    },
    createElementNS: (_ns, tag) => element(tag),
  };
  const pipWindow = {
    document: pipDocument,
    closed: false,
    setTimeout(cb, delay) {
      const id = nextTimerId++;
      pipTimeouts.push({ id, cb, delay });
      return id;
    },
    clearTimeout(id) {
      const idx = pipTimeouts.findIndex((t) => t.id === id);
      if (idx >= 0) pipTimeouts.splice(idx, 1);
    },
    setInterval() {
      pipIntervalCount += 1;
      return pipIntervalCount;
    },
    clearInterval() {},
    addEventListener(name) { if (name === "pagehide") pipReady = true; },
    close() { this.closed = true; },
  };

  const camBtn = {
    matches: () => true,
    getAttribute: (k) => k === "aria-label" ? "Turn off camera" : k === "data-is-muted" ? String(cameraMuted) : null,
    hasAttribute: (k) => k === "data-is-muted",
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: () => null,
    click() {
      // Simulate Meet toggling camera asynchronously (> 150ms, e.g. getUserMedia).
    },
  };

  const window = {
    documentPictureInPicture: { requestWindow: async () => pipWindow },
    addEventListener() {},
  };
  window.top = window;
  const document = {
    title: "Meet",
    visibilityState: "hidden",
    querySelectorAll: (selector) => (selector === "[data-is-muted]" ? [camBtn] : []),
    addEventListener(name, callback) { pageListeners[name] = callback; },
  };
  const browser = {
    storage: {
      local: { get: async (defaults) => defaults },
      onChanged: { addListener() {} },
    },
    runtime: { onMessage: { addListener(callback) { onMessage = callback; } } },
  };
  const context = vm.createContext({
    browser, document, window,
    globalThis: {
      MeetPopoutMuteState: {},
      MeetPopoutParticipantTiles: { collect: () => [], select: () => [] },
    },
    console: { warn() {}, error() {}, log() {} },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
  });
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "..", "src", "content.js"), "utf8"),
    context,
    { filename: "content.js" }
  );
  await Promise.resolve();
  await onMessage({ type: "meet-popout:open-docpip" });
  pageListeners.click();
  for (let attempt = 0; !pipReady && attempt < 10; attempt += 1) await Promise.resolve();

  // Polling moved onto the visible pipWindow so background throttling cannot stall it.
  assert.equal(pipIntervalCount, 1);

  const bar = pipDocument.body.children[4];
  const camPipBtn = bar.children[2];
  assert.equal(camPipBtn.styles.get("background"), "rgba(255,255,255,0.16)");

  pipTimeouts.length = 0;
  camPipBtn.dispatch("click");
  // Simulate Meet finishing camera state change after the first 150ms check (at ~500ms).
  const firstCheck = pipTimeouts.find((t) => t.delay === 150);
  const secondCheck = pipTimeouts.find((t) => t.delay === 500);
  assert.ok(firstCheck && secondCheck);
  firstCheck.cb();
  assert.equal(camPipBtn.styles.get("background"), "rgba(255,255,255,0.16)");
  cameraMuted = true;
  secondCheck.cb();
  assert.equal(camPipBtn.styles.get("background"), "#d93025");
});
