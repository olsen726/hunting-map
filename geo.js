// Distances, areas, and coordinate formats (decimal degrees, degrees-minutes-seconds, UTM).

const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

export function metres(a, b) {
  const dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function lineLength(pts) {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += metres(pts[i - 1], pts[i]);
  return d;
}

/** Area in square metres of the polygon closed by pts (small areas: flattened around their middle). */
export function polygonArea(pts) {
  if (pts.length < 3) return 0;
  const lat0 = rad(pts.reduce((s, p) => s + p[1], 0) / pts.length);
  const xy = pts.map(([x, y]) => [rad(x) * R * Math.cos(lat0), rad(y) * R]);
  let a = 0;
  for (let i = 0; i < xy.length; i++) {
    const [x1, y1] = xy[i], [x2, y2] = xy[(i + 1) % xy.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

/** Points every `step` metres along a line (at most `max`), each [lng, lat, distance-from-start]. */
export function densify(pts, step, max = 800) {
  const total = lineLength(pts);
  if (total / step > max) step = total / max;
  const out = [[pts[0][0], pts[0][1], 0]];
  let done = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], d = metres(a, b);
    const n = Math.max(1, Math.ceil(d / step));
    for (let k = 1; k <= n; k++) {
      const f = k / n;
      out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, done + d * f]);
    }
    done += d;
  }
  return out;
}

export const fmtFeet = (m) => `${Math.round(m * 3.28084).toLocaleString()} ft`;
export function fmtDist(m) {
  const mi = m / 1609.344;
  return mi < 0.1 ? `${Math.round(m * 3.28084).toLocaleString()} ft` : `${mi.toFixed(mi < 10 ? 2 : 1)} mi`;
}
export const fmtAcres = (m2) => {
  const ac = m2 / 4046.8564;
  return ac >= 640 ? `${Math.round(ac).toLocaleString()} acres (${(ac / 640).toFixed(1)} sq mi)` : `${ac.toFixed(ac < 10 ? 1 : 0)} acres`;
};

// ------------------------------------------------------------------ UTM (WGS84)
const A = 6378137, F = 1 / 298.257223563, K0 = 0.9996;
const E2 = F * (2 - F), EP2 = E2 / (1 - E2);
const BANDS = "CDEFGHJKLMNPQRSTUVWXX";

export function toUTM(lng, lat) {
  const zone = Math.floor((lng + 180) / 6) + 1;
  const lon0 = rad((zone - 1) * 6 - 180 + 3);
  const phi = rad(lat), lam = rad(lng);
  const N = A / Math.sqrt(1 - E2 * Math.sin(phi) ** 2);
  const T = Math.tan(phi) ** 2, C = EP2 * Math.cos(phi) ** 2, Aa = Math.cos(phi) * (lam - lon0);
  const M = A * ((1 - E2 / 4 - 3 * E2 ** 2 / 64 - 5 * E2 ** 3 / 256) * phi
    - (3 * E2 / 8 + 3 * E2 ** 2 / 32 + 45 * E2 ** 3 / 1024) * Math.sin(2 * phi)
    + (15 * E2 ** 2 / 256 + 45 * E2 ** 3 / 1024) * Math.sin(4 * phi) - (35 * E2 ** 3 / 3072) * Math.sin(6 * phi));
  const x = K0 * N * (Aa + (1 - T + C) * Aa ** 3 / 6 + (5 - 18 * T + T ** 2 + 72 * C - 58 * EP2) * Aa ** 5 / 120) + 500000;
  let y = K0 * (M + N * Math.tan(phi) * (Aa ** 2 / 2 + (5 - T + 9 * C + 4 * C ** 2) * Aa ** 4 / 24
    + (61 - 58 * T + T ** 2 + 600 * C - 330 * EP2) * Aa ** 6 / 720));
  if (lat < 0) y += 10000000;
  const band = BANDS[Math.floor((lat + 80) / 8)] || "";
  return { zone, band, easting: x, northing: y };
}

