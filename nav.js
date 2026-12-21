// Navigate to a pin: distance, direction and height difference from where you are, with an arrow that
// turns with the phone's compass (or with the map, on phones without one), and a line on the map.
// Works offline: GPS and the compass need no signal, and heights come from the downloaded terrain.
import { elevation } from "./elevation.js";

const $ = (s) => document.querySelector(s);
const R = 6371008.8, rad = Math.PI / 180;
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

let map, ui;
let nav = null;   // { target, watchId, pos, acc, here, hereAt, heading, onOrient, orientEvent }

function metres(a, b) {
  const dLat = (b[1] - a[1]) * rad, dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function bearing(a, b) {
  const y = Math.sin((b[0] - a[0]) * rad) * Math.cos(b[1] * rad);
  const x = Math.cos(a[1] * rad) * Math.sin(b[1] * rad) - Math.sin(a[1] * rad) * Math.cos(b[1] * rad) * Math.cos((b[0] - a[0]) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}
function fmtDist(m) {
  const mi = m / 1609.344;
  return mi < 0.1 ? `${Math.round(m * 3.28084)} ft` : `${mi.toFixed(mi < 10 ? 2 : 1)} mi`;
}

// ------------------------------------------------------------------ map line
const EMPTY = { type: "FeatureCollection", features: [] };
function lineData() {
  if (!nav?.pos) return EMPTY;
  return { type: "FeatureCollection", features: [{ type: "Feature", properties: {},
    geometry: { type: "LineString", coordinates: [nav.pos, [nav.target.lng, nav.target.lat]] } },
  { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: nav.pos } }] };
}
export function addLayers() {
  if (!map || map.getSource("nav-line")) return;
  map.addSource("nav-line", { type: "geojson", data: lineData() });
  const isLine = ["==", ["geometry-type"], "LineString"];
  map.addLayer({ id: "nav-line-casing", type: "line", source: "nav-line", filter: isLine, layout: { "line-cap": "round" },
    paint: { "line-color": "#000", "line-opacity": 0.6, "line-width": 5 } });
  map.addLayer({ id: "nav-line", type: "line", source: "nav-line", filter: isLine, layout: { "line-cap": "round" },
    paint: { "line-color": "#00E5FF", "line-width": 2.5, "line-dasharray": [2, 1.5] } });
  map.addLayer({ id: "nav-you", type: "circle", source: "nav-line", filter: ["==", ["geometry-type"], "Point"],
    paint: { "circle-color": "#1E88E5", "circle-radius": 7, "circle-stroke-color": "#fff", "circle-stroke-width": 2.5 } });
}
const redrawLine = () => map?.getSource("nav-line")?.setData(lineData());

// ------------------------------------------------------------------ compass
function screenAngle() {
  return (screen.orientation?.angle ?? window.orientation ?? 0) || 0;
}
function onOrient(e) {
  let h = null;
  if (e.webkitCompassHeading != null) h = e.webkitCompassHeading;                   // iPhone: already true-ish north
  else if (e.absolute && e.alpha != null) h = (360 - e.alpha) % 360;                 // Android absolute
  if (h == null || !nav) return;
  h = (h + screenAngle()) % 360;
  // smooth the jitter, going the short way round
  if (nav.heading == null) nav.heading = h;
  else nav.heading = (nav.heading + ((((h - nav.heading) % 360) + 540) % 360 - 180) * 0.3 + 360) % 360;
  render();
}
async function startCompass() {
  try {
    if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
      if ((await DeviceOrientationEvent.requestPermission()) !== "granted") return;   // iPhone asks once
    }
  } catch { return; }
  nav.orientEvent = "ondeviceorientationabsolute" in window ? "deviceorientationabsolute" : "deviceorientation";
  addEventListener(nav.orientEvent, onOrient);
}

