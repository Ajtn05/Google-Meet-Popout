"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("hidden Meet tabs keep checking video sources and disabling stops the checks", async () => {
  const listeners = {};
  let onStorageChanged;
  let started = 0;
  let stopped = 0;
  const document = {
    visibilityState: "visible",
    querySelectorAll: () => [],
    addEventListener: (name, callback) => { listeners[name] = callback; },
  };
  const window = {
    addEventListener: (name, callback) => { listeners[`window:${name}`] = callback; },
  };
  window.top = window;
  const browser = {
    storage: {
      local: { get: async (defaults) => defaults },
      onChanged: { addListener: (callback) => { onStorageChanged = callback; } },
    },
    runtime: { onMessage: { addListener() {} } },
  };
  const context = vm.createContext({
    browser,
    document,
    window,
    globalThis: { MeetPopoutMuteState: {} },
    setInterval: () => { started += 1; return started; },
    clearInterval: () => { stopped += 1; },
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "content.js"), "utf8");
  vm.runInContext(source, context, { filename: "content.js" });
  await Promise.resolve();

  assert.equal(started, 1);
  document.visibilityState = "hidden";
  listeners.visibilitychange();
  assert.equal(stopped, 0);

  onStorageChanged({ enabled: { newValue: false } }, "local");
  assert.equal(stopped, 1);
  onStorageChanged({ enabled: { newValue: true } }, "local");
  assert.equal(started, 2);
});

test("control matching skips settings buttons and clicks inner button inside data-is-muted wrapper", async () => {
  let onMessage;
  let settingsClicked = 0;
  let micClicked = 0;
  let camSettingsClicked = 0;
  let camClicked = 0;

  const audioSettingsBtn = {
    matches: () => true,
    getAttribute: (k) => (k === "aria-label" ? "Microphone settings" : null),
    hasAttribute: () => false,
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: () => null,
    click() { settingsClicked += 1; },
  };
  const realMicBtn = {
    matches: () => true,
    getAttribute: (k) => (k === "aria-label" ? "Turn off microphone (ctrl + d)" : null),
    hasAttribute: () => false,
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: () => null,
    click() { micClicked += 1; },
  };
  const micWrapper = {
    matches: () => false,
    getAttribute: (k) => (k === "data-is-muted" ? "false" : null),
    hasAttribute: (k) => k === "data-is-muted",
    querySelectorAll: (sel) => (sel.includes("button") ? [realMicBtn] : [realMicBtn]),
    querySelector: () => null,
    closest: () => null,
    click() { assert.fail("wrapper div should not be clicked when inner button exists"); },
  };
  const videoSettingsBtn = {
    matches: () => true,
    getAttribute: (k) => (k === "aria-label" ? "Video settings" : null),
    hasAttribute: () => false,
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: () => null,
    click() { camSettingsClicked += 1; },
  };
  const realCamBtn = {
    matches: () => true,
    getAttribute: (k) => (k === "aria-label" ? "Turn off camera (ctrl + e)" : null),
    hasAttribute: () => false,
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: () => null,
    click() { camClicked += 1; },
  };

  const document = {
    visibilityState: "visible",
    querySelectorAll: (selector) => {
      if (selector === "[data-is-muted]") return [micWrapper];
      if (selector.includes("button[aria-label]")) {
        return [audioSettingsBtn, videoSettingsBtn, realCamBtn];
      }
      return [];
    },
    addEventListener() {},
  };
  const window = { addEventListener() {} };
  window.top = window;
  const browser = {
    storage: {
      local: { get: async (defaults) => defaults },
      onChanged: { addListener() {} },
    },
    runtime: { onMessage: { addListener(cb) { onMessage = cb; } } },
  };
  const context = vm.createContext({
    browser,
    document,
    window,
    globalThis: { MeetPopoutMuteState: {} },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
  });
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "content.js"), "utf8");
  vm.runInContext(source, context, { filename: "content.js" });
  await Promise.resolve();

  const micResult = await onMessage({ type: "meet-popout:control", control: "mic" });
  const camResult = await onMessage({ type: "meet-popout:control", control: "camera" });

  assert.equal(micResult.ok, true);
  assert.equal(micClicked, 1);
  assert.equal(settingsClicked, 0);
  assert.equal(camResult.ok, true);
  assert.equal(camClicked, 1);
  assert.equal(camSettingsClicked, 0);
});

