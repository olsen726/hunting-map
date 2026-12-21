// Pins and recorded tracks: kept on this device (localStorage), drawn on the map, exported/imported as GPX.
import { elevation } from "./elevation.js";

const KEY = "marks";
const REC_KEY = "recording";   // id of the track being recorded, so a reload can offer to carry on
const FONT = ["Noto Sans Medium"];

export const PIN_KINDS = {
  sign: ["Sign", "#A1887F"], glass: ["Glassing spot", "#FFEB3B"], stand: ["Stand / blind", "#FFB300"],
  camp: ["Camp", "#66BB6A"], truck: ["Truck", "#BDBDBD"], water: ["Water", "#29B6F6"],
  kill: ["Kill site", "#E53935"], other: ["Other", "#FFFFFF"],
};
const TRACK_COLOR = "#FF4081";
const LIVE_COLOR = "#00E5FF";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

let map, ui;  // ui: { toast, openSheet, showProfile, navigate }
let data = load();
let lastPos = null;   // latest GPS fix seen anywhere in the app
let rec = null;       // { track, watchId, wakeLock }
let editing = null;   // id of the pin in the editor

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d && Array.isArray(d.pins) && Array.isArray(d.tracks)) return d;
  } catch { /* fall through */ }
  return { pins: [], tracks: [] };
}
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    ui.toast("Couldn't save: this phone's storage for the app is full. Export a GPX as a backup.");
  }
}

