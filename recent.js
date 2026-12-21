// Recent satellite view (needs signal): NASA's daily Harmonized Landsat Sentinel-2 true colour (HLS, 30 m)
// through NASA GIBS, for any day in the last 6 weeks the satellites passed over. Shows this fall's new
// clearcuts, fresh burns and the snow line, all newer than the aerial photos. Clouds are common: step
// through the days. Nothing is stored for offline.

const GIBS = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best";
const LAYERS = { S30: "HLS_S30_Nadir_BRDF_Adjusted_Reflectance", L30: "HLS_L30_Nadir_BRDF_Adjusted_Reflectance" };
const DAYS_BACK = 42;
const EMPTY_BYTES = 600;   // GIBS answers days without data with a tiny transparent PNG
const $ = (s) => document.querySelector(s);

let map, ui;
let state = null;   // { days: [{ date, sats: ["S30", ...] }], i, probing }

const tileUrl = (sat, date) => `${GIBS}/${LAYERS[sat]}/default/${date}/GoogleMapsCompatible_Level12/{z}/{y}/{x}.png`;
const iso = (d) => d.toISOString().slice(0, 10);

function tileAt(lng, lat, z) {
  const n = 2 ** z, r = (lat * Math.PI) / 180;
  return [Math.floor(((lng + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)];
}

/** Days (newest first) with imagery at the map centre. */
async function probe(lng, lat) {
  const [x, y] = tileAt(lng, lat, 11);
  // GIBS dates are UTC days; yesterday is usually the newest processed
  const jobs = [];
  for (let k = 1; k <= DAYS_BACK; k++) {
    const date = iso(new Date(Date.now() - k * 86400000));
    for (const sat of Object.keys(LAYERS)) jobs.push({ date, sat, url: tileUrl(sat, date).replace("{z}", 11).replace("{y}", y).replace("{x}", x) });
  }
  const found = new Map();
  for (let i = 0; i < jobs.length; i += 12) {   // a dozen at a time
    await Promise.all(jobs.slice(i, i + 12).map(async (j) => {
      try {
        const r = await fetch(j.url);
        if (r.ok && (await r.blob()).size > EMPTY_BYTES) {
          if (!found.has(j.date)) found.set(j.date, []);
          found.get(j.date).push(j.sat);
        }
      } catch { /* skip */ }
    }));
    $("#recent-read").textContent = `Looking for satellite passes… ${Math.min(100, Math.round((100 * (i + 12)) / jobs.length))}%`;
  }
  return [...found.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([date, sats]) => ({ date, sats }));
}

function firstVectorLayer() {
  return map.getStyle().layers.find((l) => l.type !== "raster" && l.type !== "background" && l.type !== "hillshade")?.id;
}

function removeLayers() {
  for (const sat of Object.keys(LAYERS)) {
    if (map.getLayer(`recent-${sat}`)) map.removeLayer(`recent-${sat}`);
    if (map.getSource(`recent-${sat}`)) map.removeSource(`recent-${sat}`);
  }
}

/** (Re)adds the chosen day's imagery; also called after the style is rebuilt. */
export function addLayers() {
  if (!map || !state?.days?.length) return;
  removeLayers();
  const day = state.days[state.i];
  const before = firstVectorLayer();
  // Landsat under Sentinel-2 where both passed the same day
  for (const sat of ["L30", "S30"].filter((s) => day.sats.includes(s))) {
    map.addSource(`recent-${sat}`, { type: "raster", tiles: [tileUrl(sat, day.date)], tileSize: 256, maxzoom: 12,
      attribution: "Recent satellite: NASA HLS (Landsat / Sentinel-2) via GIBS" });
    map.addLayer({ id: `recent-${sat}`, type: "raster", source: `recent-${sat}`, paint: { "raster-fade-duration": 0 } }, before);
  }
}

function render() {
  const { days, i } = state;
  const day = days[i];
  const d = new Date(`${day.date}T12:00:00Z`);
  const ago = Math.round((Date.now() - d) / 86400000);
  $("#recent-read").innerHTML = `<b>${d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}</b>
    (${ago} day${ago === 1 ? "" : "s"} ago) · ${day.sats.map((s) => (s === "S30" ? "Sentinel-2" : "Landsat")).join(" + ")}
    <span class="small muted">· pass ${i + 1} of ${days.length}. Cloudy or striped? Try an older pass.</span>`;
  $("#recent-newer").disabled = i === 0;
  $("#recent-older").disabled = i === days.length - 1;
}

export async function open() {
  document.querySelectorAll(".sheet").forEach((s) => (s.hidden = true));
  $("#recent-bar").hidden = false;
  if (!navigator.onLine) { $("#recent-read").textContent = "The recent satellite view needs signal."; return; }
  const c = map.getCenter();
  state = { days: [], i: 0 };
  $("#recent-newer").disabled = $("#recent-older").disabled = true;
  const days = await probe(c.lng, c.lat);
  if (!state) return;   // closed meanwhile
  if (!days.length) { $("#recent-read").textContent = "No satellite passes here in the last 6 weeks."; return; }
  state.days = days;
  if (map.getZoom() > 14) map.easeTo({ zoom: 13.5 });   // 30 m pixels: blurry closer in
  addLayers();
  render();
}

export function close() {
  state = null;
  removeLayers();
  $("#recent-bar").hidden = true;
}

function step(d) {
  if (!state?.days.length) return;
  state.i = Math.min(state.days.length - 1, Math.max(0, state.i + d));
  addLayers();
  render();
}

export function init(theMap, theUi) {
  map = theMap;
  ui = theUi;
  $("#recent-open").onclick = open;
  $("#recent-close").onclick = close;
  $("#recent-newer").onclick = () => step(-1);
  $("#recent-older").onclick = () => step(1);
}