test("shadow retries play after autoplay rejection and ignores initial volumechange", async () => {
  let pollFn;
  let micToggled = 0;
  let playAttempts = 0;
  let meetMuted = null; // Unknown when shadow is first created, then becomes false.
  let shadowEl = null;

  const videoTrack = { id: "v1", enabled: true, readyState: "live", label: "Webcam" };
  const meetVideo = {
    paused: false,
    ended: false,
    readyState: 4,
    srcObject: { getVideoTracks: () => [videoTrack] },
    hasAttribute: () => false,
    getBoundingClientRect: () => ({ width: 320, height: 240, top: 0, left: 0, right: 320, bottom: 240 }),
  };
  const micBtn = {
    matches: () => true,
    getAttribute: (k) => {
      if (k === "aria-label") return "Turn off microphone";
      if (k === "data-is-muted") return meetMuted === null ? null : String(meetMuted);
      return null;
    },
    hasAttribute: (k) => k === "data-is-muted" && meetMuted !== null,
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: () => null,
    click() { micToggled += 1; },
  };

  const listeners = new Map();
  const document = {
    visibilityState: "visible",
    body: {
      appendChild(el) { el.isConnected = true; return el; },
    },
    createElement(tag) {
      if (tag !== "video") return { style: { setProperty() {} }, setAttribute() {}, addEventListener() {}, remove() {} };
      shadowEl = {
        paused: true,
        ended: false,
        readyState: 4,
        isConnected: false,
        muted: false,
        style: {},
        setAttribute() {},
        hasAttribute: () => true,
        addEventListener(name, cb) { listeners.set(name, cb); },
        play() {
          playAttempts += 1;
          if (playAttempts === 1) return Promise.reject(new Error("Autoplay blocked"));
          this.paused = false;
          return Promise.resolve();
        },
        remove() { this.isConnected = false; },
      };
      return shadowEl;
    },
    querySelectorAll: (sel) => {
      if (sel === "video") return [meetVideo];
      if (sel === "[data-is-muted]") return meetMuted === null ? [] : [micBtn];
      return [];
    },
    addEventListener() {},
  };

  class FakeAudioContext {
    constructor() { this.state = "suspended"; }
    createMediaStreamDestination() {
      return { stream: { getAudioTracks: () => [{ id: "a1", readyState: "live" }] } };
    }
    createOscillator() { return { connect: (n) => n, start() {} }; }
    createGain() { return { gain: { value: 1 }, connect: (n) => n }; }
    resume() { this.state = "running"; return Promise.resolve(); }
    close() { this.state = "closed"; return Promise.resolve(); }
  }
  class FakeMediaStream {
    constructor(tracks = []) { this._tracks = [...tracks]; }
    getVideoTracks() { return this._tracks.filter((t) => t.id.startsWith("v")); }
    addTrack(t) { this._tracks.push(t); }
    removeTrack(t) { this._tracks = this._tracks.filter((x) => x !== t); }
  }

  const window = {
    AudioContext: FakeAudioContext,
    addEventListener() {},
  };
  window.top = window;

  const muteContext = vm.createContext({ globalThis: {} });
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "..", "src", "mute-state.js"), "utf8"),
    muteContext,
    { filename: "mute-state.js" }
  );

  const browser = {
    storage: {
      local: { get: async (defaults) => defaults },
      onChanged: { addListener() {} },
    },
    runtime: { onMessage: { addListener() {} } },
  };
  const context = vm.createContext({
    browser,
    document,
    window,
    innerWidth: 1000,
    innerHeight: 700,
    MediaStream: FakeMediaStream,
    globalThis: { MeetPopoutMuteState: muteContext.globalThis.MeetPopoutMuteState },
    setInterval: (fn) => { pollFn = fn; return 1; },
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
  });
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "content.js"), "utf8");
  vm.runInContext(source, context, { filename: "content.js" });
  await Promise.resolve();
  await Promise.resolve();

  // First play() was rejected, shadow is still paused and initialized muted=true.
  assert.equal(playAttempts, 1);
  assert.equal(shadowEl.paused, true);

  // Meet now reports mic is live (unmuted), and the async initial volumechange fires.
  meetMuted = false;
  listeners.get("volumechange")();
  assert.equal(micToggled, 0);

  // Next poll tick retries play() even though videoTrack has not changed!
  pollFn();
  await Promise.resolve();
  assert.equal(playAttempts, 2);
  assert.equal(shadowEl.paused, false);
});

