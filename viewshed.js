// Viewshed: what ground can be seen from a spot, worked out from the 3D terrain (lidar where we have it).
// A radial line-of-sight sweep on the terrain grid at zoom 13 (~14 m cells), with the earth's curvature.
// Ground counts as seen if an animal standing there (1.5 m) would show above whatever is in between.
// Trees aren't in the lidar ground model, so timber hides more than this shows.
import { heightGrid } from "./elevation.js";

const EYE = 1.7, TARGET = 1.5, EARTH_R = 6371000, REFRACTION = 0.13;
const SRC = "viewshed", LAYER = "viewshed";
let map, ui;
let current = null;

export function init(theMap, theUi) {
  map = theMap;
  ui = theUi;
  document.querySelector("#view-clear").onclick = clear;
  document.querySelectorAll("[data-view-radius]").forEach((b) => (b.onclick = () => {
    if (current) run(current.lng, current.lat, +b.dataset.viewRadius);
  }));
}

/** Re-adds the overlay after the style is rebuilt. */
export function addLayers() {
  if (current?.image) draw(current);
}

function mercToLngLat(px, py, z, size) {
  const n = size * 2 ** z;
  const lng = (px / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / n))) * 180) / Math.PI;
  return [lng, lat];
}

function sweep(g, radiusPx) {
  const { w, h, data, cx, cy, mPerPx } = g;
  const seen = new Uint8Array(w * h);           // 0 outside radius / no data, 1 hidden, 2 seen
  const eye = data[cy * w + cx] + EYE;
  if (!Number.isFinite(eye)) return null;
  const rays = Math.ceil(2 * Math.PI * radiusPx * 1.2);
  const curve = (d) => ((1 - REFRACTION) * d * d) / (2 * EARTH_R);
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * 2 * Math.PI, dx = Math.cos(a), dy = Math.sin(a);
    let maxSlope = -Infinity;
    for (let s = 1; s <= radiusPx; s++) {
      const x = Math.round(cx + dx * s), y = Math.round(cy + dy * s);
      if (x < 0 || y < 0 || x >= w || y >= h) break;
      const k = y * w + x, z = data[k];
      if (!Number.isFinite(z)) continue;
      const d = s * mPerPx, drop = curve(d);
      const ground = (z - drop - eye) / d, top = (z + TARGET - drop - eye) / d;
      if (top >= maxSlope) seen[k] = 2; else if (!seen[k]) seen[k] = 1;
      if (ground > maxSlope) maxSlope = ground;
    }
  }
  seen[cy * w + cx] = 2;
  return seen;
}

function toImage(g, seen) {
  const { w, h } = g;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(w, h);
  let n = 0;
  for (let k = 0; k < w * h; k++) {
    const o = k * 4;
    if (seen[k] === 2) { img.data.set([255, 214, 0, 120], o); n++; }
    else if (seen[k] === 1) img.data.set([0, 0, 0, 95], o);
  }
  ctx.putImageData(img, 0, 0);
  return { url: canvas.toDataURL("image/png"), cells: n };
}

function draw(v) {
  if (map.getLayer(LAYER)) map.removeLayer(LAYER);
  if (map.getSource(SRC)) map.removeSource(SRC);
  map.addSource(SRC, { type: "image", url: v.image, coordinates: v.corners });
  const before = map.getLayer("marks-pins") ? "marks-pins" : undefined;
  map.addLayer({ id: LAYER, type: "raster", source: SRC, paint: { "raster-opacity": 1, "raster-fade-duration": 0,
    "raster-resampling": "nearest" } }, before);
}

export function clear() {
  current = null;
  if (map.getLayer(LAYER)) map.removeLayer(LAYER);
  if (map.getSource(SRC)) map.removeSource(SRC);
  document.querySelector("#view-bar").hidden = true;
}

export async function run(lng, lat, miles = 2) {
  const bar = document.querySelector("#view-bar"), read = document.querySelector("#view-read");
  bar.hidden = false;
  read.textContent = "Working out what you can see…";
  document.querySelectorAll("[data-view-radius]").forEach((b) => b.classList.toggle("on", +b.dataset.viewRadius === miles));
  const radius = miles * 1609.34;
  const g = await heightGrid(lng, lat, radius);
  if (!g) {
    read.textContent = "No 3D terrain here. Download the area, or connect once to load it.";
    return;
  }
  await new Promise((r) => setTimeout(r, 0));   // let the message paint before the sweep
  const radiusPx = Math.floor(radius / g.mPerPx);
  const seen = sweep(g, radiusPx);
  if (!seen) {
    read.textContent = "No ground height at this spot.";
    return;
  }
  const { url, cells } = toImage(g, seen);
  const { px0, py0, w, h, z, size } = g;
  const corners = [mercToLngLat(px0, py0, z, size), mercToLngLat(px0 + w, py0, z, size),
    mercToLngLat(px0 + w, py0 + h, z, size), mercToLngLat(px0, py0 + h, z, size)];
  current = { lng, lat, miles, image: url, corners };
  draw(current);
  const acres = (cells * g.mPerPx * g.mPerPx) / 4046.86;
  read.innerHTML = `<b>Seen from here</b> (yellow), out to ${miles} mi: about ${Math.round(acres).toLocaleString()} acres.
    <span class="small muted">Bare ground model: trees and brush block more than this shows.</span>`;
  ui.toast?.("Yellow: ground you can see from this spot. Dark: hidden behind terrain.");
}