// ------------------------------------------------------------------ distances
const R = 6371008.8;
function metres(a, b) {
  const toR = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toR, dLon = (b[0] - a[0]) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toR) * Math.cos(b[1] * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export function fmtDist(m) {
  const mi = m / 1609.344;
  return mi < 0.1 ? `${Math.round(m * 3.28084)} ft` : `${mi.toFixed(mi < 10 ? 2 : 1)} mi`;
}
function fmtDur(ms) {
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
function trackStats(t) {
  let dist = 0, gain = 0, base = null;
  for (let i = 0; i < t.points.length; i++) {
    const p = t.points[i];
    if (i) dist += metres(t.points[i - 1], p);
    if (p[2] != null) {   // climb, ignoring wobbles under 3 m
      if (base == null) base = p[2];
      else if (p[2] - base >= 3) { gain += p[2] - base; base = p[2]; }
      else if (p[2] < base) base = p[2];
    }
  }
  const t0 = t.points[0]?.[3], t1 = t.points[t.points.length - 1]?.[3];
  return { dist, gain, dur: t0 && t1 ? t1 - t0 : 0 };
}

// ------------------------------------------------------------------ map layers
function geojson() {
  return {
    pins: { type: "FeatureCollection", features: data.pins.map((p) => ({
      type: "Feature", geometry: { type: "Point", coordinates: [p.lng, p.lat] },
      properties: { id: p.id, name: p.name, kind: p.kind } })) },
    tracks: { type: "FeatureCollection", features: data.tracks
      .filter((t) => t.points.length > 1 && t.id !== rec?.track.id)
      .map((t) => ({ type: "Feature", geometry: { type: "LineString", coordinates: t.points.map((p) => [p[0], p[1]]) },
        properties: { id: t.id, name: t.name } })) },
    live: { type: "FeatureCollection", features: rec && rec.track.points.length > 1 ? [{ type: "Feature",
      geometry: { type: "LineString", coordinates: rec.track.points.map((p) => [p[0], p[1]]) }, properties: {} }] : [] },
  };
}

export function addLayers() {
  if (!map || map.getSource("marks-pins")) return;
  const g = geojson();
  map.addSource("marks-pins", { type: "geojson", data: g.pins });
  map.addSource("marks-tracks", { type: "geojson", data: g.tracks });
  map.addSource("marks-live", { type: "geojson", data: g.live });
  const kindColor = ["match", ["get", "kind"], ...Object.entries(PIN_KINDS).flatMap(([k, [, c]]) => [k, c]), "#FFFFFF"];
  for (const [id, src, color] of [["marks-tracks", "marks-tracks", TRACK_COLOR], ["marks-live", "marks-live", LIVE_COLOR]]) {
    map.addLayer({ id: `${id}-casing`, type: "line", source: src, layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#000", "line-opacity": 0.5, "line-width": 6 } });
    map.addLayer({ id, type: "line", source: src, layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": color, "line-width": 3.5 } });
  }
  map.addLayer({ id: "marks-pins", type: "circle", source: "marks-pins",
    paint: { "circle-color": kindColor, "circle-radius": 8, "circle-stroke-color": "#111", "circle-stroke-width": 2.5 } });
  map.addLayer({ id: "marks-pins-label", type: "symbol", source: "marks-pins", minzoom: 11,
    layout: { "text-field": ["get", "name"], "text-font": FONT, "text-size": 12.5, "text-offset": [0, 1.2],
      "text-anchor": "top", "text-optional": true },
    paint: { "text-color": "#fff", "text-halo-color": "rgba(0,0,0,.9)", "text-halo-width": 1.6 } });
}

function redraw() {
  if (!map?.getSource("marks-pins")) return;
  const g = geojson();
  map.getSource("marks-pins").setData(g.pins);
  map.getSource("marks-tracks").setData(g.tracks);
  map.getSource("marks-live").setData(g.live);
}

// ------------------------------------------------------------------ tap info
export function infoSection(f) {
  const id = f.properties.id;
  if (f.layer.id === "marks-pins") {
    const p = data.pins.find((x) => x.id === id);
    if (!p) return "";
    const away = lastPos ? ` · ${fmtDist(metres(lastPos, [p.lng, p.lat]))} from you` : "";
    return `<div class="kind">Pin · ${esc(PIN_KINDS[p.kind]?.[0] || "Other")}</div><div class="title">${esc(p.name)}</div>
      ${p.notes ? `<div>${esc(p.notes).replace(/\n/g, "<br>")}</div>` : ""}
      <div class="small">${new Date(p.time).toLocaleString()}${p.ele != null ? ` · ${Math.round(p.ele * 3.28084).toLocaleString()} ft` : ""}${away}</div>
      <div class="row" style="margin-top:6px"><button class="btn" data-pin-nav="${esc(id)}">Navigate</button>
        <button class="btn secondary" data-pin-edit="${esc(id)}">Edit</button>
        <button class="btn secondary" data-pin-share="${esc(id)}">Share</button></div>`;
  }
  if (f.layer.id === "marks-tracks") {
    const t = data.tracks.find((x) => x.id === id);
    if (!t) return "";
    const s = trackStats(t);
    return `<div class="kind">Track</div><div class="title">${esc(t.name)}</div>
      <div class="small">${new Date(t.time).toLocaleDateString()} · ${fmtDist(s.dist)}${s.dur ? ` · ${fmtDur(s.dur)}` : ""}${s.gain ? ` · ${Math.round(s.gain * 3.28084).toLocaleString()} ft climbed` : ""}</div>
      <div class="row" style="margin-top:6px"><button class="btn secondary" data-track-profile="${esc(id)}">Elevation profile</button></div>`;
  }
  return "";
}
function profileOf(t) {
  ui.showProfile(t.points.map((p) => [p[0], p[1]]), t.name);
}
export function wirePopup(el, popup) {
  el.querySelectorAll("[data-pin-edit]").forEach((b) => (b.onclick = () => {
    popup.remove();
    editPin(b.dataset.pinEdit);
  }));
  el.querySelectorAll("[data-pin-nav]").forEach((b) => (b.onclick = () => {
    popup.remove();
    navigateTo(b.dataset.pinNav);
  }));
  el.querySelectorAll("[data-pin-share]").forEach((b) => (b.onclick = () => {
    popup.remove();
    openShare(data.pins.filter((p) => p.id === b.dataset.pinShare));
  }));
  el.querySelectorAll("[data-track-profile]").forEach((b) => (b.onclick = () => {
    const t = data.tracks.find((x) => x.id === b.dataset.trackProfile);
    if (t) { popup.remove(); profileOf(t); }
  }));
}

// ------------------------------------------------------------------ used by search and measure
export function findPins(q) {
  const s = q.toLowerCase();
  return data.pins.filter((p) => p.name.toLowerCase().includes(s) || (p.notes || "").toLowerCase().includes(s));
}
export function saveRoute(points, name) {
  data.tracks.push({ id: uid(), name: name || "Route", time: new Date().toISOString(), points: points.map(([x, y]) => [x, y, null, null]) });
  save(); redraw();
  ui.toast(`Saved "${name}" with your tracks (${fmtDist(trackStats(data.tracks[data.tracks.length - 1]).dist)}).`);
}

// ------------------------------------------------------------------ pins
export function addPin(lng, lat, ele, kind = "other", edit = true) {
  const n = data.pins.length + 1;
  const name = kind === "other" ? `Pin ${n}` : `${PIN_KINDS[kind][0]} ${new Date().toLocaleDateString([], { month: "short", day: "numeric" })}`;
  const p = { id: uid(), lng, lat, ele: ele ?? null, name, kind, notes: "", time: new Date().toISOString() };
  data.pins.push(p);
  save();
  redraw();
  if (edit) editPin(p.id);
  else render();
  if (p.ele == null) {   // placed on the map: take the ground height from the terrain
    elevation(lng, lat, { load: false }).then((h) => {
      if (h == null) return;
      p.ele = Math.round(h * 10) / 10;
      save();
      if (editing === p.id) $("#pin-where").textContent = `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)} · ${Math.round(p.ele * 3.28084).toLocaleString()} ft`;
    });
  }
}

function editPin(id) {
  const p = data.pins.find((x) => x.id === id);
  if (!p) return;
  editing = id;
  ui.openSheet("sheet-marks");
  const ed = $("#pin-editor");
  ed.hidden = false;
  $("#pin-name").value = p.name;
  $("#pin-kind").value = p.kind;
  $("#pin-notes").value = p.notes || "";
  $("#pin-where").textContent = `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}${p.ele != null ? ` · ${Math.round(p.ele * 3.28084).toLocaleString()} ft` : ""}`;
  $("#sheet-marks").scrollTop = 0;
}

function closeEditor() {
  editing = null;
  $("#pin-editor").hidden = true;
}

function startPlacing() {
  $("#sheet-marks").hidden = true;
  $("#crosshair").hidden = false;
  $("#place-bar").hidden = false;
}
function stopPlacing() {
  $("#crosshair").hidden = true;
  $("#place-bar").hidden = true;
}

function pinMyLocation(btn, kind = "other") {
  if (!navigator.geolocation) return ui.toast("This browser has no GPS access.");
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = "Finding you…"; }
  const done = () => { if (btn) { btn.disabled = false; btn.textContent = label; } };
  navigator.geolocation.getCurrentPosition((pos) => {
    done();
    const c = pos.coords;
    lastPos = [c.longitude, c.latitude];
    if (c.accuracy > 100) ui.toast(`GPS is rough (±${Math.round(c.accuracy * 3.28084)} ft); pin placed anyway.`);
    else if (kind === "truck") ui.toast("Truck pinned. Tap Back to truck to find your way to it.");
    addPin(c.longitude, c.latitude, null, kind, kind === "other");
  }, (e) => {
    done();
    ui.toast(e.code === 1 ? "Location permission is off for this app." : "Couldn't get a GPS fix. Try again in the open.");
  }, { enableHighAccuracy: true, timeout: 30000, maximumAge: 5000 });
}

// ------------------------------------------------------------------ navigate
function navigateTo(id) {
  const p = data.pins.find((x) => x.id === id);
  if (p) ui.navigate({ lng: p.lng, lat: p.lat, name: p.name, ele: p.ele });
}

/** The latest truck pin, or null. */
export function truckPin() {
  const trucks = data.pins.filter((p) => p.kind === "truck");
  return trucks.length ? trucks.reduce((a, b) => (a.time > b.time ? a : b)) : null;
}

function backToTruck() {
  const trucks = data.pins.filter((p) => p.kind === "truck");
  if (trucks.length) return navigateTo(trucks.reduce((a, b) => (a.time > b.time ? a : b)).id);
  ui.toast("No truck pin yet. Pin it where you park, before you walk in.",
    { label: "Pin truck here", run: () => { $("#toast").hidden = true; pinMyLocation(null, "truck"); } });
}

// ------------------------------------------------------------------ share pins by link / QR code
// The pins ride in the link's #fragment, which browsers never send to a server: the link only opens the
// app, which reads the pins on the phone. Compressed where the browser can, so more fit in a QR code.
const SHARE_KEY = "pins=";

const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

async function shareLink(pins) {
  const rows = pins.map((p) => [p.name, p.kind, +p.lat.toFixed(5), +p.lng.toFixed(5), p.ele != null ? Math.round(p.ele) : null, p.notes || ""]);
  const raw = new TextEncoder().encode(JSON.stringify(rows));
  let payload = `j.${b64u(raw)}`;
  if (typeof CompressionStream !== "undefined") {
    try { payload = `z.${b64u(await pipe(raw, new CompressionStream("deflate-raw")))}`; } catch { /* keep plain */ }
  }
  return `${location.origin}${location.pathname}#${SHARE_KEY}${payload}`;
}

async function readShared(hash) {
  const s = hash.slice(1 + SHARE_KEY.length);
  const [kind, body] = [s.slice(0, 1), s.slice(2)];
  let bytes = unb64u(body);
  if (kind === "z") bytes = await pipe(bytes, new DecompressionStream("deflate-raw"));
  const rows = JSON.parse(new TextDecoder().decode(bytes));
  return rows.filter((r) => Array.isArray(r) && Number.isFinite(r[2]) && Number.isFinite(r[3]) && Math.abs(r[2]) <= 90 && Math.abs(r[3]) <= 180)
    .map(([name, kind, lat, lng, ele, notes]) => ({ name: String(name || "Shared pin").slice(0, 60), kind: PIN_KINDS[kind] ? kind : "other",
      lat, lng, ele: Number.isFinite(ele) ? ele : null, notes: String(notes || "").slice(0, 2000) }));
}

let sharing = [];
async function openShare(pins) {
  if (!pins.length) return ui.toast("No pins to share yet.");
  sharing = pins;
  ui.openSheet("sheet-marks");
  const box = $("#share-box");
  box.hidden = false;
  $("#share-title").textContent = pins.length === 1 ? `Share "${pins[0].name}"` : `Share ${pins.length} pins`;
  const url = await shareLink(pins);
  box.dataset.url = url;
  const qrEl = $("#share-qr");
  try {
    const qr = window.qrcode(0, "L");
    qr.addData(url);
    qr.make();
    const cells = qr.getModuleCount();
    qrEl.innerHTML = qr.createSvgTag({ cellSize: Math.max(2, Math.floor(260 / (cells + 8))), margin: 4, scalable: false });
    $("#share-msg").textContent = "Your partner scans this with their phone's camera, or you send the link. It opens this map and asks before adding the pins.";
  } catch {
    qrEl.innerHTML = "";
    $("#share-msg").textContent = "Too many pins for one QR code. Send the link instead, or share fewer pins.";
  }
  box.scrollIntoView({ block: "nearest" });
}

async function sendShareLink() {
  const url = $("#share-box").dataset.url;
  const title = sharing.length === 1 ? sharing[0].name : `${sharing.length} hunting pins`;
  if (navigator.share) {
    try { await navigator.share({ title, url }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  try {
    await navigator.clipboard.writeText(url);
    ui.toast("Link copied. Paste it into a text message.");
  } catch {
    prompt("Copy this link:", url);
  }
}

/** Called at startup: a shared-pins link opened the app. */
export async function receiveShared() {
  if (!location.hash.startsWith(`#${SHARE_KEY}`)) return;
  const hash = location.hash;
  history.replaceState(null, "", location.pathname + location.search);
  let pins;
  try { pins = await readShared(hash); } catch { return ui.toast("That shared-pins link is damaged or cut off."); }
  const known = new Set(data.pins.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)},${p.name}`));
  const fresh = pins.filter((p) => !known.has(`${p.lat.toFixed(5)},${p.lng.toFixed(5)},${p.name}`));
  if (!fresh.length) return ui.toast(pins.length ? "You already have the shared pins." : "The shared link has no pins.");
  const xs = fresh.map((p) => p.lng), ys = fresh.map((p) => p.lat);
  map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: 80, maxZoom: 14, duration: 0 });
  ui.toast(`Someone shared ${fresh.length} pin${fresh.length > 1 ? "s" : ""}: ${fresh.slice(0, 3).map((p) => p.name).join(", ")}${fresh.length > 3 ? "…" : ""}`, {
    label: `Add ${fresh.length > 1 ? "them" : "it"}`, ms: 120000, run: () => {
      $("#toast").hidden = true;
      for (const p of fresh) data.pins.push({ id: uid(), ...p, notes: p.notes, time: new Date().toISOString() });
      save(); redraw(); render();
      ui.toast(`Added ${fresh.length} shared pin${fresh.length > 1 ? "s" : ""}.`);
    } });
}

// ------------------------------------------------------------------ recording
async function keepAwake() {
  try {
    if ("wakeLock" in navigator && rec) rec.wakeLock = await navigator.wakeLock.request("screen");
  } catch { /* not allowed right now */ }
}

function startRecording(resume) {
  if (!navigator.geolocation) return ui.toast("This browser has no GPS access.");
  let track = resume ? data.tracks.find((t) => t.id === resume) : null;
  if (!track) {
    const d = new Date();
    track = { id: uid(), name: `Track ${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`,
      time: d.toISOString(), points: [] };
    data.tracks.push(track);
    save();
  }
  localStorage.setItem(REC_KEY, track.id);
  rec = { track, watchId: null, wakeLock: null, lastSave: 0 };
  rec.watchId = navigator.geolocation.watchPosition(onFix, (e) => {
    if (e.code === 1) { ui.toast("Location permission is off for this app."); stopRecording(); }
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 60000 });
  keepAwake();
  redraw();
  renderRec();
}

function onFix(pos) {
  const c = pos.coords;
  lastPos = [c.longitude, c.latitude];
  if (!rec || c.accuracy > 40) return;          // skip rough fixes
  const pts = rec.track.points;
  const p = [+c.longitude.toFixed(6), +c.latitude.toFixed(6), c.altitude != null ? +c.altitude.toFixed(1) : null, pos.timestamp];
  if (pts.length && metres(pts[pts.length - 1], p) < Math.max(5, c.accuracy / 2)) return;  // standing still
  pts.push(p);
  if (Date.now() - rec.lastSave > 15000) { save(); rec.lastSave = Date.now(); }
  redraw();
  renderRec();
}

function stopRecording() {
  if (!rec) return;
  navigator.geolocation.clearWatch(rec.watchId);
  rec.wakeLock?.release?.().catch(() => {});
  const t = rec.track;
  rec = null;
  localStorage.removeItem(REC_KEY);
  if (t.points.length < 2) data.tracks = data.tracks.filter((x) => x !== t);
  save();
  redraw();
  render();
  if (t.points.length >= 2) ui.toast(`Saved ${t.name}: ${fmtDist(trackStats(t).dist)}.`);
}

function renderRec() {
  const btn = $("#rec-btn");
  const st = $("#rec-stats");
  if (!rec) {
    btn.textContent = "Start recording";
    btn.classList.remove("danger");
    st.textContent = "";
    $("#btn-marks").classList.remove("rec");
    return;
  }
  btn.textContent = "Stop and save";
  btn.classList.add("danger");
  $("#btn-marks").classList.add("rec");
  const s = trackStats(rec.track);
  st.textContent = `Recording · ${fmtDist(s.dist)}${s.dur ? ` · ${fmtDur(s.dur)}` : ""}${s.gain ? ` · ${Math.round(s.gain * 3.28084)} ft climbed` : ""} · ${rec.track.points.length} points`;
}

// ------------------------------------------------------------------ lists
function render() {
  renderRec();
  const pins = $("#pin-list");
  pins.innerHTML = data.pins.length ? "" : `<li class="muted small">No pins yet.</li>`;
  for (const p of [...data.pins].reverse()) {
    const li = document.createElement("li");
    const away = lastPos ? ` · ${fmtDist(metres(lastPos, [p.lng, p.lat]))}` : "";
    li.innerHTML = `<i style="background:${PIN_KINDS[p.kind]?.[1] || "#fff"}"></i>
      <span class="grow"><b>${esc(p.name)}</b><br><span class="small">${esc(PIN_KINDS[p.kind]?.[0] || "")} · ${new Date(p.time).toLocaleDateString()}${away}</span></span>
      <button class="btn secondary" data-nav aria-label="Navigate to ${esc(p.name)}">Nav</button>
      <button class="btn secondary" data-go>Go</button><button class="btn secondary" data-edit>Edit</button>`;
    li.querySelector("[data-nav]").onclick = () => navigateTo(p.id);
    li.querySelector("[data-go]").onclick = () => { $("#sheet-marks").hidden = true; map.flyTo({ center: [p.lng, p.lat], zoom: Math.max(map.getZoom(), 15) }); };
    li.querySelector("[data-edit]").onclick = () => editPin(p.id);
    pins.append(li);
  }
  const tracks = $("#track-list");
  const saved = data.tracks.filter((t) => t !== rec?.track);
  tracks.innerHTML = saved.length ? "" : `<li class="muted small">No tracks yet.</li>`;
  for (const t of [...saved].reverse()) {
    const s = trackStats(t);
    const li = document.createElement("li");
    li.innerHTML = `<i class="ln" style="background:${TRACK_COLOR}"></i>
      <span class="grow"><b>${esc(t.name)}</b><br><span class="small">${new Date(t.time).toLocaleDateString()} · ${fmtDist(s.dist)}${s.dur ? ` · ${fmtDur(s.dur)}` : ""}</span></span>
      <button class="btn secondary" data-go>Go</button><button class="btn secondary" data-prof aria-label="Elevation profile">⛰</button>
      <button class="btn secondary" data-ren>Rename</button><button class="btn secondary" data-del aria-label="Delete track">✕</button>`;
    li.querySelector("[data-prof]").onclick = () => {
      $("#sheet-marks").hidden = true;
      li.querySelector("[data-go]").click();
      profileOf(t);
    };
    li.querySelector("[data-go]").onclick = () => {
      const xs = t.points.map((p) => p[0]), ys = t.points.map((p) => p[1]);
      $("#sheet-marks").hidden = true;
      map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: 50, maxZoom: 16 });
    };
    li.querySelector("[data-ren]").onclick = () => {
      const name = prompt("Track name", t.name);
      if (name && name.trim()) { t.name = name.trim(); save(); render(); }
    };
    li.querySelector("[data-del]").onclick = () => {
      if (!confirm(`Delete "${t.name}"? This can't be undone.`)) return;
      data.tracks = data.tracks.filter((x) => x !== t);
      save(); redraw(); render();
    };
    tracks.append(li);
  }
}

// ------------------------------------------------------------------ GPX
const xmlEsc = (s) => String(s ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));

export function toGpx() {
  const wpts = data.pins.map((p) => `  <wpt lat="${p.lat}" lon="${p.lng}">${p.ele != null ? `<ele>${p.ele}</ele>` : ""}<time>${p.time}</time>` +
    `<name>${xmlEsc(p.name)}</name>${p.notes ? `<desc>${xmlEsc(p.notes)}</desc>` : ""}<type>${xmlEsc(PIN_KINDS[p.kind]?.[0] || "Other")}</type></wpt>`);
  const trks = data.tracks.filter((t) => t.points.length > 1).map((t) => `  <trk><name>${xmlEsc(t.name)}</name><trkseg>\n` +
    t.points.map((p) => `    <trkpt lat="${p[1]}" lon="${p[0]}">${p[2] != null ? `<ele>${p[2]}</ele>` : ""}${p[3] ? `<time>${new Date(p[3]).toISOString()}</time>` : ""}</trkpt>`).join("\n") +
    `\n  </trkseg></trk>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Hunting Map" xmlns="http://www.topografix.com/GPX/1/1">\n` +
    [...wpts, ...trks].join("\n") + `\n</gpx>\n`;
}

async function exportGpx() {
  if (!data.pins.length && !data.tracks.length) return ui.toast("No pins or tracks to export yet.");
  const name = `hunting-map-${new Date().toISOString().slice(0, 10)}.gpx`;
  const file = new File([toGpx()], name, { type: "application/gpx+xml" });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function importGpx(file) {
  try {
    const doc = new DOMParser().parseFromString(await file.text(), "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("not a GPX file");
    const txt = (el, tag) => el.getElementsByTagName(tag)[0]?.textContent?.trim() || "";
    const num = (el, tag) => { const v = parseFloat(txt(el, tag)); return Number.isFinite(v) ? v : null; };
    const known = new Set(data.pins.map((p) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)},${p.name}`));
    let pins = 0, tracks = 0;
    for (const w of doc.getElementsByTagName("wpt")) {
      const lat = +w.getAttribute("lat"), lng = +w.getAttribute("lon");
      const name = txt(w, "name") || `Pin ${data.pins.length + 1}`;
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || known.has(`${lat.toFixed(6)},${lng.toFixed(6)},${name}`)) continue;
      const type = txt(w, "type").toLowerCase();
      const kind = Object.entries(PIN_KINDS).find(([, [label]]) => label.toLowerCase() === type)?.[0] || "other";
      data.pins.push({ id: uid(), lat, lng, ele: num(w, "ele"), name, kind, notes: txt(w, "desc") || txt(w, "cmt"),
        time: txt(w, "time") || new Date().toISOString() });
      pins++;
    }
    for (const [outer, inner] of [["trk", "trkpt"], ["rte", "rtept"]]) {
      for (const t of doc.getElementsByTagName(outer)) {
        const points = [...t.getElementsByTagName(inner)].map((p) => {
          const tm = Date.parse(txt(p, "time"));
          return [+p.getAttribute("lon"), +p.getAttribute("lat"), num(p, "ele"), Number.isFinite(tm) ? tm : null];
        }).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
        if (points.length < 2) continue;
        data.tracks.push({ id: uid(), name: txt(t, "name") || `Imported ${outer === "rte" ? "route" : "track"}`,
          time: points[0][3] ? new Date(points[0][3]).toISOString() : new Date().toISOString(), points });
        tracks++;
      }
    }
    save(); redraw(); render();
    ui.toast(`Imported ${pins} pin(s) and ${tracks} track(s) from ${file.name}.`);
  } catch (e) {
    ui.toast(`Couldn't read ${file.name}: ${e.message}`);
  }
}

// ------------------------------------------------------------------ setup
export function setPosition(coords) {
  lastPos = [coords.longitude, coords.latitude];
}

export function onSheetOpen() {
  render();
}

export function init(theMap, theUi) {
  map = theMap;
  ui = theUi;
  const kinds = $("#pin-kind");
  kinds.innerHTML = Object.entries(PIN_KINDS).map(([k, [label]]) => `<option value="${k}">${esc(label)}</option>`).join("");

  $("#pin-center").onclick = startPlacing;
  $("#pin-gps").onclick = (e) => pinMyLocation(e.currentTarget);
  $("#truck-btn").onclick = backToTruck;
  $("#truck-pin").onclick = (e) => pinMyLocation(e.currentTarget, "truck");
  $("#share-all").onclick = () => openShare(data.pins);
  $("#share-send").onclick = sendShareLink;
  $("#share-close").onclick = () => ($("#share-box").hidden = true);
  $("#place-ok").onclick = () => { stopPlacing(); const c = map.getCenter(); addPin(c.lng, c.lat, null); };
  $("#place-cancel").onclick = stopPlacing;

  $("#pin-save").onclick = () => {
    const p = data.pins.find((x) => x.id === editing);
    if (p) {
      p.name = $("#pin-name").value.trim() || p.name;
      p.kind = $("#pin-kind").value;
      p.notes = $("#pin-notes").value.trim();
      save(); redraw();
    }
    closeEditor(); render();
  };
  $("#pin-delete").onclick = () => {
    const p = data.pins.find((x) => x.id === editing);
    if (p && !confirm(`Delete "${p.name}"? This can't be undone.`)) return;
    data.pins = data.pins.filter((x) => x.id !== editing);
    save(); redraw(); closeEditor(); render();
  };
  $("#pin-cancel").onclick = () => { closeEditor(); render(); };

  $("#rec-btn").onclick = () => (rec ? stopRecording() : startRecording());
  $("#gpx-export").onclick = exportGpx;
  $("#gpx-import").onchange = (e) => { const f = e.target.files[0]; if (f) importGpx(f); e.target.value = ""; };

  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && rec) keepAwake(); });

  const unfinished = localStorage.getItem(REC_KEY);
  if (unfinished && data.tracks.some((t) => t.id === unfinished)) {
    ui.toast("A track was still recording when the app closed.", { label: "Keep recording", run: () => startRecording(unfinished) });
    localStorage.removeItem(REC_KEY);
  }
}
