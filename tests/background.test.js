"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "src", "background.js"), "utf8");

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail("expected background operation did not start");
}

test("focus returning during tab creation does not leave a parked tab", async () => {
  const created = deferred();
  const state = { parked: null, activeTab: 1, removed: [] };
  let onFocusChanged;
  let timer;
  let createStarted = false;
  const storage = {
    get: async (defaults) => ({ ...defaults, appSwitch: true, parked: state.parked }),
    set: async ({ parked }) => { state.parked = parked; },
  };
  const browser = {
    runtime: { getURL: (name) => `moz-extension://test/${name}` },
    storage: {
      session: storage,
      local: storage,
      onChanged: { addListener() {} },
    },
    windows: {
      WINDOW_ID_NONE: -1,
      getLastFocused: async () => ({ id: 7, focused: false }),
      onFocusChanged: { addListener(listener) { onFocusChanged = listener; } },
    },
    tabs: {
      query: async () => [{
        id: state.activeTab,
        index: 0,
        url: state.activeTab === 1
          ? "https://meet.google.com/abc-defg-hij"
          : "moz-extension://test/src/parked.html",
      }],
      sendMessage: async () => ({ enabled: true, hasSource: true }),
      create: async () => {
        createStarted = true;
        const tab = await created.promise;
        state.activeTab = tab.id;
        return tab;
      },
      update: async (id) => { state.activeTab = id; },
      remove: async (id) => { state.removed.push(id); },
      onRemoved: { addListener() {} },
      onUpdated: { addListener() {} },
    },
    commands: { onCommand: { addListener() {} } },
  };
  const context = vm.createContext({
    browser,
    setTimeout: (callback) => { timer = callback; return 1; },
    clearTimeout: () => { timer = null; },
  });
  vm.runInContext(source, context, { filename: "background.js" });

  onFocusChanged(-1);
  timer();
  await waitFor(() => createStarted);
  onFocusChanged(7);
  created.resolve({ id: 2 });
  await waitFor(() => state.removed.length === 1);

  assert.deepEqual(state.removed, [2]);
  assert.equal(state.activeTab, 1);
  assert.equal(state.parked, null);
});

test("focus returning while checking Meet status aborts before creating a tab", async () => {
  const statusReply = deferred();
  const state = { parked: null, created: 0 };
  let onFocusChanged;
  let timer;
  let statusStarted = false;
  const storage = {
    get: async (defaults) => ({ ...defaults, appSwitch: true, parked: state.parked }),
    set: async ({ parked }) => { state.parked = parked; },
  };
  const browser = {
    runtime: { getURL: (name) => `moz-extension://test/${name}`, onMessage: { addListener() {} } },
    storage: {
      session: storage,
      local: storage,
      onChanged: { addListener() {} },
    },
    windows: {
      WINDOW_ID_NONE: -1,
      getLastFocused: async () => ({ id: 7, focused: false }),
      onFocusChanged: { addListener(listener) { onFocusChanged = listener; } },
    },
    tabs: {
      query: async () => [{ id: 1, index: 0, url: "https://meet.google.com/abc-defg-hij" }],
      sendMessage: async () => {
        statusStarted = true;
        return statusReply.promise;
      },
      create: async () => {
        state.created += 1;
        return { id: 2 };
      },
      update: async () => {},
      remove: async () => {},
      onRemoved: { addListener() {} },
      onUpdated: { addListener() {} },
      onActivated: { addListener() {} },
    },
    commands: { onCommand: { addListener() {} } },
  };
  const context = vm.createContext({
    browser,
    setTimeout: (callback) => { timer = callback; return 1; },
    clearTimeout: () => { timer = null; },
  });
  vm.runInContext(source, context, { filename: "background.js" });

  onFocusChanged(-1);
  timer();
  await waitFor(() => statusStarted);
  onFocusChanged(7);
  statusReply.resolve({ enabled: true, hasSource: true });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(state.created, 0);
  assert.equal(state.parked, null);
});

test("stale parked state is cleared and activating the Meet tab unparks", async () => {
  const state = {
    parked: { parkTabId: 99, meetTabId: 1, windowId: 7 },
    liveTabs: new Set([1]),
    removed: [],
    activeTab: 1,
  };
  let onFocusChanged;
  let onActivated;
  let onMessage;
  let timer;
  const storage = {
    get: async (defaults) => ({ ...defaults, appSwitch: true, parked: state.parked }),
    set: async ({ parked }) => { state.parked = parked; },
  };
  const browser = {
    runtime: {
      getURL: (name) => `moz-extension://test/${name}`,
      onMessage: { addListener(listener) { onMessage = listener; } },
    },
    storage: {
      session: storage,
      local: storage,
      onChanged: { addListener() {} },
    },
    windows: {
      WINDOW_ID_NONE: -1,
      getLastFocused: async () => ({ id: 7, focused: false }),
      onFocusChanged: { addListener(listener) { onFocusChanged = listener; } },
    },
    tabs: {
      get: async (id) => {
        if (!state.liveTabs.has(id)) throw new Error("No tab");
        return { id };
      },
      query: async () => [{
        id: state.activeTab,
        index: 0,
        url: state.activeTab === 1
          ? "https://meet.google.com/abc-defg-hij"
          : "moz-extension://test/src/parked.html",
      }],
      sendMessage: async () => ({ enabled: true, hasSource: true }),
      create: async () => {
        state.liveTabs.add(2);
        state.activeTab = 2;
        return { id: 2 };
      },
      update: async (id) => { state.activeTab = id; },
      remove: async (id) => {
        state.liveTabs.delete(id);
        state.removed.push(id);
      },
      onRemoved: { addListener() {} },
      onUpdated: { addListener() {} },
      onActivated: { addListener(listener) { onActivated = listener; } },
    },
    commands: { onCommand: { addListener() {} } },
  };
  const context = vm.createContext({
    browser,
    setTimeout: (callback) => { timer = callback; return 1; },
    clearTimeout: () => { timer = null; },
  });
  vm.runInContext(source, context, { filename: "background.js" });

  // Stale tab 99 does not exist, so park() recovers and creates tab 2.
  onFocusChanged(-1);
  timer();
  await waitFor(() => state.parked?.parkTabId === 2);
  assert.equal(state.parked.parkTabId, 2);

  // Clicking the Meet tab directly cleans up the parked placeholder.
  state.activeTab = 1;
  await onActivated({ tabId: 1 });
  assert.deepEqual(state.removed, [2]);
  assert.equal(state.parked, null);

  // Manual unpark message also returns to the meeting.
  onFocusChanged(-1);
  timer();
  await waitFor(() => state.parked?.parkTabId === 2);
  await onMessage({ type: "meet-popout:unpark" });
  assert.equal(state.activeTab, 1);
  assert.equal(state.parked, null);
});
