import * as maplibregl from "./vendor/maplibre-gl/maplibre-gl.mjs";
import { buildStyle, setGroupVisibility, GROUPS, INFO_LAYERS, OWNER_COLOR } from "./style.js";
import * as offline from "./offline.js";

const $ = (s) => document.querySelector(s);
const MB = 1024 * 1024;
const fmtMB = (b) => (b == null ? "–" : b >= 1000 * MB ? `${(b / 1024 / MB).toFixed(2)} GB` : `${(b / MB).toFixed(1)} MB`);
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or blocked */ } },
};
const isStandalone = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// ------------------------------------------------------------------ state
const settings = store.get("settings", {
  base: "satellite",
  layers: { ownership: true, wilderness: true, unit: true, roads: true, trails: true,
            contours: true, labels: true, mvum: false, relief: true },
});
settings.layers.relief ??= true;  // added later: on for settings saved before it existed
let areas = [];          // from data/areas.json
let local = { index: { files: {} }, files: {} };  // what's stored on this device
const protocol = new pmtiles.Protocol();
maplibregl.addProtocol("pmtiles", protocol.tile);

// ------------------------------------------------------------------ startup
async function loadAreas() {
  try {
    // a new address each time: GitHub's server cache (up to 10 minutes) can't hand back an old list
    const res = await fetch(`data/areas.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(res.status);
    const j = await res.json();
    store.set("areas", j);
    return j.areas;
  } catch {
    return store.get("areas", { areas: [] }).areas;  // offline: last known list
  }
}

// Map files not downloaded yet, fetched whole into memory while online. (Not read in pieces from the
// server: GitHub Pages compresses .pmtiles on the fly, which breaks partial reads.) Only the vector
// layers: without a download, imagery and topo come straight from USGS's tile servers.
const MEMORY_KINDS = new Set(["base", "contours"]);
const memFiles = {};      // name -> File
const memLoading = new Set();

// The file's content hash in the address: GitHub's server cache (up to 10 minutes) can't hand back
// the previous version of a file right after an update.
const fileUrl = (f) => new URL(`${f.path}?v=${f.rev}`, location.href).href;

function loadIntoMemory(f) {
  if (memLoading.has(f.name)) return;
  memLoading.add(f.name);
  fetch(fileUrl(f))
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.blob(); })
    .then((b) => { memFiles[f.name] = new File([b], f.name); rebuildStyle(); })
    .catch((e) => console.warn(`couldn't load ${f.name}:`, e))
    .finally(() => memLoading.delete(f.name));
}

let currentSrc = {};  // what the current style was built with

// Kinds that come split into several files (each its own map source)
const MULTI_KINDS = new Set(["imageryDetail", "topoDetail", "relief"]);

/** PMTiles URL for each kind of data: the copy stored on this device, else one fetched into memory (online only).
 *  Multi-file kinds give a list of URLs. */
function sources() {
  const src = {};
  currentSrc = src;
  for (const area of areas) {
    for (const f of area.files) {
      const multi = MULTI_KINDS.has(f.kind);
      if (src[f.kind] && !multi) continue;  // first area wins for now (one area in this milestone)
      const file = local.files[f.name] || memFiles[f.name];
      if (file) {
        protocol.add(new pmtiles.PMTiles(new pmtiles.FileSource(file)));
        const url = `pmtiles://${f.name}`;
        if (multi) (src[f.kind] ||= []).push(url);
        else src[f.kind] = url;
      } else if (navigator.onLine && MEMORY_KINDS.has(f.kind)) {
        loadIntoMemory(f);
      }
    }
  }
  return src;
}

// built as a string: new URL() would escape the {fontstack} and {range} placeholders
const glyphs = new URL("vendor/fonts/", location.href).href + "{fontstack}/{range}.pbf";
let map;

async function start() {
  registerServiceWorker();
  [areas, local] = await Promise.all([loadAreas(), offline.readOffline().catch(() => local)]);
  checkEviction();

  const view = store.get("view", null);
  const area = areas[0];
  map = new maplibregl.Map({
    container: "map",
    style: buildStyle(sources(), glyphs),
    center: view?.center || area?.center || [-115.75, 45.27],
    zoom: view?.zoom ?? 10,
    bearing: view?.bearing || 0,
    pitch: view?.pitch || 0,
    maxPitch: 70,
    attributionControl: { compact: true },
    fadeDuration: 0,
  });
  if (!view && area) map.fitBounds(area.bounds, { padding: 30, animate: false });
  window.huntMap = map;  // handy for checking things from the browser console

  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
  const geo = new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    trackUserLocation: true,
    showAccuracyCircle: true,
    fitBoundsOptions: { maxZoom: 15 },
  });
  map.addControl(geo, "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "imperial", maxWidth: 110 }), "bottom-left");

  geo.on("geolocate", (e) => showGps(e.coords));
  geo.on("error", (e) => toast(gpsErrorText(e)));

  map.on("style.load", applySettings);
  map.on("moveend", () => store.set("view", {
    center: map.getCenter().toArray(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() }));
  map.on("click", showInfo);
  map.on("error", (e) => {
    // Online base-map tiles fail without signal; that's expected and the offline copy shows through.
    if (e.sourceId?.endsWith("-online")) return;
    console.warn(e.error || e);
  });

  wireSheets();
  wireTilt();
  updateStatus();
  addEventListener("online", onConnectivity);
  addEventListener("offline", onConnectivity);
  $("#app-version").textContent = `App version ${window.APP_VERSION || "dev"} · MapLibre ${maplibregl.getVersion()}`;
}

function applySettings() {
  syncTerrain();  // a rebuilt style starts without terrain
  setGroupVisibility(map, "satellite", settings.base === "satellite");
  setGroupVisibility(map, "topo", settings.base === "topo");
  for (const [g, on] of Object.entries(settings.layers)) setGroupVisibility(map, g, on);
}

function rebuildStyle() {
  map.setStyle(buildStyle(sources(), glyphs), { diff: false });
}

function onConnectivity() {
  updateStatus();
  // Coming back online lets layers we don't have offline load from the server.
  const kinds = areas.flatMap((a) => a.files.map((f) => f.name));
  if (navigator.onLine && kinds.some((n) => !local.files[n])) rebuildStyle();
}

// ------------------------------------------------------------------ tilt and 3D terrain
// One tap tilts the map to 60°, another lays it flat. The two-finger gesture still works too.
// 3D terrain is on only while tilted: flat, it adds nothing and costs battery.
const TILT_ON = 5;

function syncTerrain() {
  const tilted = map.getPitch() > TILT_ON;
  const ready = !!map.getSource("terrain");  // false until the style has loaded
  if (tilted && ready && !map.getTerrain()) map.setTerrain({ source: "terrain", exaggeration: 1 });
  else if (!tilted && map.getTerrain()) map.setTerrain(null);
  if (tilted && !currentSrc.terrain && navigator.onLine) {
    // not downloaded: fetch the terrain file once (style rebuilds when it arrives)
    const f = areas.flatMap((a) => a.files).find((x) => x.kind === "terrain");
    if (f && !memFiles[f.name] && !memLoading.has(f.name)) {
      toast(`Loading 3D terrain (${fmtMB(f.bytes)})… Download for offline to keep it.`);
      loadIntoMemory(f);
    }
  }
}

function wireTilt() {
  const btn = $("#btn-tilt");
  const sync = () => {
    const tilted = map.getPitch() > TILT_ON;
    btn.textContent = tilted ? "2D" : "3D";
    btn.classList.toggle("on", tilted);
    btn.setAttribute("aria-label", tilted ? "Lay map flat" : "Tilt map");
    syncTerrain();
  };
  btn.onclick = () => map.easeTo({ pitch: map.getPitch() > TILT_ON ? 0 : 60, duration: 600 });
  map.on("pitch", () => { if ((map.getPitch() > TILT_ON) !== !!map.getTerrain()) syncTerrain(); });
  map.on("pitchend", sync);
  sync();
}

// ------------------------------------------------------------------ status, toast
function updateStatus() {
  const all = areas.flatMap((a) => a.files);
  const have = all.filter((f) => local.files[f.name]).length;
  const dot = $("#offline-dot");
  dot.hidden = have === 0;
  dot.classList.toggle("partial", have > 0 && have < all.length);
  const s = $("#status");
  if (!navigator.onLine) {
    s.textContent = have === all.length && have ? "No signal · offline maps" :
      have ? "No signal · some maps not downloaded" : "No signal · maps not downloaded";
    s.hidden = false;
  } else s.hidden = true;
}

let toastTimer;
function toast(msg, action) {
  const t = $("#toast");
  t.textContent = msg;
  if (action) {
    const b = document.createElement("button");
    b.textContent = action.label;
    b.onclick = action.run;
    t.append(b);
  }
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), action ? 15000 : 5000);
}

