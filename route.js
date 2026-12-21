// Easiest walking route between two spots (e.g. a kill site and the truck), worked out on the phone from
// the 3D terrain: a least-time search over the height grid using Tobler's hiking function, faster on
// roads and trails, avoiding cliffs. Works offline once the area is downloaded.
import { heightGrid } from "./elevation.js";

const SRC = "route";
const MAX_M = 8000;            // straight-line limit (about 5 miles)
const OFF_TRAIL = 0.6;         // walking speed off trail, as a share of on-trail speed
const CLIFF = 0.9;             // rise over run (42°) beyond which ground counts as near-impassable
const $ = (s) => document.querySelector(s);

let map, ui, last = null;   // last: { from, to, coords, stats, toName }

const R = 6371008.8, rad = Math.PI / 180;
function metres(a, b) {
  const dLat = (b[1] - a[1]) * rad, dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const fmtMi = (m) => `${(m / 1609.344).toFixed(m < 16093 ? 2 : 1)} mi`;
const fmtH = (h) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${Math.floor(h)} h ${Math.round((h % 1) * 60)} min`);

function lngLatToPx(lng, lat, z, size) {
  const n = size * 2 ** z, r = lat * rad;
  return [((lng + 180) / 360) * n, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n];
}
function pxToLngLat(px, py, z, size) {
  const n = size * 2 ** z;
  return [(px / n) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / n))) * 180) / Math.PI];
}

// ------------------------------------------------------------------ map layer
const EMPTY = { type: "FeatureCollection", features: [] };
function data() {
  if (!last) return EMPTY;
  return { type: "FeatureCollection", features: [
    { type: "Feature", properties: { k: "line" }, geometry: { type: "LineString", coordinates: last.coords } },
    { type: "Feature", properties: { k: "end" }, geometry: { type: "Point", coordinates: last.coords[0] } },
    { type: "Feature", properties: { k: "end" }, geometry: { type: "Point", coordinates: last.coords[last.coords.length - 1] } }] };
}
export function addLayers() {
  if (!map || map.getSource(SRC)) return;
  map.addSource(SRC, { type: "geojson", data: data() });
  const line = ["==", ["get", "k"], "line"];
  map.addLayer({ id: "route-casing", type: "line", source: SRC, filter: line, layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#000", "line-opacity": 0.6, "line-width": 7 } });
  map.addLayer({ id: "route-line", type: "line", source: SRC, filter: line, layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#76FF03", "line-width": 3.5 } });
  map.addLayer({ id: "route-ends", type: "circle", source: SRC, filter: ["==", ["get", "k"], "end"],
    paint: { "circle-color": "#76FF03", "circle-radius": 6, "circle-stroke-color": "#000", "circle-stroke-width": 2 } });
}
const redraw = () => map?.getSource(SRC)?.setData(data());

// ------------------------------------------------------------------ roads and trails onto the grid
function burnPaths(g, onPath) {
  const { px0, py0, w, h, z, size } = g;
  let feats = [];
  for (const layer of ["roads", "trails"]) {
    try { feats = feats.concat(map.querySourceFeatures("base", { sourceLayer: layer })); } catch { /* no base map */ }
  }
  let n = 0;
  const plot = (x, y) => { if (x >= 0 && y >= 0 && x < w && y < h) onPath[y * w + x] = 1; };
  for (const f of feats) {
    const lines = f.geometry.type === "LineString" ? [f.geometry.coordinates]
      : f.geometry.type === "MultiLineString" ? f.geometry.coordinates : [];
    for (const ln of lines) {
      for (let i = 1; i < ln.length; i++) {
        const [ax, ay] = lngLatToPx(ln[i - 1][0], ln[i - 1][1], z, size), [bx, by] = lngLatToPx(ln[i][0], ln[i][1], z, size);
        const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
        for (let s = 0; s <= steps; s++) plot(Math.round(ax + ((bx - ax) * s) / steps - px0), Math.round(ay + ((by - ay) * s) / steps - py0));
      }
      n++;
    }
  }
  return n;
}

// ------------------------------------------------------------------ least-time search
class Heap {   // min-heap of (cost, index)
  constructor(n) { this.c = new Float64Array(n); this.i = new Int32Array(n); this.n = 0; }
  push(c, i) {
    if (this.n >= this.c.length) {
      const c2 = new Float64Array(this.c.length * 2), i2 = new Int32Array(this.c.length * 2);
      c2.set(this.c); i2.set(this.i); this.c = c2; this.i = i2;
    }
    let k = this.n++;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (this.c[p] <= c) break;
      this.c[k] = this.c[p]; this.i[k] = this.i[p]; k = p;
    }
    this.c[k] = c; this.i[k] = i;
  }
  pop() {   // returns index; cost in this.top
    const ri = this.i[0];
    this.top = this.c[0];
    const c = this.c[--this.n], i = this.i[this.n];
    let k = 0;
    for (;;) {
      let m = 2 * k + 1;
      if (m >= this.n) break;
      if (m + 1 < this.n && this.c[m + 1] < this.c[m]) m++;
      if (this.c[m] >= c) break;
      this.c[k] = this.c[m]; this.i[k] = this.i[m]; k = m;
    }
    this.c[k] = c; this.i[k] = i;
    return ri;
  }
}

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

function search(g, onPath, s, t) {
  const { w, h, data, mPerPx } = g;
  const N = w * h;
  const best = new Float64Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  const heap = new Heap(1 << 16);
  best[s] = 0;
  heap.push(0, s);
  const [tx, ty] = [t % w, Math.floor(t / w)];
  const vmax = 6 / 3.6;   // faster than anyone walks, m/s: keeps the A* estimate from overestimating
  while (heap.n) {
    const a = heap.pop();
    if (a === t) break;
    if (done[a]) continue;
    done[a] = 1;
    const ax = a % w, ay = (a - ax) / w, ha = data[a];
    for (const [dx, dy] of DIRS) {
      const bx = ax + dx, by = ay + dy;
      if (bx < 0 || by < 0 || bx >= w || by >= h) continue;
      const b = by * w + bx, hb = data[b];
      if (!Number.isFinite(hb)) continue;
      const run = (dx && dy ? Math.SQRT2 : 1) * mPerPx;
      const rise = hb - ha, grade = rise / run;
      let v = 6 * Math.exp(-3.5 * Math.abs(grade + 0.05)) / 3.6;            // Tobler, m/s
      if (!(onPath[a] && onPath[b])) v *= OFF_TRAIL;
      if (Math.abs(grade) > CLIFF) v *= 0.03;
      const c = best[a] + Math.hypot(run, rise) / v;
      if (c < best[b]) {
        best[b] = c;
        from[b] = a;
        heap.push(c + (Math.hypot(bx - tx, by - ty) * mPerPx) / vmax, b);  // A*: never overestimates
      }
    }
  }
  if (from[t] === -1 && s !== t) return null;
  const path = [];
  for (let k = t; k !== -1; k = from[k]) path.push(k);
  return { path: path.reverse(), seconds: best[t] };
}

// ------------------------------------------------------------------ run
function stats(coords, heights) {
  let dist = 0, up = 0, down = 0;
  for (let i = 1; i < coords.length; i++) {
    dist += metres(coords[i - 1], coords[i]);
    const dh = heights[i] - heights[i - 1];
    if (dh > 0) up += dh; else down -= dh;
  }
  return { dist, up, down };
}

function setBar(html, busy) {
  $("#route-bar").hidden = false;
  $("#route-read").innerHTML = html;
  document.querySelectorAll("#route-bar [data-route-act]").forEach((b) => (b.disabled = !!busy || !last));
}

async function waitIdle(ms) {
  await new Promise((r) => { const t = setTimeout(r, ms); map.once("idle", () => { clearTimeout(t); r(); }); });
}

/** Easiest walking route from `from` [lng, lat] to `to` [lng, lat]. */
export async function run(from, to, toName = "the end") {
  clear(true);
  const straight = metres(from, to);
  if (straight > MAX_M) return setBar(`Too far for one route (${fmtMi(straight)} straight line). Pick spots under 5 miles apart.`);
  if (straight < 20) return setBar("The two spots are the same place.");
  setBar("Working out the easiest route…", true);
  document.querySelectorAll(".sheet").forEach((s) => (s.hidden = true));
  // show both ends, so the roads and trails between them are loaded
  map.fitBounds([[Math.min(from[0], to[0]), Math.min(from[1], to[1])], [Math.max(from[0], to[0]), Math.max(from[1], to[1])]],
    { padding: { top: 90, bottom: 190, left: 70, right: 70 }, maxZoom: 15, duration: 0 });
  await waitIdle(4000);
  const mid = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  const radius = straight / 2 + Math.max(600, straight * 0.35);
  const g = await heightGrid(mid[0], mid[1], radius, straight > 3000 ? 12 : 13);
  if (!g) return setBar("No 3D terrain here. Download the area, or connect once to load it.");
  const onPath = new Uint8Array(g.w * g.h);
  burnPaths(g, onPath);
  const cell = (p) => {
    const [x, y] = lngLatToPx(p[0], p[1], g.z, g.size);
    const cx = Math.min(g.w - 1, Math.max(0, Math.round(x - g.px0))), cy = Math.min(g.h - 1, Math.max(0, Math.round(y - g.py0)));
    return cy * g.w + cx;
  };
  await new Promise((r) => setTimeout(r, 0));
  const res = search(g, onPath, cell(from), cell(to));
  if (!res) return setBar("Couldn't find a way through: no terrain data between the spots.");
  // pixel path -> coordinates, every other point is plenty
  const pts = res.path.filter((_, i, a) => i % 2 === 0 || i === a.length - 1);
  const coords = pts.map((k) => {
    const x = k % g.w, y = (k - x) / g.w;
    const [lng, lat] = pxToLngLat(g.px0 + x + 0.5, g.py0 + y + 0.5, g.z, g.size);
    return [+lng.toFixed(6), +lat.toFixed(6)];
  });
  // smooth out the grid's stair-steps and lidar speckle, which would inflate distance and climb
  const smooth = (arr, get) => arr.map((_, i) => {
    if (i === 0 || i === arr.length - 1) return get(arr[i]);
    let sum = 0, n = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(arr.length - 1, i + 2); j++) { sum += get(arr[j]); n++; }
    return sum / n;
  });
  const sx = smooth(coords, (p) => p[0]), sy = smooth(coords, (p) => p[1]);
  for (let i = 0; i < coords.length; i++) coords[i] = [+sx[i].toFixed(6), +sy[i].toFixed(6)];
  coords[0] = from.map((v) => +v.toFixed(6));
  coords[coords.length - 1] = to.map((v) => +v.toFixed(6));
  const heights = smooth(pts, (k) => g.data[k]);
  const s = stats(coords, heights);
  const onTrail = pts.filter((k) => onPath[k]).length / pts.length;
  last = { from, to, coords, toName, stats: s, hours: res.seconds / 3600 };
  redraw();
  setBar(`<b>${fmtMi(s.dist)}</b> to ${toName} · ${Math.round(s.up * 3.28084).toLocaleString()} ft up,
    ${Math.round(s.down * 3.28084).toLocaleString()} ft down<br>
    About <b>${fmtH(last.hours)}</b> walking light${onTrail > 0.05 ? `, ${Math.round(onTrail * 100)}% on roads and trails` : ""}.
    Packing out a load: about ${fmtH(last.hours * 1.6)}–${fmtH(last.hours * 2.2)}.
    <span class="small muted">From the terrain, avoiding cliffs; brush, timber and downfall aren't in it.</span>`);
}

export function clear(keepBar) {
  last = null;
  redraw();
  if (!keepBar) $("#route-bar").hidden = true;
}

export function init(theMap, theUi) {
  map = theMap;
  ui = theUi;
  $("#route-close").onclick = () => clear();
  $("#route-profile").onclick = () => last && ui.showProfile(last.coords, `Route to ${last.toName}`);
  $("#route-save").onclick = () => {
    if (!last) return;
    const name = prompt("Save as a route named", `Route to ${last.toName}`);
    if (name) ui.saveRoute(last.coords, name.trim());
  };
}
