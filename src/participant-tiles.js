"use strict";

/** Discover Meet's visible participant tiles without depending on CSS classes. */
(() => {
  const ROOT_SELECTOR = "[data-participant-id], [data-allocation-index]";

  function visible(element, minSize = 32) {
    const rect = element.getBoundingClientRect?.();
    if (!rect || rect.width < minSize || rect.height < minSize) return false;
    const view = element.ownerDocument?.defaultView;
    if (!view) return false;
    if (typeof view.getComputedStyle === "function") {
      try {
        const style = view.getComputedStyle(element);
        if (style && (style.display === "none" || style.visibility === "hidden")) {
          return false;
        }
      } catch {}
    }
    return rect.bottom > 0 && rect.right > 0 &&
      rect.top < view.innerHeight && rect.left < view.innerWidth;
  }

  function playingVideo(video) {
    if (video.paused || video.ended) return false;
    if (typeof video.readyState === "number" && video.readyState < 2) return false;
    return true;
  }

  function photoIn(root) {
    let best = null;
    let bestArea = 0;
    for (const img of root.querySelectorAll("img")) {
      if (!visible(img, 32)) continue;
      const src = img.currentSrc || img.src;
      if (!src || !/^(https:|data:image\/|blob:)/i.test(src)) continue;
      const rect = img.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (area > bestArea) {
        best = img;
        bestArea = area;
      }
    }
    return best;
  }

  function nameNodeIn(root) {
    const marked = root.querySelector("[data-self-name], [data-participant-name]");
    if (marked) return marked;
    // Meet sometimes renders an initial instead of an <img>. The name label
    // is usually a span near the bottom of that participant tile.
    const tileBottom = root.getBoundingClientRect().bottom;
    return [...root.querySelectorAll("span")].find((span) => {
      const value = span.textContent?.trim();
      if (!value || value.length < 2 || value.length > 60 || !visible(span, 1)) return false;
      if (span.getAttribute?.("aria-hidden") === "true" && /^[a-z0-9_]+$/.test(value)) {
        return false;
      }
      if (span.closest?.("button, [role='button']")) return false;
      return Math.abs(tileBottom - span.getBoundingClientRect().bottom) < 50;
    }) || null;
  }

  function dedupeText(raw) {
    let text = (raw || "").trim().replace(/\s+/g, " ");
    // Meet often renders the participant name twice inside [data-self-name]
    // (visible label + tooltip/measurement span), producing "NameName" or
    // "Name Name" in textContent. Case-sensitive matching avoids altering
    // real names like "Lulu" or "Jojo".
    while (text.length >= 4) {
      const match = text.match(/^(.{2,}?)\s*\1$/);
      if (!match) break;
      text = match[1].trim();
    }
    return text;
  }

  function nameIn(root, photo, nameNode) {
    const candidates = [
      nameNode?.textContent,
      photo?.alt,
      root.getAttribute("aria-label"),
      nameNode?.getAttribute?.("data-participant-name"),
      nameNode?.getAttribute?.("data-self-name"),
    ];
    const raw = candidates.map((value) => dedupeText(value)).find(Boolean) || "";
    return raw.slice(0, 80) || "Participant";
  }

  function collect(doc, { liveTrack, isSelf, isScreen, shadowAttribute }) {
    const byId = new Map();
    const coveredVideos = new Set();
    const roots = [...doc.querySelectorAll(ROOT_SELECTOR)];
    const participantRoots = roots.filter((root) => root.hasAttribute?.("data-participant-id"));

    for (const root of roots) {
      if (!visible(root, 80)) continue;
      // Meet often wraps a [data-participant-id] tile inside a
      // [data-allocation-index] slot. Prefer the participant node so a
      // camera-off person is never listed twice under two different IDs.
      if (
        !root.hasAttribute?.("data-participant-id") &&
        participantRoots.some(
          (other) => other !== root && (root.contains?.(other) || other.contains?.(root))
        )
      ) {
        continue;
      }
      const videos = [...root.querySelectorAll("video")].filter(
        (video) => !video.hasAttribute(shadowAttribute) && visible(video, 32)
      );
      const video = videos.find((candidate) => playingVideo(candidate) && liveTrack(candidate)) || null;
      const track = video ? liveTrack(video) : null;
      const photo = photoIn(root);
      const nameNode = nameNodeIn(root);
      if (!track && !photo && !nameNode && !root.getAttribute("aria-label")) continue;
      const id = root.getAttribute("data-participant-id") ||
        root.getAttribute("data-allocation-index") || `tile-${byId.size}`;
      const rect = root.getBoundingClientRect();
      const tile = {
        id,
        name: nameIn(root, photo, nameNode),
        photo: photo?.currentSrc || photo?.src || null,
        track,
        video,
        self:
          !!root.hasAttribute?.("data-self-name") ||
          !!nameNode?.hasAttribute?.("data-self-name") ||
          (video ? isSelf(video) : false),
        screen: track ? isScreen(track) : false,
        area: rect.width * rect.height,
      };
      const previous = byId.get(id);
      if (!previous || Number(!!tile.track) > Number(!!previous.track) ||
          (Boolean(tile.track) === Boolean(previous.track) && tile.area > previous.area)) {
        byId.set(id, tile);
      }
      for (const candidate of videos) coveredVideos.add(candidate);
    }

    // Meet occasionally omits the participant marker from a video tile.
    let fallbackIndex = 0;
    for (const video of doc.querySelectorAll("video")) {
      if (
        video.hasAttribute(shadowAttribute) ||
        coveredVideos.has(video) ||
        !visible(video, 80) ||
        !playingVideo(video)
      ) {
        continue;
      }
      const track = liveTrack(video);
      if (!track) continue;
      const id = `video-${track.id || fallbackIndex++}`;
      byId.set(id, {
        id,
        name: "Participant",
        photo: null,
        track,
        video,
        self: isSelf(video),
        screen: isScreen(track),
        area: video.getBoundingClientRect().width * video.getBoundingClientRect().height,
      });
    }
    // The same stream can appear in both a large stage and a thumbnail.
    const bestByTrack = new Map();
    for (const [id, tile] of byId) {
      if (!tile.track) continue;
      const previous = bestByTrack.get(tile.track);
      if (!previous || tile.area > previous.area) bestByTrack.set(tile.track, { id, area: tile.area });
    }
    for (const [id, tile] of byId) {
      if (tile.track && bestByTrack.get(tile.track)?.id !== id) byId.delete(id);
    }

    // Meet can render your self-view in more than one container (e.g. grid
    // tile + floating corner self-view). Keep only the best non-screen self tile.
    let bestSelf = null;
    for (const [id, tile] of byId) {
      if (!tile.self || tile.screen) continue;
      const better =
        !bestSelf ||
        Number(!!tile.track) > Number(!!bestSelf.tile.track) ||
        (Boolean(tile.track) === Boolean(bestSelf.tile.track) && tile.area > bestSelf.tile.area);
      if (better) bestSelf = { id, tile };
    }
    if (bestSelf) {
      for (const [id, tile] of byId) {
        if (tile.self && !tile.screen && id !== bestSelf.id) byId.delete(id);
      }
    }
    return [...byId.values()];
  }

  function select(tiles, stageVideo, limit = 4) {
    return [...tiles]
      .sort((a, b) => {
        const rank = (tile) =>
          (stageVideo && tile.video === stageVideo ? 1000 : 0) +
          (tile.screen ? 100 : 0) +
          (tile.self ? 0 : 10) +
          (tile.track ? 1 : 0);
        return rank(b) - rank(a) || b.area - a.area;
      })
      .slice(0, limit);
  }

  globalThis.MeetPopoutParticipantTiles = { collect, select };
})();