test("releaseFocus does not steal focus from a newly focused element", async () => {
  const listeners = {};
  let oldFocused = 0;
  let newFocused = 0;

  const oldEl = { isConnected: true, focus() { oldFocused += 1; } };
  const chatInput = {
    isConnected: true,
    hasAttribute: () => false,
    focus() { newFocused += 1; },
  };
  const videoTrack = { id: "v1", enabled: true, readyState: "live", label: "Cam" };
  const meetVideo = {
    paused: false,
    ended: false,
    readyState: 4,
    srcObject: { getVideoTracks: () => [videoTrack] },
    hasAttribute: () => false,
    getBoundingClientRect: () => ({ width: 320, height: 240, top: 0, left: 0, right: 320, bottom: 240 }),
    focus() { document.activeElement = meetVideo; },
    removeAttribute() {},
  };
  const document = {
    visibilityState: "visible",
    activeElement: oldEl,
    body: { appendChild() {} },
    querySelectorAll: (sel) => (sel === "video" ? [meetVideo] : []),
    addEventListener(name, cb) { listeners[name] = cb; },
  };
  const window = {
    addEventListener(name, cb) { listeners[`window:${name}`] = cb; },
  };
  window.top = window;
  const browser = {
    storage: {
      local: { get: async (defaults) => defaults },
      onChanged: { addListener() {} },
    },
    runtime: { onMessage: { addListener() {} } },
  };
  const context = vm.createContext({
    browser,
    document,
    window,
    innerWidth: 1000,
    innerHeight: 700,
    globalThis: { MeetPopoutMuteState: {} },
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

  // Tab hides -> borrows focus from oldEl to meetVideo.
  document.visibilityState = "hidden";
  listeners.visibilitychange();
  assert.equal(document.activeElement, meetVideo);

  // User returns and has already focused chatInput.
  document.activeElement = chatInput;
  document.visibilityState = "visible";
  listeners.visibilitychange();
  assert.equal(oldFocused, 0);
  assert.equal(newFocused, 0);
  assert.equal(document.activeElement, chatInput);
});

test("aria-hidden on Meet videos and modal-backgrounded controls does not hide video source or Pop out button", async () => {
  let onMessage;
  const appended = [];
  const videoTrack = { id: "v1", enabled: true, readyState: "live", label: "Camera" };
  const meetVideo = {
    paused: false,
    ended: false,
    readyState: 4,
    srcObject: { getVideoTracks: () => [videoTrack] },
    hasAttribute: () => false,
    getAttribute: (k) => (k === "aria-hidden" ? "true" : null),
    getBoundingClientRect: () => ({ width: 320, height: 240, top: 0, left: 0, right: 320, bottom: 240 }),
  };
  const leaveBtn = {
    matches: () => true,
    getAttribute: (k) => (k === "aria-label" ? "Leave call" : null),
    hasAttribute: () => false,
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: (sel) => (sel.includes("aria-hidden") ? {} : null),
  };

  function makeEl(tag) {
    const attrs = new Map();
    return {
      tagName: tag.toUpperCase(),
      isConnected: false,
      style: { setProperty() {} },
      setAttribute(k, v) { attrs.set(k, v); },
      getAttribute(k) { return attrs.get(k) || null; },
      hasAttribute(k) { return attrs.has(k); },
      addEventListener() {},
      appendChild() {},
      replaceChildren() {},
      remove() { this.isConnected = false; },
    };
  }

  const document = {
    visibilityState: "visible",
    body: {
      appendChild(el) {
        el.isConnected = true;
        appended.push(el);
        return el;
      },
    },
    createElement: (tag) => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    querySelectorAll: (sel) => {
      if (sel === "video") return [meetVideo];
      if (sel.includes("button[aria-label]")) return [leaveBtn];
      return [];
    },
    addEventListener() {},
  };
  const window = {
    documentPictureInPicture: { requestWindow: async () => ({}) },
    addEventListener() {},
  };
  window.top = window;
  const browser = {
    storage: {
      local: { get: async (defaults) => defaults },
      onChanged: { addListener() {} },
    },
    runtime: { onMessage: { addListener(cb) { onMessage = cb; } } },
  };
  const context = vm.createContext({
    browser,
    document,
    window,
    innerWidth: 1000,
    innerHeight: 700,
    globalThis: { MeetPopoutMuteState: {} },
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

  const status = await onMessage({ type: "meet-popout:status" });
  assert.equal(status.hasSource, true);
  assert.equal(status.controls.leave, true);
  assert.equal(appended.some((el) => el.tagName === "BUTTON"), true);
});