// ------------------------------------------------------------------ GPS
function showGps(c) {
  const el = $("#gps-readout");
  const alt = c.altitude != null ? ` · ${Math.round(c.altitude * 3.28084).toLocaleString()} ft` : "";
  el.textContent = `${c.latitude.toFixed(5)}, ${c.longitude.toFixed(5)} ±${Math.round(c.accuracy * 3.28084)} ft${alt}`;
  el.hidden = false;
}
function gpsErrorText(e) {
  if (e.code === 1) return isIOS
    ? "Location is off for this app. iPhone Settings → Privacy & Security → Location Services → Safari Websites → While Using."
    : "Location permission was denied.";
  if (e.code === 3) return "Still looking for GPS… try again in the open.";
  return "Couldn't get your location.";
}

// ------------------------------------------------------------------ tap for info
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ROAD_NOTE = "Maintenance level isn't legal open/closed status. The Motor Vehicle Use Map is the legal source.";

function infoSection(f) {
  const p = f.properties;
  switch (f.layer.id) {
    case "ownership-fill":
      return `<div class="kind">Land ownership</div><div class="title"><i style="background:${OWNER_COLOR[p.owner] || "#bbb"}"></i>${esc(p.label)}</div>`;
    case "wilderness-fill-hit":
      return `<div class="kind">Wilderness</div><div class="title">${esc(p.name)}</div>
        <div>${Number(p.acres).toLocaleString()} acres · designated ${esc(p.year)}</div>
        <div class="warn">No motorized or mechanized equipment, including bikes and wheeled game carts.</div>
        ${p.url ? `<div><a href="${esc(p.url)}" target="_blank" rel="noopener">wilderness.net</a></div>` : ""}`;
    case "unit-line":
      return `<div class="kind">Hunt unit boundary</div><div class="title">${esc(p.name)}</div>`;
    case "roads":
      return `<div class="kind">Road</div><div class="title">${esc(p.label || "Unnamed road")}</div>
        <div>Maintenance: ${esc(p.maint)}</div><div>Surface: ${esc(p.surface)}</div>
        ${p.jurisdiction ? `<div>Jurisdiction: ${esc(p.jurisdiction)}</div>` : ""}
        <div class="warn">${ROAD_NOTE}</div>`;
    case "trails":
      return `<div class="kind">Trail</div><div class="title">${esc(p.label || "Unnamed trail")}</div>
        <div>Allowed: ${esc(p.uses)}</div><div>Class: ${esc(p.trail_class)}</div>`;
    case "mvum-roads":
    case "mvum-trails": {
      const kind = f.layer.id === "mvum-roads" ? "MVUM road" : "MVUM trail";
      const open = (p.open_to || "").split("; ").filter(Boolean).map(esc).join("<br>");
      return `<div class="kind">${kind} (legal motor access)</div>
        <div class="title">${esc([p.id, p.name].filter(Boolean).join(" "))}</div>
        <div>${esc(p.symbol)}</div>${open ? `<div class="small">Open to:<br>${open}</div>` : ""}`;
    }
  }
  return "";
}

