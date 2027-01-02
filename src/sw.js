"use strict";

const CACHE = "brisa-play-shell-v13";
const SHELL = [
  "/brisa-play/",
  "/center.css",
  "/player.css",
  "/player.js",
  "/legacy-decoder.js",
  "/party.js",
  "/party-entry.js",
  "/pwa.js",
  "/player-logos.js",
  "/hls.js",
  "/dash.js",
  "/mpegts.js",
  "/play-icon.svg",
  "/play-icon-192.png",
  "/play-icon-512.png",
  "/player-catalog.json"
];
const STATIC = new Set([...SHELL.filter(path => path !== "/brisa-play/"),
  "/avbridge/avbridge.js",
  "/libav/avbridge/libav-avbridge.mjs",
  "/libav/avbridge/libav-6.8.8.0-avbridge.wasm.mjs",
  "/libav/avbridge/libav-6.8.8.0-avbridge.wasm.wasm"
]);

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Authentication, room state, Firestore proxy and media streams must always
  // reach the network. Never cache private responses or signed media URLs.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/party/")
      || url.pathname.startsWith("/brisa-play/login/") || request.destination === "video"
      || request.destination === "audio") return;

  if (request.mode === "navigate" && url.pathname === "/brisa-play/") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE);
          await cache.put("/brisa-play/", response.clone());
        }
        return response;
      } catch {
        return (await caches.match("/brisa-play/")) || Response.error();
      }
    })());
    return;
  }

  if (STATIC.has(url.pathname)) {
    event.respondWith((async () => {
      const cached = await caches.match(request);
      if (url.pathname === "/player.js") {
        try {
          const response = await fetch(request);
          if (response.ok && response.type === "basic") {
            const cache = await caches.open(CACHE);
            await cache.put(request, response.clone());
          }
          return response;
        } catch {
          return cached || Response.error();
        }
      }
      const update = fetch(request).then(async response => {
        if (response.ok && response.type === "basic") {
          const cache = await caches.open(CACHE);
          await cache.put(request, response.clone());
        }
        return response;
      });
      if (cached) {
        event.waitUntil(update.catch(() => {}));
        return cached;
      }
      return update;
    })());
  }
});