export function fromUTM(zone, easting, northing, south = false) {
  const x = easting - 500000, y = south ? northing - 10000000 : northing;
  const M = y / K0;
  const mu = M / (A * (1 - E2 / 4 - 3 * E2 ** 2 / 64 - 5 * E2 ** 3 / 256));
  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  const phi1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const N1 = A / Math.sqrt(1 - E2 * Math.sin(phi1) ** 2), T1 = Math.tan(phi1) ** 2, C1 = EP2 * Math.cos(phi1) ** 2;
  const R1 = A * (1 - E2) / (1 - E2 * Math.sin(phi1) ** 2) ** 1.5, D = x / (N1 * K0);
  const lat = phi1 - (N1 * Math.tan(phi1) / R1) * (D ** 2 / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 ** 2 - 9 * EP2) * D ** 4 / 24
    + (61 + 90 * T1 + 298 * C1 + 45 * T1 ** 2 - 252 * EP2 - 3 * C1 ** 2) * D ** 6 / 720);
  const lon = (D - (1 + 2 * T1 + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 ** 2 + 8 * EP2 + 24 * T1 ** 2) * D ** 5 / 120)
    / Math.cos(phi1);
  return [(zone - 1) * 6 - 180 + 3 + (lon * 180) / Math.PI, (lat * 180) / Math.PI];
}

export function fmtUTM(lng, lat) {
  const u = toUTM(lng, lat);
  return `${u.zone}${u.band} ${Math.round(u.easting)} ${Math.round(u.northing)}`;
}

export function fmtDMS(lng, lat) {
  const one = (v, pos, neg) => {
    const a = Math.abs(v), d = Math.floor(a), m = Math.floor((a - d) * 60), s = ((a - d) * 60 - m) * 60;
    return `${d}°${String(m).padStart(2, "0")}′${s.toFixed(1).padStart(4, "0")}″${v >= 0 ? pos : neg}`;
  };
  return `${one(lat, "N", "S")} ${one(lng, "E", "W")}`;
}

/**
 * Read a typed position. Accepts:
 *   45.2701, -115.7538 | 45.2701 115.7538 (west assumed) | 45.2701N 115.7538W
 *   45°16'12"N 115°45'13"W | 45 16 12 N 115 45 13 W | 45 16.2 N 115 45.22 W
 *   11T 600123 5013456 | 11 600123 5013456 (UTM)
 * Returns { lng, lat, note } or null.
 */
export function parseCoords(text) {
  const s = text.trim().toUpperCase().replace(/[°º′'’″"”,;]/g, " ").replace(/\s+/g, " ").trim();
  const utm = s.match(/^(\d{1,2})\s?([C-X])?\s+(\d{5,7}(?:\.\d+)?)\s*E?\s+(\d{6,8}(?:\.\d+)?)\s*N?$/);
  if (utm) {
    const zone = +utm[1];
    if (zone < 1 || zone > 60) return null;
    const south = utm[2] ? utm[2] < "N" : false;
    const [lng, lat] = fromUTM(zone, +utm[3], +utm[4], south);
    return valid(lng, lat) ? { lng, lat, note: "UTM" } : null;
  }
  // letters written first ("N45 16 W115 45") -> after ("45 16 N 115 45 W")
  const t0 = /^[NSEW]/.test(s) ? s.replace(/([NSEW])\s*((?:-?\d+(?:\.\d+)?\s*)+)/g, "$2 $1 ") : s;
  // split into the latitude part and the longitude part on hemisphere letters, else on the number count
  const toks = t0.match(/-?\d+(?:\.\d+)?|[NSEW]/g);
  if (!toks) return null;
  const groups = [[]];
  const hemis = [];
  for (const t of toks) {
    if (/[NSEW]/.test(t)) {
      hemis[groups.length - 1] = t;
      groups.push([]);
    } else groups[groups.length - 1].push(+t);
  }
  let parts = groups.filter((g) => g.length);
  if (parts.length === 1) {   // no letters: split the numbers in half
    const nums = parts[0];
    if (nums.length % 2) return null;
    parts = [nums.slice(0, nums.length / 2), nums.slice(nums.length / 2)];
  }
  if (parts.length !== 2) return null;
  const deg = (g) => {
    if (g.length > 3) return NaN;
    const sign = g[0] < 0 ? -1 : 1;
    const [d, m = 0, sec = 0] = g.map(Math.abs);
    if (m >= 60 || sec >= 60) return NaN;
    return sign * (d + m / 60 + sec / 3600);
  };
  let lat = deg(parts[0]), lng = deg(parts[1]);
  let h1 = hemis[0], h2 = hemis[1];
  if (h1 === "E" || h1 === "W") { [lat, lng] = [lng, lat]; [h1, h2] = [h2, h1]; }
  if (h1 === "S") lat = -Math.abs(lat);
  if (h2 === "W") lng = -Math.abs(lng);
  let note = "";
  if (!h2 && lng > 0) { lng = -lng; note = "west longitude assumed"; }
  return valid(lng, lat) ? { lng, lat, note } : null;
}

const valid = (lng, lat) => Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lat) <= 85 && Math.abs(lng) <= 180;
