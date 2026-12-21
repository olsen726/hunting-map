import * as maplibregl from "./vendor/maplibre-gl/maplibre-gl.mjs";
import { buildStyle, setGroupVisibility, GROUPS, INFO_LAYERS, OWNER_COLOR, FIRE_AGES, HARVEST_AGES, LOSS_AGES } from "./style.js";
import * as offline from "./offline.js";
import * as marks from "./marks.js";
import * as tools from "./tools.js";
import * as elevation from "./elevation.js";
import * as viewshed from "./viewshed.js";
import * as sun from "./sun.js";
import * as nav from "./nav.js";
import * as route from "./route.js";
import * as recent from "./recent.js";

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
// added later: defaults for settings saved before they existed
for (const [k, on] of Object.entries({ relief: true, slope: false, aspect: false, saddles: false, water: true,
  fires: false, harvests: false, parcels: true, remote: false, loss: false, tma: true, places: true, elk: false })) settings.layers[k] ??= on;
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
const MEMORY_KINDS = new Set(["base", "contours", "hunt"]);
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

// The 3D terrain file as a PMTiles archive, for elevations: the copy on this device, else fetched once
// into memory while online (and then also used for the 3D view). Null without either.
let terrainLoading = null;
const archives = new WeakMap();   // File -> PMTiles
async function terrainArchive(load = true) {
  const f = activeArea()?.files.find((x) => x.kind === "terrain");
  if (!f) return null;
  let file = local.files[f.name] || memFiles[f.name];
  if (!file && navigator.onLine && /^https?:/.test(f.path)) {
    // on Cloudflare: read just the tiles needed, no whole-file download
    const url = fileUrl(f);
    archives.has(f) || archives.set(f, new pmtiles.PMTiles(url));
    return archives.get(f);
  }
  if (!file) {
    if (!navigator.onLine || (!load && !terrainLoading)) return null;
    if (!terrainLoading) toast(`Loading terrain for elevations (${fmtMB(f.bytes)}, once)… Download the area to have it offline.`);
    terrainLoading ||= fetch(fileUrl(f))
      .then((r) => { if (!r.ok) throw new Error(r.status); return r.blob(); })
      .then((b) => { memFiles[f.name] = new File([b], f.name); })
      .catch((e) => console.warn("terrain:", e))
      .finally(() => (terrainLoading = null));
    await terrainLoading;
    file = memFiles[f.name];
    if (!file) return null;
  }
  if (!archives.has(file)) archives.set(file, new pmtiles.PMTiles(new pmtiles.FileSource(file)));
  return archives.get(file);
}

let currentSrc = {};  // what the current style was built with

// The map shows one area's files at a time: the area under the middle of the map (areas are far
// apart, e.g. Idaho and Oregon). Moving to another area switches the map's files.
let activeId = null;
const inBounds = (b, [x, y]) => x >= b[0][0] && x <= b[1][0] && y >= b[0][1] && y <= b[1][1];
function areaAt(center) {
  const hit = areas.find((a) => inBounds(a.bounds, center));
  if (hit) return hit;
  // outside every area: the nearest one
  const d = (a) => Math.hypot(a.center[0] - center[0], a.center[1] - center[1]);
  return areas.slice().sort((a, b) => d(a) - d(b))[0];
}
function activeArea() {
  return areas.find((a) => a.id === activeId) || areas[0];
}
function checkActiveArea() {
  const a = areaAt(map.getCenter().toArray());
  if (a && a.id !== activeId) {
    activeId = a.id;
    rebuildStyle();
    updateStatus();
  }
}

// Kinds that come split into several files (each its own map source)
const MULTI_KINDS = new Set(["imageryDetail", "topoDetail", "relief", "photos", "slope", "aspect"]);

/** PMTiles URL for each kind of data: the copy stored on this device, else one fetched into memory (online only).
 *  Multi-file kinds give a list of URLs. */