function showInfo(e) {
  const pad = 10;
  const box = [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]];
  const layers = INFO_LAYERS.filter((id) => map.getLayer(id) &&
    map.getLayoutProperty(id, "visibility") !== "none" &&
    !(id === "wilderness-fill-hit" && map.getLayoutProperty("wilderness-line", "visibility") === "none"));
  const feats = map.queryRenderedFeatures(box, { layers });
  // the point itself decides polygons; the box only helps hit thin lines
  const atPoint = new Set(map.queryRenderedFeatures(e.point, { layers }).map((f) => f.layer.id + JSON.stringify(f.properties)));
  const seen = new Set();
  const parts = [];
  for (const id of INFO_LAYERS) {
    for (const f of feats.filter((f) => f.layer.id === id)) {
      const key = id + JSON.stringify(f.properties);
      const isPoly = id.endsWith("fill") || id.endsWith("hit");
      if (seen.has(key) || (isPoly && !atPoint.has(key))) continue;
      seen.add(key);
      parts.push(`<section>${infoSection(f)}</section>`);
    }
  }
  const { lng, lat } = e.lngLat;
  parts.push(`<div class="coords">${lat.toFixed(5)}, ${lng.toFixed(5)}</div>`);
  new maplibregl.Popup({ maxWidth: "300px", closeButton: true, focusAfterOpen: false })
    .setLngLat(e.lngLat).setHTML(`<div class="info">${parts.join("")}</div>`).addTo(map);
}

