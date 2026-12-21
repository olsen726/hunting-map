// Sun and wind sheet: sunrise, sunset and legal shooting hours (worked out on the phone, works offline),
// plus an hourly wind forecast from Open-Meteo when there's signal (the last one is kept for offline).
// Oregon and Idaho big game: shooting hours are a half hour before sunrise to a half hour after sunset.

const $ = (s) => document.querySelector(s);
const rad = Math.PI / 180;
let map, ui;

// ------------------------------------------------------------------ sunrise / sunset (NOAA method)
function sunTimes(date, lat, lng) {
  // returns { rise, set } as Date, or null for polar day/night
  const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 12));
  const jd = day.getTime() / 86400000 + 2440587.5;
  const n = jd - 2451545.0 + 0.0008;
  const jStar = n - lng / 360;
  const M = (357.5291 + 0.98560028 * jStar) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const lambda = (M + C + 180 + 102.9372) % 360;
  const jTransit = 2451545.0 + jStar + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * lambda * rad);
  const decl = Math.asin(Math.sin(lambda * rad) * Math.sin(23.4397 * rad));
  const cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(decl)) / (Math.cos(lat * rad) * Math.cos(decl));
  if (cosH < -1 || cosH > 1) return null;
  const H = Math.acos(cosH) / rad;
  const toDate = (j) => new Date((j - 2440587.5) * 86400000);
  return { rise: toDate(jTransit - H / 360), set: toDate(jTransit + H / 360) };
}

// ------------------------------------------------------------------ moon (after SunCalc, V. Agafonkin, BSD)
const DAY_MS = 86400000, J1970 = 2440588, J2000 = 2451545, OBL = rad * 23.4397;
const toDays = (date) => date.valueOf() / DAY_MS - 0.5 + J1970 - J2000;
const rightAsc = (l, b) => Math.atan2(Math.sin(l) * Math.cos(OBL) - Math.tan(b) * Math.sin(OBL), Math.cos(l));
const declin = (l, b) => Math.asin(Math.sin(b) * Math.cos(OBL) + Math.cos(b) * Math.sin(OBL) * Math.sin(l));
const sidereal = (d, lw) => rad * (280.16 + 360.9856235 * d) - lw;

