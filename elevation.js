// Ground elevation from the 3D terrain file (Terrain-RGB WebP tiles in PMTiles: lidar to zoom 14, ~3.4 m).
// Works offline once the area is downloaded. Heights are metres; null where there's no data.

let getArchive = async () => null;   // set by init(): returns a pmtiles.PMTiles for the terrain file
const cache = new Map();             // "z/x/y" -> { size, h: Float32Array } | null
const CACHE_MAX = 40;

export function init(fn) { getArchive = fn; }

function tileFrac(lng, lat, z) {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return [((lng + 180) / 360) * n, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n];
}

async function decode(archive, z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (cache.has(key)) return cache.get(key);
  let out = null;
  try {
    const t = await archive.getZxy(z, x, y);
    if (t?.data) {
      const bmp = await createImageBitmap(new Blob([t.data], { type: "image/webp" }),
        { premultiplyAlpha: "none", colorSpaceConversion: "none" });
      const size = bmp.width;
      const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(size, size)
        : Object.assign(document.createElement("canvas"), { width: size, height: size });
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      const px = ctx.getImageData(0, 0, size, size).data;
      const h = new Float32Array(size * size);
      for (let i = 0; i < h.length; i++) h[i] = -10000 + (px[i * 4] * 65536 + px[i * 4 + 1] * 256 + px[i * 4 + 2]) * 0.1;
      out = { size, h };
    }
  } catch (e) {
    console.warn("elevation tile", key, e);
  }
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, out);
  return out;
}

function sample(tile, fx, fy) {
  const s = tile.size;
  const x = Math.min(Math.max(fx * s - 0.5, 0), s - 1.001), y = Math.min(Math.max(fy * s - 0.5, 0), s - 1.001);
  const x0 = Math.floor(x), y0 = Math.floor(y), dx = x - x0, dy = y - y0;
  const h = tile.h, i = y0 * s + x0;
  return (h[i] * (1 - dx) + h[i + 1] * dx) * (1 - dy) + (h[i + s] * (1 - dx) + h[i + s + 1] * dx) * dy;
}

/** Elevations in metres for [[lng, lat], ...]; null for points without data.
 *  load: false uses the terrain only if it's already on the device or in memory (no 68 MB fetch). */
export async function elevations(points, { load = true } = {}) {
  const archive = await getArchive(load);
  if (!archive) return points.map(() => null);
  const header = await archive.getHeader();
  const out = [];
  for (const [lng, lat] of points) {
    let v = null;
    for (let z = header.maxZoom; z >= header.minZoom && v == null; z--) {
      const [tx, ty] = tileFrac(lng, lat, z);
      const x = Math.floor(tx), y = Math.floor(ty);
      const tile = await decode(archive, z, x, y);
      if (tile) v = sample(tile, tx - x, ty - y);
    }
    out.push(v != null && v > -500 ? v : null);
  }
  return out;
}

/** Heights (metres, NaN where missing) on the terrain's own pixel grid at zoom z, for a box of
 *  `radius` metres around a point. Returns { w, h, data, z, px0, py0, size, mPerPx } where
 *  px0/py0 are the global pixel coordinates (at zoom z, tile size `size`) of the grid's top-left. */
export async function heightGrid(lng, lat, radius, wantZoom = 13) {
  const archive = await getArchive(true);
  if (!archive) return null;
  const header = await archive.getHeader();
  const z = Math.min(wantZoom, header.maxZoom);
  const [tx, ty] = tileFrac(lng, lat, z);
  const first = await decode(archive, z, Math.floor(tx), Math.floor(ty));
  const size = first?.size || 512;
  const mPerPx = (40075016.7 * Math.cos((lat * Math.PI) / 180)) / (size * 2 ** z);
  const r = Math.ceil(radius / mPerPx);
  const cx = Math.floor(tx * size), cy = Math.floor(ty * size);
  const px0 = cx - r, py0 = cy - r, w = 2 * r + 1, h = 2 * r + 1;
  const data = new Float32Array(w * h).fill(NaN);
  for (let ty0 = Math.floor(py0 / size); ty0 <= Math.floor((py0 + h - 1) / size); ty0++) {
    for (let tx0 = Math.floor(px0 / size); tx0 <= Math.floor((px0 + w - 1) / size); tx0++) {
      const tile = await decode(archive, z, tx0, ty0);
      if (!tile || tile.size !== size) continue;
      const ox = tx0 * size - px0, oy = ty0 * size - py0;
      for (let y = Math.max(0, oy); y < Math.min(h, oy + size); y++) {
        for (let x = Math.max(0, ox); x < Math.min(w, ox + size); x++) {
          const v = tile.h[(y - oy) * size + (x - ox)];
          data[y * w + x] = v > -500 ? v : NaN;
        }
      }
    }
  }
  return { w, h, data, z, px0, py0, size, mPerPx, cx: cx - px0, cy: cy - py0 };
}

export async function elevation(lng, lat, opts) {
  return (await elevations([[lng, lat]], opts))[0];
}
