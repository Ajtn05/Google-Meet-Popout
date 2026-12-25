"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const context = vm.createContext({ globalThis: {} });
vm.runInContext(
  fs.readFileSync(path.join(__dirname, "..", "src", "participant-tiles.js"), "utf8"),
  context,
  { filename: "participant-tiles.js" }
);
const tiles = context.globalThis.MeetPopoutParticipantTiles;

function node(doc, { id, width = 200, height = 140, video, photo, name } = {}) {
  const attrs = id ? { "data-participant-id": id } : {};
  const item = {
    ownerDocument: doc,
    getBoundingClientRect: () => ({ width, height, top: 0, left: 0, right: width, bottom: height }),
    getAttribute: (key) => attrs[key] || null,
    hasAttribute: (key) => key in attrs,
    querySelectorAll: (selector) => selector === "video" ? (video ? [video] : [])
      : selector === "img" ? (photo ? [photo] : []) : [],
    querySelector: () => name ? { textContent: name, hasAttribute: () => false } : null,
  };
  return item;
}

test("gallery discovers a live camera and a camera-off profile photo", () => {
  const doc = { defaultView: { innerWidth: 1000, innerHeight: 700 } };
  const track = { id: "camera-1", readyState: "live" };
  const video = node(doc, { width: 200, height: 140 });
  video.track = track;
  const photo = node(doc, { width: 64, height: 64 });
  photo.src = "https://lh3.googleusercontent.com/photo";
  photo.alt = "Robin";
  const cameraTile = node(doc, { id: "camera", video, name: "Alex" });
  const profileTile = node(doc, { id: "profile", photo });
  doc.querySelectorAll = (selector) => selector === "video"
    ? [video]
    : [cameraTile, profileTile];

  const found = tiles.collect(doc, {
    liveTrack: (element) => element.track || null,
    isSelf: () => false,
    isScreen: () => false,
    shadowAttribute: "data-meet-popout-shadow",
  });
  assert.equal(found.length, 2);
  assert.equal(found.find((item) => item.id === "profile").photo, photo.src);
  assert.equal(found.find((item) => item.id === "profile").name, "Robin");
  assert.deepEqual(Array.from(tiles.select(found, video), (item) => item.id), ["camera", "profile"]);
});

test("gallery limits the view to four tiles with the selected stage first", () => {
  const all = Array.from({ length: 6 }, (_, index) => ({
    id: `person-${index}`,
    video: { index },
    track: { id: index },
    area: 100,
    self: false,
    screen: false,
  }));
  const selected = tiles.select(all, all[5].video);
  assert.equal(selected.length, 4);
  assert.equal(selected[0].id, "person-5");
});

test("gallery keeps a named camera-off tile and deduplicates a repeated stream", () => {
  const doc = { defaultView: { innerWidth: 1000, innerHeight: 700 } };
  const track = { id: "shared", readyState: "live" };
  const firstVideo = node(doc, { width: 200, height: 140 });
  const secondVideo = node(doc, { width: 100, height: 90 });
  firstVideo.track = track;
  secondVideo.track = track;
  const large = node(doc, { id: "large", width: 400, height: 250, video: firstVideo });
  const small = node(doc, { id: "small", width: 120, height: 90, video: secondVideo });
  const cameraOff = node(doc, { id: "off", name: "Taylor" });
  doc.querySelectorAll = (selector) => selector === "video"
    ? [firstVideo, secondVideo]
    : [large, small, cameraOff];
  const found = tiles.collect(doc, {
    liveTrack: (element) => element.track || null,
    isSelf: () => false,
    isScreen: () => false,
    shadowAttribute: "data-meet-popout-shadow",
  });
  assert.deepEqual(Array.from(found, (item) => item.id), ["large", "off"]);
  assert.equal(found[1].name, "Taylor");
  assert.equal(found[1].photo, null);
});

test("gallery recognizes an initials-only participant tile", () => {
  const doc = { defaultView: { innerWidth: 1000, innerHeight: 700 } };
  const initialTile = node(doc, { id: "initials" });
  const name = node(doc, { width: 80, height: 20 });
  name.textContent = "Morgan";
  name.closest = () => null;
  name.getBoundingClientRect = () => ({
    width: 80, height: 20, top: 110, left: 0, right: 80, bottom: 130,
  });
  initialTile.querySelectorAll = (selector) => selector === "span" ? [name] : [];
  doc.querySelectorAll = (selector) => selector === "video" ? [] : [initialTile];
  const found = tiles.collect(doc, {
    liveTrack: () => null,
    isSelf: () => false,
    isScreen: () => false,
    shadowAttribute: "data-meet-popout-shadow",
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].name, "Morgan");
  assert.equal(found[0].photo, null);
});