function sunCoords(d) {
  const M = rad * (357.5291 + 0.98560028 * d);
  const L = M + rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + rad * 102.9372 + Math.PI;
  return { dec: declin(L, 0), ra: rightAsc(L, 0) };
}
function moonCoords(d) {
  const L = rad * (218.316 + 13.176396 * d), M = rad * (134.963 + 13.064993 * d), F = rad * (93.272 + 13.22935 * d);
  const l = L + rad * 6.289 * Math.sin(M), b = rad * 5.128 * Math.sin(F);
  return { ra: rightAsc(l, b), dec: declin(l, b), dist: 385001 - 20905 * Math.cos(M) };
}
function moonAlt(date, lat, lng) {
  const d = toDays(date), c = moonCoords(d), phi = rad * lat;
  const H = sidereal(d, rad * -lng) - c.ra;
  return Math.asin(Math.sin(phi) * Math.sin(c.dec) + Math.cos(phi) * Math.cos(c.dec) * Math.cos(H));
}
function moonPhase(date) {
  const d = toDays(date), s = sunCoords(d), m = moonCoords(d), sdist = 149598000;
  const phi = Math.acos(Math.sin(s.dec) * Math.sin(m.dec) + Math.cos(s.dec) * Math.cos(m.dec) * Math.cos(s.ra - m.ra));
  const inc = Math.atan2(sdist * Math.sin(phi), m.dist - sdist * Math.cos(phi));
  const angle = Math.atan2(Math.cos(s.dec) * Math.sin(s.ra - m.ra),
    Math.sin(s.dec) * Math.cos(m.dec) - Math.cos(s.dec) * Math.sin(m.dec) * Math.cos(s.ra - m.ra));
  return { fraction: (1 + Math.cos(inc)) / 2, phase: 0.5 + (0.5 * inc * (angle < 0 ? -1 : 1)) / Math.PI };
}
/** Moonrise, moonset and the time the moon is highest (overhead), for the local day starting at `day`. */
function moonTimes(day, lat, lng) {
  const at = (h) => new Date(day.getTime() + h * 3600000);
  const hc = 0.133 * rad;
  let rise = null, set = null, h0 = moonAlt(day, lat, lng) - hc;
  for (let i = 1; i <= 24; i += 2) {
    const h1 = moonAlt(at(i), lat, lng) - hc, h2 = moonAlt(at(i + 1), lat, lng) - hc;
    const a = (h0 + h2) / 2 - h1, b = (h2 - h0) / 2, xe = -b / (2 * a), ye = (a * xe + b) * xe + h1, disc = b * b - 4 * a * h1;
    let roots = 0, x1 = 0, x2 = 0;
    if (disc >= 0) {
      const dx = Math.sqrt(disc) / (Math.abs(a) * 2);
      x1 = xe - dx; x2 = xe + dx;
      if (Math.abs(x1) <= 1) roots++;
      if (Math.abs(x2) <= 1) roots++;
      if (x1 < -1) x1 = x2;
    }
    if (roots === 1) { if (h0 < 0) rise ??= i + x1; else set ??= i + x1; }
    else if (roots === 2) { rise ??= i + (ye < 0 ? x2 : x1); set ??= i + (ye < 0 ? x1 : x2); }
    h0 = h2;
  }
  // overhead: the moon's highest point (its transit) within this day, sampled every 5 minutes; some days
  // have none, since the moon comes round about 50 minutes later each day
  let top = null;
  for (let m = 0, prev = moonAlt(at(-5 / 60), lat, lng), cur = moonAlt(day, lat, lng); m < 1440; m += 5) {
    const next = moonAlt(at((m + 5) / 60), lat, lng);
    if (cur > prev && cur >= next && cur > 0) { top = m / 60; break; }
    prev = cur; cur = next;
  }
  return { rise: rise != null ? at(rise) : null, set: set != null ? at(set) : null, top: top != null ? at(top) : null };
}
const PHASES = [["New", "🌑"], ["Waxing crescent", "🌒"], ["First quarter", "🌓"], ["Waxing gibbous", "🌔"],
  ["Full", "🌕"], ["Waning gibbous", "🌖"], ["Last quarter", "🌗"], ["Waning crescent", "🌘"]];

const HALF_HOUR = 30 * 60000;
const fmtT = (d) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function renderSun(lat, lng) {
  const rows = [];
  const today = new Date();
  for (let i = 0; i < 7; i++) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    const t = sunTimes(d, lat, lng);
    if (!t) continue;
    rows.push(`<tr${i === 0 ? ' class="today"' : ""}><td>${i === 0 ? "Today" : d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}</td>
      <td><b>${fmtT(new Date(t.rise - HALF_HOUR))}</b></td><td>${fmtT(t.rise)}</td><td>${fmtT(t.set)}</td>
      <td><b>${fmtT(new Date(t.set.getTime() + HALF_HOUR))}</b></td></tr>`);
  }
  $("#sun-table").innerHTML = `<tr><th></th><th>Legal start</th><th>Sunrise</th><th>Sunset</th><th>Legal end</th></tr>${rows.join("")}`;

  // thermals: a rule of thumb from today's sun
  const t = sunTimes(today, lat, lng);
  if (t) {
    const up = new Date(t.rise.getTime() + 2 * 3600000), down = new Date(t.set.getTime() - 3600000);
    $("#thermals").innerHTML = `<b>Morning:</b> cool air drains <b>downhill</b> until about <b>${fmtT(up)}</b>, sooner where
      the sun hits east- and south-facing slopes, later in shaded draws.<br><b>Midday:</b> warming air rises <b>uphill</b>.<br>
      <b>Evening:</b> it turns <b>downhill</b> again from about <b>${fmtT(down)}</b>, as slopes fall into shade.
      <span class="muted">On calm days. Over about 10 mph, the forecast wind wins.</span>`;
  }

  // moon
  const mrows = [];
  const fmtM = (d) => (d ? fmtT(d) : "–");
  for (let i = 0; i < 7; i++) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    const m = moonTimes(d, lat, lng);
    const p = moonPhase(new Date(d.getTime() + 12 * 3600000));
    const [name, icon] = PHASES[Math.round(p.phase * 8) % 8];
    mrows.push(`<tr${i === 0 ? ' class="today"' : ""}><td>${i === 0 ? "Today" : d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}</td>
      <td title="${name}">${icon} ${Math.round(p.fraction * 100)}%</td><td>${fmtM(m.rise)}</td><td>${fmtM(m.set)}</td><td>${fmtM(m.top)}</td></tr>`);
  }
  $("#moon-table").innerHTML = `<tr><th></th><th>Lit</th><th>Moonrise</th><th>Moonset</th><th>Overhead</th></tr>${mrows.join("")}`;
  const p0 = moonPhase(today);
  $("#moon-note").textContent = `${PHASES[Math.round(p0.phase * 8) % 8][0]} moon now, ${Math.round(p0.fraction * 100)}% lit.`;
}