// ------------------------------------------------------------------ sheets
function openSheet(id) {
  document.querySelectorAll(".sheet").forEach((s) => (s.hidden = s.id !== id));
  if (id === "sheet-offline") renderOffline();
}
function wireSheets() {
  $("#btn-layers").onclick = () => ($("#sheet-layers").hidden ? openSheet("sheet-layers") : ($("#sheet-layers").hidden = true));
  $("#btn-offline").onclick = () => ($("#sheet-offline").hidden ? openSheet("sheet-offline") : ($("#sheet-offline").hidden = true));
  document.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => (b.closest(".sheet").hidden = true)));

  document.querySelectorAll("[data-base]").forEach((b) => {
    b.classList.toggle("on", b.dataset.base === settings.base);
    b.onclick = () => {
      settings.base = b.dataset.base;
      document.querySelectorAll("[data-base]").forEach((x) => x.classList.toggle("on", x === b));
      store.set("settings", settings);
      applySettings();
    };
  });
  document.querySelectorAll("[data-layer]").forEach((cb) => {
    const g = cb.dataset.layer;
    if (!(g in GROUPS)) return;
    cb.checked = !!settings.layers[g];
    cb.onchange = () => {
      settings.layers[g] = cb.checked;
      store.set("settings", settings);
      setGroupVisibility(map, g, cb.checked);
    };
  });
  $("#stress-run").onclick = runStressTest;
}

// ------------------------------------------------------------------ offline sheet
function checkEviction() {
  const saved = store.get("offlineSaved", null);  // what this device downloaded, kept outside OPFS
  if (!saved || !saved.names?.length) return;
  const missing = saved.names.filter((n) => !local.files[n]);
  if (missing.length) {
    const when = new Date(saved.savedAt).toLocaleDateString();
    const el = $("#evicted");
    el.innerHTML = `<strong>Offline maps were removed from this device.</strong> ${missing.length} file(s) downloaded on ${esc(when)} are gone, probably cleared by iOS. Download again before heading out.`;
    el.hidden = false;
    toast("Offline maps were removed from this device. Open the download menu.");
  }
}

async function renderOffline() {
  $("#install-hint").hidden = !(isIOS && !isStandalone());
  const wrap = $("#areas");
  wrap.innerHTML = "";
  if (!offline.supported) {
    wrap.innerHTML = `<div class="callout warn">This browser can't store maps offline.</div>`;
  }
  if (!areas.length) wrap.innerHTML += `<p class="muted">No map areas available. Connect once to get the list.</p>`;
  for (const area of areas) {
    const total = area.files.reduce((s, f) => s + f.bytes, 0);
    const stored = area.files.filter((f) => local.files[f.name]);
    const outdated = stored.filter((f) => local.index.files[f.name]?.rev !== f.rev);
    const el = document.createElement("div");
    el.className = "area";
    el.innerHTML = `<h4>${esc(area.name)}</h4>
      <div class="small">${stored.length === area.files.length ? "Downloaded" : stored.length ? "Partly downloaded" : "Not downloaded"}
        · ${fmtMB(total)}${outdated.length ? ` · <b>update available</b>` : ""}</div>
      <ul>${area.files.map((f) => `<li><span>${esc(f.label)}</span><span class="${local.files[f.name] ? "ok" : ""}">
        ${local.files[f.name] ? "✓ " : ""}${fmtMB(f.bytes)}</span></li>`).join("")}</ul>
      <div class="progress" hidden><div></div></div>
      <div class="row">
        <button class="btn" data-act="download">${stored.length === area.files.length && !outdated.length ? "Download again" :
          stored.length ? "Download the rest" : "Download for offline"}</button>
        ${stored.length ? `<button class="btn secondary" data-act="delete">Delete</button>` : ""}
      </div>
      <p class="small msg"></p>`;
    el.querySelector('[data-act="download"]').onclick = () => downloadArea(area, el);
    const del = el.querySelector('[data-act="delete"]');
    if (del) del.onclick = () => deleteArea(area);
    wrap.append(el);
  }
  renderStorage();
}

