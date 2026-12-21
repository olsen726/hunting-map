// Measure (distance and area), elevation profiles, and position search.
import { lineLength, polygonArea, densify, fmtDist, fmtFeet, fmtAcres, parseCoords, fmtUTM, fmtDMS } from "./geo.js";
import { elevations } from "./elevation.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let map, ui, ml;   // ui: { toast, addPin(lng, lat, ele, name), findPins(q), saveRoute(points, name), closeSheets() }

// ------------------------------------------------------------------ elevation profile
let profileMarker = null;

export async function showProfile(coords, title) {
  const panel = $("#profile");
  panel.hidden = false;
  $("#profile-title").textContent = title;
  $("#profile-stats").textContent = "Reading elevations…";
  $("#profile-chart").innerHTML = "";
  const pts = densify(coords, 10);
  const el = await elevations(pts.map((p) => [p[0], p[1]]));
  if (panel.hidden || $("#profile-title").textContent !== title) return;   // closed or replaced meanwhile
  const ok = el.map((v, i) => [pts[i][2], v]).filter(([, v]) => v != null);
  if (ok.length < 2) {
    $("#profile-stats").textContent = "No elevation data here. Download the area, or connect once so the app can load the 3D terrain.";
    return;
  }
  // climb and descent, ignoring wiggles under 2 m
  let up = 0, down = 0, ref = ok[0][1];
  for (const [, v] of ok) {
    if (v - ref >= 2) { up += v - ref; ref = v; } else if (ref - v >= 2) { down += ref - v; ref = v; }
  }
  const hs = ok.map(([, v]) => v);
  const lo = Math.min(...hs), hi = Math.max(...hs), dist = ok[ok.length - 1][0];
  let steepest = 0;
  for (let i = 1; i < ok.length; i++) {
    const run = ok[i][0] - ok[Math.max(0, i - 5)][0];
    if (run > 20) steepest = Math.max(steepest, Math.abs(ok[i][1] - ok[Math.max(0, i - 5)][1]) / run);
  }
  $("#profile-stats").textContent = `${fmtDist(dist)} · ↑ ${fmtFeet(up)} · ↓ ${fmtFeet(down)} · ${fmtFeet(lo)} to ${fmtFeet(hi)}` +
    (steepest ? ` · steepest ${Math.round(steepest * 100)}% grade` : "");
  draw(ok, pts, el, lo, hi, dist);
}