// ------------------------------------------------------------------ wind
const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
const compass = (deg) => COMPASS[Math.round(deg / 22.5) % 16];

function renderWind(j, stale) {
  const h = j.hourly;
  const now = Date.now();
  const rows = [];
  for (let i = 0; i < h.time.length && rows.length < 36; i++) {
    const t = new Date(h.time[i] * 1000);
    if (t.getTime() < now - 3600000) continue;
    const from = h.wind_direction_10m[i];
    rows.push(`<tr><td>${t.toLocaleString([], { weekday: "short", hour: "numeric" })}</td>
      <td><span class="arrow" style="transform:rotate(${from + 180}deg)">↑</span> ${compass(from)}</td>
      <td>${Math.round(h.wind_speed_10m[i])}${h.wind_gusts_10m ? `<span class="muted"> g${Math.round(h.wind_gusts_10m[i])}</span>` : ""}</td>
      <td>${Math.round(h.temperature_2m[i])}°</td><td>${h.precipitation_probability ? `${h.precipitation_probability[i]}%` : ""}</td></tr>`);
  }
  $("#wind-table").innerHTML = `<tr><th></th><th>From</th><th>mph</th><th>Temp</th><th>Rain</th></tr>${rows.join("")}`;
  const age = Math.round((now - j.fetched) / 3600000);
  $("#wind-note").textContent = stale
    ? `No signal: forecast from ${age} hour${age === 1 ? "" : "s"} ago, for ${j.place}.`
    : `Forecast for ${j.place} (Open-Meteo). Arrows point the way your scent drifts.`;
}

async function loadWind(lat, lng) {
  const key = "wind";
  const last = (() => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } })();
  const place = `${lat.toFixed(2)}, ${lng.toFixed(2)}`;
  if (!navigator.onLine) {
    if (last) renderWind(last, true);
    else $("#wind-note").textContent = "Wind forecast needs signal.";
    return;
  }
  $("#wind-note").textContent = "Loading wind forecast…";
  try {
    const u = new URL("https://api.open-meteo.com/v1/forecast");
    Object.entries({ latitude: lat.toFixed(3), longitude: lng.toFixed(3),
      hourly: "wind_speed_10m,wind_direction_10m,wind_gusts_10m,temperature_2m,precipitation_probability",
      wind_speed_unit: "mph", temperature_unit: "fahrenheit", timeformat: "unixtime", forecast_days: 3,
      timezone: "auto" }).forEach(([k, v]) => u.searchParams.set(k, v));
    const r = await fetch(u);
    if (!r.ok) throw new Error(r.status);
    const j = { hourly: (await r.json()).hourly, fetched: Date.now(), place };
    localStorage.setItem(key, JSON.stringify(j));
    renderWind(j, false);
  } catch {
    if (last) renderWind(last, true);
    else $("#wind-note").textContent = "Couldn't load the wind forecast.";
  }
}

export function open() {
  const c = ui.position?.() || map.getCenter();
  const lat = c.lat, lng = c.lng ?? c.lon;
  $("#sun-where").textContent = ui.position?.() ? "At your GPS position" : "At the map center";
  renderSun(lat, lng);
  loadWind(lat, lng);
}

export function init(theMap, theUi) {
  map = theMap;
  ui = theUi;
}