async function renderStorage() {
  const s = await offline.storageInfo();
  const mine = Object.values(local.files).reduce((t, f) => t + f.size, 0);
  const rows = [
    ["Offline maps", fmtMB(mine)],
    ["App storage used", fmtMB(s.usage)],
    ["Space this app may use", s.quota ? fmtMB(s.quota) : "unknown"],
    ["Free for this app", s.quota != null && s.usage != null ? fmtMB(s.quota - s.usage) : "unknown"],
    ["Protected from clearing", s.persisted == null ? "unknown" : s.persisted ? "Yes" : "No (asked when you download)"],
    ["Opened from Home Screen", isStandalone() ? "Yes" : "No"],
  ];
  const last = store.get("stressResult", null);
  if (last) rows.push(["Last storage test", `${fmtMB(last.writtenMB * MB)}${last.stopped ? " (phone refused more)" : " (target reached)"} · ${new Date(last.at).toLocaleDateString()}`]);
  $("#storage-info").innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("");
}

async function downloadArea(area, el) {
  const btns = el.querySelectorAll("button");
  const bar = el.querySelector(".progress");
  const msg = el.querySelector(".msg");
  btns.forEach((b) => (b.disabled = true));
  bar.hidden = false;
  msg.textContent = "Starting…";
  const persisted = await offline.requestPersist();
  // full re-download when everything is current; otherwise only what's missing or outdated
  let todo = area.files.filter((f) => !local.files[f.name] || local.index.files[f.name]?.rev !== f.rev);
  if (!todo.length) todo = area.files;
  const list = todo.map((f) => ({ ...f, url: fileUrl(f) }));
  const need = list.reduce((s, f) => s + f.bytes, 0);
  const started = Date.now();
  try {
    await offline.download(list, (p) => {
      bar.firstElementChild.style.width = `${(100 * p.done) / p.total}%`;
      const secs = (Date.now() - started) / 1000;
      const rate = p.done / Math.max(secs, 0.5);
      msg.textContent = `${fmtMB(p.done)} of ${fmtMB(p.total)} · ${fmtMB(rate)}/s`;
    });
    local = await offline.readOffline();
    const names = area.files.filter((f) => local.files[f.name]).map((f) => f.name);
    store.set("offlineSaved", { savedAt: new Date().toISOString(), names });
    $("#evicted").hidden = true;
    rebuildStyle();
    updateStatus();
    renderOffline();
    toast(`${area.name} saved for offline use (${fmtMB(need)})${persisted === false ? ". Storage isn't protected from clearing on this device." : "."}`);
  } catch (e) {
    msg.textContent = e.name === "QuotaExceededError"
      ? `The phone refused to store more (${fmtMB(need)} needed). Try the storage test below.`
      : `Download failed: ${e.message}. Check signal and try again.`;
    btns.forEach((b) => (b.disabled = false));
    local = await offline.readOffline();
    updateStatus();
  }
}

async function deleteArea(area) {
  if (!confirm(`Delete the offline maps for ${area.name}? You'll need signal to download them again.`)) return;
  await offline.remove(area.files.map((f) => f.name));
  local = await offline.readOffline();
  store.set("offlineSaved", null);
  rebuildStyle();
  updateStatus();
  renderOffline();
}

async function runStressTest() {
  const target = Number($("#stress-target").value);
  const btn = $("#stress-run");
  const bar = $("#stress-progress");
  const out = $("#stress-result");
  btn.disabled = true;
  bar.hidden = false;
  out.textContent = "Writing test data… keep the app open.";
  try {
    await offline.requestPersist();
    const r = await offline.stressTest(target, (p) => {
      bar.firstElementChild.style.width = `${(100 * p.done) / p.total}%`;
      out.textContent = `Written ${fmtMB(p.done)} of ${fmtMB(p.total)}…`;
    });
    const result = { ...r, at: new Date().toISOString() };
    store.set("stressResult", result);
    out.textContent = r.stopped
      ? `Stored ${fmtMB(r.writtenMB * MB)} before the phone refused (${r.stopped}). Test data deleted.`
      : `Stored the full ${fmtMB(r.writtenMB * MB)} without trouble. Test data deleted. Try a bigger target to find the limit.`;
  } catch (e) {
    out.textContent = `Test failed: ${e.name}: ${e.message}`;
  } finally {
    btn.disabled = false;
    bar.hidden = true;
    renderStorage();
  }
}

// ------------------------------------------------------------------ service worker (offline app shell)
function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register("sw.js").catch((e) => console.warn("service worker:", e));
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController) toast("App updated.", { label: "Reload", run: () => location.reload() });
  });
}

start().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML("beforeend",
    `<div class="toast">Map failed to start: ${esc(e.message)}</div>`);
});