test("gallery deduplicates nested allocation-index and participant-id wrappers for camera-off tiles", () => {
  const doc = { defaultView: { innerWidth: 1000, innerHeight: 700 } };
  const photo = node(doc, { width: 64, height: 64 });
  photo.src = "https://lh3.googleusercontent.com/avatar";
  photo.alt = "Jordan";
  const inner = node(doc, { id: "spaces/1/devices/2", photo, name: "Jordan" });
  inner.contains = (other) => other === inner;
  const outer = {
    ownerDocument: doc,
    getBoundingClientRect: () => ({ width: 220, height: 150, top: 0, left: 0, right: 220, bottom: 150 }),
    getAttribute: (key) => (key === "data-allocation-index" ? "0" : null),
    hasAttribute: (key) => key === "data-allocation-index",
    contains: (other) => other === outer || other === inner,
    querySelectorAll: (selector) => (selector === "img" ? [photo] : []),
    querySelector: () => ({ textContent: "Jordan", hasAttribute: () => false }),
  };
  doc.querySelectorAll = (selector) => (selector === "video" ? [] : [outer, inner]);

  const found = tiles.collect(doc, {
    liveTrack: () => null,
    isSelf: () => false,
    isScreen: () => false,
    shadowAttribute: "data-meet-popout-shadow",
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].id, "spaces/1/devices/2");
  assert.equal(found[0].name, "Jordan");
});

test("gallery skips hidden or paused videos and ignores aria-hidden icon spans", () => {
  const doc = {
    defaultView: {
      innerWidth: 1000,
      innerHeight: 700,
      getComputedStyle: (el) => el.computedStyle || { display: "block", visibility: "visible", opacity: "1" },
    },
  };
  const hiddenVideo = node(doc, { width: 200, height: 140 });
  hiddenVideo.track = { id: "cam-hidden", readyState: "live" };
  hiddenVideo.computedStyle = { display: "block", visibility: "hidden", opacity: "1" };

  const photo = node(doc, { width: 64, height: 64 });
  photo.src = "https://lh3.googleusercontent.com/sam";
  photo.alt = "Sam";

  const iconSpan = node(doc, { width: 20, height: 20 });
  iconSpan.textContent = "mic_off";
  iconSpan.getAttribute = (key) => (key === "aria-hidden" ? "true" : null);
  iconSpan.closest = () => null;
  iconSpan.getBoundingClientRect = () => ({ width: 20, height: 20, top: 110, left: 0, right: 20, bottom: 130 });

  const tile = node(doc, { id: "p-sam", video: hiddenVideo, photo });
  tile.querySelector = () => ({ textContent: "   ", hasAttribute: () => false, getAttribute: () => null });
  tile.querySelectorAll = (selector) =>
    selector === "video" ? [hiddenVideo]
      : selector === "img" ? [photo]
        : selector === "span" ? [iconSpan] : [];

  doc.querySelectorAll = (selector) => (selector === "video" ? [hiddenVideo] : [tile]);

  const found = tiles.collect(doc, {
    liveTrack: (el) => el.track || null,
    isSelf: () => false,
    isScreen: () => false,
    shadowAttribute: "data-meet-popout-shadow",
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].track, null);
  assert.equal(found[0].photo, photo.src);
  assert.equal(found[0].name, "Sam");
});

test("gallery deduplicates repeated self-name text and duplicate self tiles", () => {
  const doc = { defaultView: { innerWidth: 1000, innerHeight: 700 } };
  const selfTrack = { id: "self-cam", readyState: "live" };
  const selfVideo = node(doc, { width: 200, height: 140 });
  selfVideo.track = selfTrack;

  const mainSelf = node(doc, { id: "self-grid", width: 400, height: 260, video: selfVideo });
  mainSelf.querySelector = () => ({
    textContent: "Aldrin NellasAldrin Nellas",
    hasAttribute: (k) => k === "data-self-name",
    getAttribute: (k) => (k === "data-self-name" ? "You" : null),
  });

  const cornerSelf = node(doc, { id: "self-corner", width: 160, height: 100 });
  cornerSelf.querySelector = () => ({
    textContent: "Aldrin Nellas Aldrin Nellas",
    hasAttribute: (k) => k === "data-self-name",
    getAttribute: (k) => (k === "data-self-name" ? "You" : null),
  });

  const lulu = node(doc, { id: "other", name: "Lulu" });

  doc.querySelectorAll = (selector) => (selector === "video" ? [selfVideo] : [mainSelf, cornerSelf, lulu]);

  const found = tiles.collect(doc, {
    liveTrack: (el) => el.track || null,
    isSelf: (el) => el === selfVideo,
    isScreen: () => false,
    shadowAttribute: "data-meet-popout-shadow",
  });
  assert.equal(found.length, 2);
  assert.equal(found.find((item) => item.self).name, "Aldrin Nellas");
  assert.equal(found.find((item) => item.id === "other").name, "Lulu");
});