// ------------------------------------------------------------------ GPS
function onFix(p) {
  if (!nav) return;
  const c = p.coords;
  nav.pos = [c.longitude, c.latitude];
  nav.acc = c.accuracy;
  ui.onFix?.(c);
  redrawLine();
  render();
  // ground height where you stand, from the terrain (GPS height is often 50+ ft off)
  if (!nav.hereAt || metres(nav.hereAt, nav.pos) > 15) {
    nav.hereAt = nav.pos;
    elevation(c.longitude, c.latitude, { load: false }).then((h) => {
      if (!nav) return;
      nav.here = h ?? (c.altitude != null && c.altitudeAccuracy != null && c.altitudeAccuracy < 30 ? c.altitude : null);
      render();
    });
  }
}

// ------------------------------------------------------------------ panel
function render() {
  if (!nav) return;
  const t = nav.target, to = [t.lng, t.lat];
  $("#nav-name").textContent = t.name;
  if (!nav.pos) {
    $("#nav-read").textContent = "Finding you…";
    $("#nav-arrow").style.opacity = 0.25;
    return;
  }
  const d = metres(nav.pos, to), b = bearing(nav.pos, to);
  const here = d < Math.max(15, Math.min(nav.acc || 0, 40));
  const facing = nav.heading ?? map.getBearing();
  const arrow = $("#nav-arrow");
  arrow.style.opacity = here ? 0.25 : 1;
  arrow.style.transform = `rotate(${b - facing}deg)`;
  let climb = "";
  if (t.ele != null && nav.here != null) {
    const ft = Math.round((t.ele - nav.here) * 3.28084);
    climb = Math.abs(ft) < 20 ? " · about level" : ft > 0 ? ` · ${ft.toLocaleString()} ft up` : ` · ${(-ft).toLocaleString()} ft down`;
  }
  $("#nav-read").innerHTML = here ? "<b>You're there</b>"
    : `<b>${fmtDist(d)}</b> · ${COMPASS[Math.round(b / 45) % 8]} ${Math.round(b)}°${climb}`;
  $("#nav-note").textContent = `GPS ±${Math.round((nav.acc || 0) * 3.28084)} ft · ` +
    (nav.heading != null ? "arrow follows the phone's compass" : "no compass: arrow follows the map's north");
}

/** Navigate to { lng, lat, name, ele }. Call from a tap: iPhone only allows the compass then. */
export function start(target) {
  if (!navigator.geolocation) return ui.toast("This browser has no GPS access.");
  stop();
  nav = { target, watchId: null, pos: null, acc: null, here: null, hereAt: null, heading: null };
  $("#nav-bar").hidden = false;
  document.querySelectorAll(".sheet").forEach((s) => (s.hidden = true));
  startCompass();
  map.on("rotate", render);
  nav.watchId = navigator.geolocation.watchPosition(onFix, (e) => {
    if (e.code === 1) { ui.toast("Location permission is off for this app."); stop(); }
    else $("#nav-read").textContent = "Still looking for GPS… try in the open.";
  }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
  if (target.ele == null) {
    elevation(target.lng, target.lat, { load: false }).then((h) => { if (nav?.target === target) { target.ele = h; render(); } });
  }
  render();
}

export function stop() {
  if (!nav) return;
  navigator.geolocation.clearWatch(nav.watchId);
  if (nav.orientEvent) removeEventListener(nav.orientEvent, onOrient);
  map.off("rotate", render);
  nav = null;
  $("#nav-bar").hidden = true;
  redrawLine();
}

function showBoth() {
  if (!nav) return;
  const t = [nav.target.lng, nav.target.lat];
  if (!nav.pos) return map.flyTo({ center: t, zoom: Math.max(map.getZoom(), 14) });
  map.fitBounds([[Math.min(t[0], nav.pos[0]), Math.min(t[1], nav.pos[1])], [Math.max(t[0], nav.pos[0]), Math.max(t[1], nav.pos[1])]],
    { padding: { top: 80, bottom: 200, left: 70, right: 70 }, maxZoom: 16 });
}

export const isActive = () => !!nav;

export function init(theMap, theUi) {
  map = theMap;
  ui = theUi;
  $("#nav-stop").onclick = stop;
  $("#nav-fit").onclick = showBoth;
}