function sources() {
  const src = {};
  currentSrc = src;
  for (const area of [activeArea()].filter(Boolean)) {
    if (area.attribution) src.baseAttribution = area.attribution;
    if (area.photoAttribution) src.photoAttribution = area.photoAttribution;
    for (const f of area.files) {
      const multi = MULTI_KINDS.has(f.kind);
      if (src[f.kind] && !multi) continue;
      const file = local.files[f.name] || memFiles[f.name];
      if (file) {
        protocol.add(new pmtiles.PMTiles(new pmtiles.FileSource(file)));
        const url = `pmtiles://${f.name}`;
        if (multi) (src[f.kind] ||= []).push(url);
        else src[f.kind] = url;
      } else if (navigator.onLine && MEMORY_KINDS.has(f.kind)) {
        loadIntoMemory(f);
      } else if (navigator.onLine && /^https?:/.test(f.path)) {
        // on Cloudflare (not GitHub, which compresses files and breaks partial reads): read just the
        // tiles in view straight from the server, so the photos show before they're downloaded
        const url = `pmtiles://${fileUrl(f)}`;
        if (multi) (src[f.kind] ||= []).push(url);
        else src[f.kind] = url;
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
  const area = view ? areaAt(view.center) : areas[0];
  activeId = area?.id;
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

  let gpsFix = null;
  geo.on("geolocate", (e) => {
    showGps(e.coords);
    marks.setPosition(e.coords);
    gpsFix = { lat: e.coords.latitude, lng: e.coords.longitude, t: Date.now() };
  });
  geo.on("error", (e) => toast(gpsErrorText(e)));

  elevation.init(terrainArchive);
  marks.init(map, { toast, openSheet, showProfile: tools.showProfile, navigate: nav.start });
  nav.init(map, { toast, onFix: (c) => marks.setPosition(c) });
  route.init(map, { toast, showProfile: tools.showProfile, saveRoute: marks.saveRoute });
  recent.init(map, { toast });
  const closeSheets = () => document.querySelectorAll(".sheet").forEach((s) => (s.hidden = true));
  tools.init(map, maplibregl, { toast, closeSheets, addPin: marks.addPin, findPins: marks.findPins, saveRoute: marks.saveRoute });
  viewshed.init(map, { toast });
  // a GPS fix from the last 30 minutes counts as "where you are" for sun and wind
  sun.init(map, { position: () => (gpsFix && Date.now() - gpsFix.t < 1800000 ? gpsFix : null) });
  map.on("style.load", () => { recent.addLayers(); viewshed.addLayers(); tools.addLayers(); route.addLayers(); nav.addLayers(); marks.addLayers(); addPickLayers(); applySettings(); });
  $("#pick-go").onclick = downloadPicked;
  $("#pick-cancel").onclick = () => { stopAreaPick(); openSheet("sheet-offline"); };
  map.on("moveend", () => {
    store.set("view", { center: map.getCenter().toArray(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
    checkActiveArea();
  });
  map.on("click", showInfo);
  map.on("error", (e) => {
    // Online base-map tiles fail without signal; that's expected and the offline copy shows through.
    if (e.sourceId?.endsWith("-online")) return;
    console.warn(e.error || e);
  });

  wireSheets();
  wireTilt();
  map.once("load", () => marks.receiveShared());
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
  const kinds = (activeArea()?.files || []).map((f) => f.name);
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
    const f = activeArea()?.files.find((x) => x.kind === "terrain");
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
  const all = activeArea()?.files || [];
  const have = all.filter((f) => local.files[f.name]).length;
  const dot = $("#offline-dot");
  dot.hidden = have === 0;
  dot.classList.toggle("partial", have > 0 && have < all.length);
  const s = $("#status");
  if (!navigator.onLine) {
    const core = all.filter((f) => !f.bounds).every((f) => local.files[f.name]);
    s.textContent = have === all.length && have ? "No signal · offline maps" :
      core ? "No signal · offline maps (detailed photos only where you chose)" :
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
  toastTimer = setTimeout(() => (t.hidden = true), action?.ms || (action ? 15000 : 5000));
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

const AGE_NOTE = (year) => {
  const n = new Date().getFullYear() - year;
  return n <= 0 ? "this year" : n === 1 ? "last year" : `${n} years ago`;
};

function infoSection(f) {
  const p = f.properties;
  if (f.layer.id.startsWith("marks-")) return marks.infoSection(f);
  switch (f.layer.id) {
    case "saddles":
      return `<div class="kind">Saddle</div><div class="title">${Number(p.elev_ft).toLocaleString()} ft</div>
        <div class="small">Ridge rises ${p.rise_ft} ft or more both ways; drops ${p.drop_ft} ft or more into the drainages on each side.
        Found from the lidar, so check it on the ground.</div>`;
    case "springs":
      return `<div class="kind">Spring</div><div class="title">${esc(p.name || "Spring or seep")}</div>
        <div class="small">From USGS mapping; may be dry late in the season.</div>`;
    case "streams":
    case "streams-intermittent":
      return `<div class="kind">${p.kind === "perennial" ? "Year-round stream" : "Seasonal stream"}</div>
        <div class="title">${esc(p.name || "Unnamed stream")}</div>
        ${p.kind !== "perennial" ? `<div class="small">Mapped as intermittent: often dry by fall.</div>` : ""}`;
    case "waterbodies":
      return `<div class="kind">${p.kind === "marsh" ? "Marsh" : p.kind === "reservoir" ? "Reservoir" : "Lake / pond"}</div>
        <div class="title">${esc(p.name || "Unnamed")}</div>`;
    case "fires-fill":
      return `<div class="kind">Fire · ${esc(p.year)} (${AGE_NOTE(p.year)})</div><div class="title">${esc(p.name)}</div>
        <div>${Number(p.acres).toLocaleString()} acres in all</div>`;
    case "parcels-hit":
      return `<div class="kind">Parcel owner · ${esc(p.county)}</div><div class="title">${esc(p.owner)}</div>
        <div>${Number(p.acres).toLocaleString()} acres${p.parcel ? ` · parcel ${esc(p.parcel)}` : ""}</div>
        <div class="small">County assessor records, not a survey. Ask permission before crossing private land.</div>`;
    case "harvests-fill":
      return `<div class="kind">Timber harvest · ${esc(p.year)} (${AGE_NOTE(p.year)})</div><div class="title">${esc(p.kind)}</div>
        <div>${p.sale ? `${esc(p.sale)} · ` : ""}${Number(p.acres).toLocaleString()} acres</div>`;
    case "remote-fill":
      return `<div class="kind">Hike-in zone</div>
        <div class="title">${p.kind === "far" ? "Over 1 mile" : "½ to 1 mile"} from an open road</div>
        <div>${Number(p.acres).toLocaleString()} acres</div>
        <div class="small">Measured from roads open to vehicles (Motor Vehicle Use Map, paved and main gravel roads,
          and mapped forest roads off national forest). Gates missing from the map make these zones look smaller
          or larger than they are.</div>`;
    case "elk-fill":
      return p.kind === "bed"
        ? `<div class="kind">Likely elk spot · scouting guide</div><div class="title">Bedding cover</div>
          <div>${Number(p.acres).toLocaleString()} acres</div>
          <div class="small">Shaded north- or east-facing slope or bench in timber, away from open roads, with
            feed and water nearby. A computer guess: look for beds, trails and droppings.</div>`
        : `<div class="kind">Likely elk spot · scouting guide</div><div class="title">Feeding opening</div>
          <div>${Number(p.acres).toLocaleString()} acres</div>
          <div class="small">Clearcut or burn from 3–20 years ago (grass and brush), away from open roads, near water.
            Elk often feed here at first and last light. A computer guess.</div>`;
    case "loss-fill":
      return `<div class="kind">Forest loss · ${esc(p.year)} (${AGE_NOTE(p.year)})</div>
        <div class="title">Clearcut, fire or other tree loss</div>
        <div>About ${Number(p.acres).toLocaleString()} acres</div>
        <div class="small">From Landsat satellite images (30 m), any owner. Year is when the trees were lost.</div>`;
    case "tma-fill-hit":
      return `<div class="kind">ODFW Travel Management Area${p.num ? ` ${esc(p.num)}` : ""}</div>
        <div class="title">${esc(p.name)}</div>
        ${p.units ? `<div>Units: ${esc(p.units)}</div>` : ""}
        <div class="warn">Motor vehicle use is limited during hunting seasons: usually only roads marked open
          (green dots or signs). Check this year's Oregon Big Game Regulations and the TMA map.</div>
        <div><a href="https://myodfw.com/hunting-maps" target="_blank" rel="noopener">ODFW hunting and TMA maps</a></div>`;
    case "names-peak":
      return `<div class="kind">Summit</div><div class="title">${esc(p.name)}</div>
        ${p.elev_ft ? `<div>${Number(p.elev_ft).toLocaleString()} ft</div>` : ""}`;
    case "ownership-fill":
      return `<div class="kind">Land ownership</div><div class="title"><i style="background:${OWNER_COLOR[p.owner] || "#bbb"}"></i>${esc(p.label)}</div>
        ${p.access ? `<div>${esc(p.access)}</div>` : ""}
        ${p.owner === "timber" ? `<div class="small">Timber company land is private. Many companies allow walk-in hunting or sell access permits; others are closed. Check the company's rules before going.</div>` : ""}`;
    case "wilderness-fill-hit":
      return `<div class="kind">Wilderness</div><div class="title">${esc(p.name)}</div>
        <div>${Number(p.acres).toLocaleString()} acres · designated ${esc(p.year)}</div>
        <div class="warn">No motorized or mechanized equipment, including bikes and wheeled game carts.</div>
        ${p.url ? `<div><a href="${esc(p.url)}" target="_blank" rel="noopener">wilderness.net</a></div>` : ""}`;
    case "unit-line":
      return `<div class="kind">Hunt unit boundary</div><div class="title">${esc(p.name)}</div>`;
    case "roads":
      if (p.src === "osm") {
        return `<div class="kind">Road · OpenStreetMap</div><div class="title">${esc(p.label || "Unnamed road")}</div>
          <div>${esc(p.maint)} · surface ${esc(p.surface)}</div>
          ${p.jurisdiction ? `<div><b>${esc(p.jurisdiction)}</b></div>` : ""}
          <div class="small">Mapped by volunteers: gates and closures can be missing or out of date. Roads on timber company land are often gated; check the company's access rules.</div>`;
      }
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
  if (tools.isMeasuring()) return;   // taps add measuring points instead
  const pad = 10;
  const box = [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]];
  const layers = INFO_LAYERS.filter((id) => map.getLayer(id) &&
    map.getLayoutProperty(id, "visibility") !== "none" &&
    !(id === "wilderness-fill-hit" && map.getLayoutProperty("wilderness-line", "visibility") === "none") &&
    !(id === "parcels-hit" && map.getLayoutProperty("parcels-line", "visibility") === "none"));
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
  parts.push(tools.coordsHtml(lng, lat));
  const popup = new maplibregl.Popup({ maxWidth: "300px", closeButton: true, focusAfterOpen: false })
    .setLngLat(e.lngLat).setHTML(`<div class="info">${parts.join("")}</div>`).addTo(map);
  marks.wirePopup(popup.getElement(), popup);
  tools.fillElevation(popup.getElement(), lng, lat);
  const vs = popup.getElement().querySelector("[data-viewshed]");
  if (vs) vs.onclick = () => { popup.remove(); viewshed.run(lng, lat, 2); };
  const rt = popup.getElement().querySelector("[data-route]");
  if (rt) rt.onclick = () => {
    const truck = marks.truckPin();
    rt.parentElement.innerHTML = `<span class="small">Easiest walking route:</span>
      ${truck ? `<button class="btn" data-route-truck>From here to ${esc(truck.name)}</button>` : ""}
      <button class="btn${truck ? " secondary" : ""}" data-route-me>From my location to here</button>`;
    const el = popup.getElement();
    const t = el.querySelector("[data-route-truck]");
    if (t) t.onclick = () => { popup.remove(); route.run([lng, lat], [truck.lng, truck.lat], truck.name); };
    el.querySelector("[data-route-me]").onclick = () => {
      popup.remove();
      if (!navigator.geolocation) return toast("This browser has no GPS access.");
      toast("Finding you…");
      navigator.geolocation.getCurrentPosition(
        (p) => route.run([p.coords.longitude, p.coords.latitude], [lng, lat], "this spot"),
        (e) => toast(gpsErrorText(e)), { enableHighAccuracy: true, timeout: 30000, maximumAge: 10000 });
    };
  };
}

// ------------------------------------------------------------------ sheets
function openSheet(id) {
  document.querySelectorAll(".sheet").forEach((s) => (s.hidden = s.id !== id));
  if (id === "sheet-offline") renderOffline();
  if (id === "sheet-marks") marks.onSheetOpen();
  if (id === "sheet-sun") sun.open();
}
function wireSheets() {
  $("#btn-layers").onclick = () => ($("#sheet-layers").hidden ? openSheet("sheet-layers") : ($("#sheet-layers").hidden = true));
  $("#btn-offline").onclick = () => ($("#sheet-offline").hidden ? openSheet("sheet-offline") : ($("#sheet-offline").hidden = true));
  $("#btn-marks").onclick = () => ($("#sheet-marks").hidden ? openSheet("sheet-marks") : ($("#sheet-marks").hidden = true));
  $("#btn-sun").onclick = () => ($("#sheet-sun").hidden ? openSheet("sheet-sun") : ($("#sheet-sun").hidden = true));
  const ageLegend = (ages) => ages.map(([, c, label]) => `<span><i style="background:${c}"></i>${label}</span>`).join("");
  $("#legend-fires").innerHTML = ageLegend(FIRE_AGES);
  $("#legend-harvests").innerHTML = ageLegend(HARVEST_AGES);
  $("#legend-loss").innerHTML = ageLegend(LOSS_AGES);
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

  // night mode: a dim red screen
  const night = (on) => {
    document.body.classList.toggle("night", on);
    $("#btn-night").classList.toggle("on", on);
    document.querySelector('meta[name="theme-color"]').content = on ? "#100000" : "#16211b";
  };
  night(!!settings.night);
  $("#btn-night").onclick = () => {
    settings.night = !settings.night;
    store.set("settings", settings);
    night(settings.night);
    if (settings.night) toast("Night mode on. Turn your phone's brightness down too.");
  };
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
      <div class="small">${stored.length === area.files.length ? "Downloaded" :
        area.files.filter((f) => !f.bounds).every((f) => local.files[f.name])
          ? `Chosen area downloaded (${area.files.filter((f) => f.bounds && f.kind === "photos" && local.files[f.name]).length} of ${area.files.filter((f) => f.bounds && f.kind === "photos").length} photo strips)` :
        stored.length ? "Partly downloaded" : "Not downloaded"}
        · ${fmtMB(total)}${outdated.length ? ` · <b>update available</b>` : ""}</div>
      <ul>${area.files.map((f) => `<li><span>${esc(f.label)}</span><span class="${local.files[f.name] ? "ok" : ""}">
        ${local.files[f.name] ? "✓ " : ""}${fmtMB(f.bytes)}</span></li>`).join("")}</ul>
      <div class="progress" hidden><div></div></div>
      <div class="row">
        <button class="btn" data-act="download">${stored.length === area.files.length && !outdated.length ? "Download again" :
          stored.length ? "Download the rest" : "Download all"}</button>
        ${area.files.some((f) => f.bounds) ? `<button class="btn secondary" data-act="pick">Choose area…</button>` : ""}
        ${stored.length ? `<button class="btn secondary" data-act="delete">Delete</button>` : ""}
        ${areas.length > 1 ? `<button class="btn secondary" data-act="go">Go there</button>` : ""}
      </div>
      ${area.files.some((f) => f.bounds) ? `<p class="small muted">Choose area downloads the detailed photos and topo
        only where you'll hunt, plus everything that covers the whole unit (${fmtMB(area.files.filter((f) => !f.bounds)
        .reduce((s, f) => s + f.bytes, 0))}).</p>` : ""}
      <p class="small msg"></p>`;
    el.querySelector('[data-act="download"]').onclick = () => downloadArea(area, el);
    const pick = el.querySelector('[data-act="pick"]');
    if (pick) pick.onclick = () => { goToArea(area); startAreaPick(area); };
    const go = el.querySelector('[data-act="go"]');
    if (go) go.onclick = () => { $("#sheet-offline").hidden = true; goToArea(area); };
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

// ------------------------------------------------------------------ download only part of the unit
let picking = null;   // { area, onMove }

const overlaps = (b, v) => b[0] < v[2] && b[2] > v[0] && b[1] < v[3] && b[3] > v[1];
const isCurrent = (f) => local.files[f.name] && local.index.files[f.name]?.rev === f.rev;

/** Files a download of view [w, s, e, n] needs: whole-unit files plus the strips it touches. */
function filesForView(area, v) {
  return area.files.filter((f) => !f.bounds || overlaps(f.bounds, v));
}

function pickFrameBounds() {
  const r = $("#pick-frame").getBoundingClientRect();
  const c = map.getCanvas().getBoundingClientRect();
  const a = map.unproject([r.left - c.left, r.bottom - c.top]), b = map.unproject([r.right - c.left, r.top - c.top]);
  return [Math.min(a.lng, b.lng), Math.min(a.lat, b.lat), Math.max(a.lng, b.lng), Math.max(a.lat, b.lat)];
}

function updatePick() {
  if (!picking) return;
  const { area } = picking;
  const v = pickFrameBounds();
  const want = filesForView(area, v);
  const strips = want.filter((f) => f.bounds && f.kind === "photos");
  const todo = want.filter((f) => !isCurrent(f));
  const size = todo.reduce((s, f) => s + f.bytes, 0);
  $("#pick-read").textContent = strips.length
    ? `${strips.length} of ${area.files.filter((f) => f.bounds && f.kind === "photos").length} photo strips · ` +
      (todo.length ? `${fmtMB(size)} to download` : "all downloaded already")
    : "The frame is outside the unit. Move the map over where you'll hunt.";
  $("#pick-go").disabled = !strips.length || !todo.length;
  const feats = area.files.filter((f) => f.bounds && f.kind === "photos").map((f) => {
    const [w, s, e, n] = f.bounds;
    return { type: "Feature", properties: { on: overlaps(f.bounds, v) ? 1 : 0, have: isCurrent(f) ? 1 : 0 },
      geometry: { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } };
  });
  map.getSource("pick-strips")?.setData({ type: "FeatureCollection", features: feats });
}

function addPickLayers() {
  if (map.getSource("pick-strips")) return;
  map.addSource("pick-strips", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id: "pick-strips-fill", type: "fill", source: "pick-strips", layout: { visibility: "none" },
    paint: { "fill-color": ["case", ["==", ["get", "on"], 1], "#ff8c1a", ["==", ["get", "have"], 1], "#4caf50", "#000"],
      "fill-opacity": ["case", ["==", ["get", "on"], 1], 0.14, ["==", ["get", "have"], 1], 0.3, 0.4] } });
  map.addLayer({ id: "pick-strips-line", type: "line", source: "pick-strips", layout: { visibility: "none" },
    paint: { "line-color": ["case", ["==", ["get", "on"], 1], "#ff8c1a", "#fff"],
      "line-opacity": ["case", ["==", ["get", "on"], 1], 1, 0.4],
      "line-width": ["case", ["==", ["get", "on"], 1], 2.5, 1] } });
}

function setPickLayers(on) {
  for (const id of ["pick-strips-fill", "pick-strips-line"]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  }
}

function goToArea(area) {
  if (inBounds(area.bounds, map.getCenter().toArray())) return;
  map.fitBounds(area.bounds, { padding: 30, duration: 0 });
  checkActiveArea();
}

function startAreaPick(area) {
  document.querySelectorAll(".sheet").forEach((s) => (s.hidden = true));
  picking = { area, onMove: () => updatePick() };
  addPickLayers();
  setPickLayers(true);
  $("#pick-frame").hidden = false;
  $("#pick-bar").hidden = false;
  // start zoomed out enough to see the strips around the current spot
  map.jumpTo({ zoom: Math.min(map.getZoom(), 11) });
  map.on("move", picking.onMove);
  updatePick();
}

function stopAreaPick() {
  if (!picking) return;
  map.off("move", picking.onMove);
  picking = null;
  setPickLayers(false);
  $("#pick-frame").hidden = true;
  $("#pick-bar").hidden = true;
}

async function downloadPicked() {
  const { area } = picking;
  const want = filesForView(area, pickFrameBounds());
  stopAreaPick();
  openSheet("sheet-offline");
  const card = [...document.querySelectorAll("#areas .area")].find((el) => el.querySelector("h4")?.textContent === area.name);
  if (card) downloadArea(area, card, want);
}

async function downloadArea(area, el, only = null) {
  const btns = el.querySelectorAll("button");
  const bar = el.querySelector(".progress");
  const msg = el.querySelector(".msg");
  btns.forEach((b) => (b.disabled = true));
  bar.hidden = false;
  msg.textContent = "Starting…";
  const persisted = await offline.requestPersist();
  // full re-download when everything is current; otherwise only what's missing or outdated
  const pool = only || area.files;
  let todo = pool.filter((f) => !isCurrent(f));
  if (!todo.length) todo = pool;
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
    const names = areas.flatMap((a) => a.files).filter((f) => local.files[f.name]).map((f) => f.name);
    store.set("offlineSaved", { savedAt: new Date().toISOString(), names });
    $("#evicted").hidden = true;
    rebuildStyle();
    updateStatus();
    renderOffline();
    const part = only ? "The chosen area of " : "";
    toast(`${part}${area.name} saved for offline use (${fmtMB(need)})${persisted === false ? ". Storage isn't protected from clearing on this device." : "."}`);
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
  const left = areas.flatMap((a) => a.files).filter((f) => local.files[f.name]).map((f) => f.name);
  const saved = store.get("offlineSaved", null);
  store.set("offlineSaved", left.length ? { savedAt: saved?.savedAt || new Date().toISOString(), names: left } : null);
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
