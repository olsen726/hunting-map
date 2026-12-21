// Service worker: keeps the app itself (pages, code, fonts, icons) on the
// device so it opens with no signal. Map data is NOT cached here: it lives in
// the app's private file storage, managed by offline.js.
//
// The block between the markers is written by pipeline/publish_web.py.
// BEGIN GENERATED
const VERSION = "20261221-f2a6a254";
const PRECACHE = [
  "./",
  "app.css",
  "app.js",
  "elevation.js",
  "geo.js",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "index.html",
  "manifest.webmanifest",
  "marks.js",
  "nav.js",
  "offline.js",
  "recent.js",
  "route.js",
  "storage-worker.js",
  "style.js",
  "sun.js",
  "tools.js",
  "vendor/fonts/Noto Sans Medium/0-255.pbf",
  "vendor/fonts/Noto Sans Medium/256-511.pbf",
  "vendor/fonts/Noto Sans Medium/8192-8447.pbf",
  "vendor/fonts/Noto Sans Regular/0-255.pbf",
  "vendor/fonts/Noto Sans Regular/256-511.pbf",
  "vendor/fonts/Noto Sans Regular/8192-8447.pbf",
  "vendor/maplibre-gl/maplibre-gl-worker.mjs",
  "vendor/maplibre-gl/maplibre-gl.css",
  "vendor/maplibre-gl/maplibre-gl.mjs",
  "vendor/pmtiles/pmtiles.js",
  "vendor/qrcode/qrcode.js",
  "vendor/versions.json",
  "version.js",
  "viewshed.js"
];
// END GENERATED

const CACHE = `app-${VERSION}`;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Fetch each file as "<file>?v=<version>": GitHub's CDN caches plain addresses for up to 10 minutes,
    // and a new address can't be served from that cache, so a new version never mixes in old files.
    // cache: "reload" skips the browser's own HTTP cache for the same reason.
    await Promise.all(PRECACHE.map(async (u) => {
      const res = await fetch(`${u}${u.includes("?") ? "&" : "?"}v=${VERSION}`, { cache: "reload" });
      if (!res.ok) throw new Error(`${u}: ${res.status}`);
      await cache.put(u, res);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("app-") && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;           // online base-map tiles: straight to the network
  if (url.pathname.endsWith(".pmtiles")) return;         // map data: network only (downloads, online viewing)

  if (url.pathname.endsWith("/data/areas.json")) {       // list of map areas: fresh when online
    const key = url.origin + url.pathname;                // one cached copy, whatever ?t= the app adds
    event.respondWith(fetch(req).then((res) => {
      const copy = res.clone();
      if (res.ok) caches.open(CACHE).then((c) => c.put(key, copy));
      return res;
    }).catch(() => caches.match(key)));
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // ignoreSearch: MapLibre asks for its worker as maplibre-gl-worker.mjs?v=<version>
    const hit = req.mode === "navigate"
      ? await cache.match("./")
      : await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    return fetch(req);
  })());
});