function draw(ok, pts, el, lo, hi, dist) {
  const box = $("#profile-chart");
  const W = Math.max(260, box.clientWidth || 320), H = 130, L = 46, B = 18, T = 8, Rr = 8;
  const pad = Math.max(10, (hi - lo) * 0.08);
  const y0 = lo - pad, y1 = hi + pad;
  const X = (d) => L + (d / dist) * (W - L - Rr), Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const line = ok.map(([d, v], i) => `${i ? "L" : "M"}${X(d).toFixed(1)},${Y(v).toFixed(1)}`).join("");
  const area = `${line}L${X(dist).toFixed(1)},${H - B}L${X(0).toFixed(1)},${H - B}Z`;
  const ft = (v) => Math.round(v * 3.28084).toLocaleString();
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Elevation profile">
    <path d="${area}" fill="rgba(255,140,26,.25)"/><path d="${line}" fill="none" stroke="#ff8c1a" stroke-width="2"/>
    <line x1="${L}" x2="${W - Rr}" y1="${Y(hi)}" y2="${Y(hi)}" stroke="rgba(255,255,255,.15)"/>
    <line x1="${L}" x2="${W - Rr}" y1="${Y(lo)}" y2="${Y(lo)}" stroke="rgba(255,255,255,.15)"/>
    <text x="${L - 4}" y="${Y(hi) + 4}" text-anchor="end" class="ax">${ft(hi)}</text>
    <text x="${L - 4}" y="${Y(lo) + 4}" text-anchor="end" class="ax">${ft(lo)}</text>
    <text x="${L}" y="${H - 4}" class="ax">0</text>
    <text x="${W - Rr}" y="${H - 4}" text-anchor="end" class="ax">${esc(fmtDist(dist))}</text>
    <line id="pf-cursor" x1="0" x2="0" y1="${T}" y2="${H - B}" stroke="#fff" stroke-width="1" visibility="hidden"/>
    <text id="pf-read" x="${L + 6}" y="${T + 12}" class="ax read"></text>
  </svg>`;
  const svg = box.querySelector("svg");
  const move = (ev) => {
    const r = svg.getBoundingClientRect();
    const x = ((ev.clientX - r.left) / r.width) * W;
    const d = Math.min(Math.max((x - L) / (W - L - Rr), 0), 1) * dist;
    let i = 0;
    while (i < pts.length - 1 && pts[i][2] < d) i++;
    const v = el[i];
    const cur = svg.querySelector("#pf-cursor");
    cur.setAttribute("x1", X(pts[i][2])); cur.setAttribute("x2", X(pts[i][2])); cur.setAttribute("visibility", "visible");
    svg.querySelector("#pf-read").textContent = `${fmtDist(pts[i][2])}${v != null ? ` · ${ft(v)} ft` : ""}`;
    const at = [pts[i][0], pts[i][1]];
    if (!profileMarker) {
      const dot = document.createElement("div");
      dot.className = "profile-dot";
      profileMarker = new ml.Marker({ element: dot }).setLngLat(at).addTo(map);
    } else profileMarker.setLngLat(at);
  };
  svg.addEventListener("pointermove", move);
  svg.addEventListener("pointerdown", move);
}

function closeProfile() {
  $("#profile").hidden = true;
  profileMarker?.remove();
  profileMarker = null;
}

// ------------------------------------------------------------------ measure
let measuring = false;
let mpts = [];
const MEASURE_COLOR = "#FFEA00";

export const isMeasuring = () => measuring;

function measureData() {
  const feats = [];
  if (mpts.length >= 3) feats.push({ type: "Feature", properties: { k: "area" },
    geometry: { type: "Polygon", coordinates: [[...mpts, mpts[0]]] } });
  if (mpts.length >= 2) feats.push({ type: "Feature", properties: { k: "line" }, geometry: { type: "LineString", coordinates: mpts } });
  mpts.forEach((p, i) => feats.push({ type: "Feature", properties: { k: "pt", i }, geometry: { type: "Point", coordinates: p } }));
  return { type: "FeatureCollection", features: feats };
}

export function addLayers() {
  if (!map || map.getSource("measure")) return;
  map.addSource("measure", { type: "geojson", data: measureData() });
  map.addLayer({ id: "measure-area", type: "fill", source: "measure", filter: ["==", ["get", "k"], "area"],
    paint: { "fill-color": MEASURE_COLOR, "fill-opacity": 0.12 } });
  map.addLayer({ id: "measure-line-casing", type: "line", source: "measure", filter: ["==", ["get", "k"], "line"],
    paint: { "line-color": "#000", "line-width": 5, "line-opacity": 0.5 } });
  map.addLayer({ id: "measure-line", type: "line", source: "measure", filter: ["==", ["get", "k"], "line"],
    paint: { "line-color": MEASURE_COLOR, "line-width": 2.5, "line-dasharray": [3, 1.5] } });
  map.addLayer({ id: "measure-pts", type: "circle", source: "measure", filter: ["==", ["get", "k"], "pt"],
    paint: { "circle-color": MEASURE_COLOR, "circle-radius": 5, "circle-stroke-color": "#000", "circle-stroke-width": 1.5 } });
}

function redrawMeasure() {
  map.getSource("measure")?.setData(measureData());
  const n = mpts.length;
  let txt = "Tap the map to add points.";
  if (n === 1) txt = "1 point. Tap the next one.";
  if (n >= 2) {
    txt = `${fmtDist(lineLength(mpts))} along ${n} points`;
    if (n >= 3) txt += ` · encloses ${fmtAcres(polygonArea(mpts))}`;
  }
  $("#measure-read").textContent = txt;
  $("#measure-undo").disabled = !n;
  $("#measure-profile").disabled = n < 2;
  $("#measure-save").disabled = n < 2;
}

function startMeasure() {
  ui.closeSheets();
  closeSearch();
  measuring = true;
  mpts = [];
  $("#measure-bar").hidden = false;
  $("#btn-measure").classList.add("on");
  map.getCanvas().style.cursor = "crosshair";
  redrawMeasure();
}

function stopMeasure() {
  measuring = false;
  mpts = [];
  $("#measure-bar").hidden = true;
  $("#btn-measure").classList.remove("on");
  map.getCanvas().style.cursor = "";
  map.getSource("measure")?.setData(measureData());
}

// ------------------------------------------------------------------ search
let searchMarker = null;

function openSearch() {
  if (measuring) stopMeasure();
  ui.closeSheets();
  $("#search-bar").hidden = false;
  $("#search-input").focus();
}
function closeSearch() {
  $("#search-bar").hidden = true;
  $("#search-msg").textContent = "";
}

async function runSearch() {
  const q = $("#search-input").value.trim();
  if (!q) return;
  const c = parseCoords(q);
  if (c) {
    closeSearch();
    goTo(c.lng, c.lat, c.note ? `(${c.note})` : "");
    return;
  }
  const pins = ui.findPins(q);
  if (pins.length) {
    closeSearch();
    const p = pins[0];
    map.flyTo({ center: [p.lng, p.lat], zoom: Math.max(map.getZoom(), 15) });
    if (pins.length > 1) ui.toast(`${pins.length} pins match; showing "${p.name}".`);
    return;
  }
  $("#search-msg").textContent = "No match. Type coordinates (45.27, -115.75 · 45 16 12 N 115 45 13 W · 11T 600123 5013456) or a pin name.";
}

async function goTo(lng, lat, note) {
  map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 14) });
  searchMarker?.remove();
  const dot = document.createElement("div");
  dot.className = "search-dot";
  searchMarker = new ml.Marker({ element: dot }).setLngLat([lng, lat]).addTo(map);
  const html = `<div class="info"><section><div class="kind">Searched position ${esc(note)}</div>
    <div class="title">${lat.toFixed(5)}, ${lng.toFixed(5)}</div>
    <div class="small">${esc(fmtDMS(lng, lat))}<br>UTM ${esc(fmtUTM(lng, lat))}<br><span class="elev">Elevation…</span></div>
    <div class="row" style="margin-top:6px"><button class="btn secondary" data-pin>Pin here</button>
    <button class="btn secondary" data-clear>Remove</button></div></section></div>`;
  const popup = new ml.Popup({ maxWidth: "300px", focusAfterOpen: false, offset: 12 }).setLngLat([lng, lat]).setHTML(html).addTo(map);
  const el = popup.getElement();
  const [h] = await elevations([[lng, lat]]);
  const e = el.querySelector(".elev");
  if (e) e.textContent = h != null ? `Elevation ${fmtFeet(h)}` : "Elevation not available here";
  el.querySelector("[data-pin]").onclick = () => { popup.remove(); searchMarker?.remove(); ui.addPin(lng, lat, h); };
  el.querySelector("[data-clear]").onclick = () => { popup.remove(); searchMarker?.remove(); searchMarker = null; };
}

// ------------------------------------------------------------------ tap info: coordinates and elevation
export function coordsHtml(lng, lat) {
  return `<div class="coords">${lat.toFixed(5)}, ${lng.toFixed(5)}<br>${esc(fmtDMS(lng, lat))}<br>UTM ${esc(fmtUTM(lng, lat))}
    <br><span class="elev">Elevation…</span></div>
    <div class="row" style="margin-top:6px"><button class="btn secondary" data-viewshed>What can I see from here?</button>
      <button class="btn secondary" data-route>Easiest route…</button></div>`;
}
export async function fillElevation(el, lng, lat) {
  const [h] = await elevations([[lng, lat]], { load: false });
  const e = el.querySelector(".coords .elev");
  if (e) e.textContent = h != null ? `Elevation ${fmtFeet(h)}` : "";
}

// ------------------------------------------------------------------ setup
export function init(theMap, maplibre, theUi) {
  map = theMap;
  ml = maplibre;
  ui = theUi;
  $("#btn-measure").onclick = () => (measuring ? stopMeasure() : startMeasure());
  $("#measure-done").onclick = stopMeasure;
  $("#measure-undo").onclick = () => { mpts.pop(); redrawMeasure(); };
  $("#measure-profile").onclick = () => showProfile(mpts.slice(), "Measured line");
  $("#measure-save").onclick = () => {
    const name = prompt("Save as a route named", `Route ${new Date().toLocaleDateString()}`);
    if (!name) return;
    ui.saveRoute(mpts.slice(), name.trim());
    stopMeasure();
  };
  map.on("click", (e) => {
    if (!measuring) return;
    mpts.push([+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)]);
    redrawMeasure();
  });
  $("#profile-close").onclick = closeProfile;
  $("#btn-search").onclick = () => ($("#search-bar").hidden ? openSearch() : closeSearch());
  $("#search-form").onsubmit = (e) => { e.preventDefault(); runSearch(); };
  $("#search-close").onclick = closeSearch;
}
