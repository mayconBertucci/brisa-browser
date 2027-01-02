"use strict";

let modulePromise;

async function loadAvbridge() {
  globalThis.AVBRIDGE_LIBAV_BASE = new URL("/libav", location.origin).href;
  modulePromise ??= import("/avbridge/avbridge.js");
  return modulePromise;
}

function rangedMediaFetch(sourceUrl, sourceHeaders) {
  return async (input, init = {}) => {
    const raw = input instanceof Request ? input.url : input instanceof URL ? input.href : String(input);
    const targetUrl = new URL("/api/media-range", location.origin);
    targetUrl.searchParams.set("url", raw || sourceUrl);
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init.headers || {}).forEach((value, key) => headers.set(key, value));
    if (!headers.has("Range")) headers.set("Range", "bytes=0-0");
    const relayHeaders = sourceHeaders && typeof sourceHeaders === "object" ? { ...sourceHeaders } : {};
    if (!Object.keys(relayHeaders).some(name => name.toLowerCase() === "user-agent")
        && typeof navigator !== "undefined" && navigator.userAgent) {
      relayHeaders["user-agent"] = navigator.userAgent.slice(0, 512);
    }
    if (!Object.keys(relayHeaders).some(name => name.toLowerCase() === "referer")) {
      relayHeaders.referer = location.origin + "/";
    }
    if (!Object.keys(relayHeaders).some(name => name.toLowerCase() === "accept")) {
      relayHeaders.accept = "*/*";
    }
    if (Object.keys(relayHeaders).length) headers.set("X-Brisa-Source-Headers", JSON.stringify(relayHeaders));
    const response = await fetch(targetUrl, {
      method: "GET",
      headers,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: init.signal,
    });
    if (!response.ok) {
      let reason = "";
      try {
        const payload = await response.clone().json();
        reason = typeof payload.error === "string" ? payload.error : "";
      } catch {}
      throw new Error(`Brisa media relay ${response.status}${reason ? `: ${reason}` : ""}`);
    }
    return response;
  };
}

export async function startLegacyDecoder(video, sourceUrl, options = {}) {
  const { createPlayer } = await loadAvbridge();
  let player;
  try {
    player = await createPlayer({
      source: sourceUrl,
      target: video,
      initialStrategy: "fallback",
      autoEscalate: false,
      backgroundBehavior: "continue",
      cacheBytes: 4 * 1024 * 1024,
      fetchFn: rangedMediaFetch(sourceUrl, options.sourceHeaders),
    });
    if (options.signal?.aborted) throw new DOMException("Playback cancelled", "AbortError");
    if (Number.isFinite(options.position) && options.position > 0) {
      await player.seek(options.position);
    }
    return player;
  } catch (error) {
    await player?.destroy?.().catch(() => {});
    throw error;
  }
}
