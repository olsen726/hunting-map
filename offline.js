// Offline map storage: what's on this device, downloading, deleting, and the
// storage test. Files live in the app's private storage (OPFS) under maps/,
// with maps/index.json listing the files that finished downloading.

let worker;
let nextId = 1;
const pending = new Map();

function call(cmd, args = {}, onProgress) {
  if (!worker) {
    worker = new Worker(new URL("storage-worker.js", import.meta.url));
    worker.onmessage = (ev) => {
      const p = pending.get(ev.data.id);
      if (!p) return;
      if (ev.data.type === "progress") p.onProgress?.(ev.data);
      else {
        pending.delete(ev.data.id);
        if (ev.data.type === "done") p.resolve(ev.data.result);
        else p.reject(Object.assign(new Error(ev.data.message), { name: ev.data.name }));
      }
    };
  }
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, cmd, ...args });
  });
}

export const supported = !!(navigator.storage && navigator.storage.getDirectory);

async function mapsDir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle("maps", { create: true });
}

/** {index, files}: index from maps/index.json; files = name -> File for entries whose file is intact. */
export async function readOffline() {
  if (!supported) return { index: { files: {} }, files: {} };
  const dir = await mapsDir();
  let index = { files: {} };
  try {
    const f = await (await dir.getFileHandle("index.json")).getFile();
    index = JSON.parse(await f.text());
  } catch { /* nothing downloaded yet */ }
  const files = {};
  for (const [name, meta] of Object.entries(index.files || {})) {
    try {
      const file = await (await dir.getFileHandle(name)).getFile();
      if (file.size === meta.bytes) files[name] = file;
    } catch { /* missing: treated as not downloaded */ }
  }
  return { index, files };
}

/** Download files ([{name, url, bytes, rev}]) and add them to the index. */
export async function download(list, onProgress) {
  const { index } = await readOffline();
  index.files ||= {};
  // drop entries first, so a half-written file is never trusted
  for (const f of list) delete index.files[f.name];
  await call("writeIndex", { index });
  await call("download", { files: list.map(({ name, url, bytes }) => ({ name, url, bytes })) }, onProgress);
  const savedAt = new Date().toISOString();
  for (const f of list) index.files[f.name] = { bytes: f.bytes, rev: f.rev, savedAt };
  await call("writeIndex", { index });
  return index;
}

export async function remove(names) {
  const { index } = await readOffline();
  for (const n of names) delete index.files?.[n];
  await call("writeIndex", { index });
  await call("remove", { names });
  return index;
}

export function stressTest(targetMB, onProgress) {
  return call("stress", { targetMB }, onProgress);
}

export async function storageInfo() {
  const out = { usage: null, quota: null, persisted: null };
  if (navigator.storage?.estimate) Object.assign(out, await navigator.storage.estimate());
  if (navigator.storage?.persisted) out.persisted = await navigator.storage.persisted();
  return out;
}

export async function requestPersist() {
  if (!navigator.storage?.persist) return null;
  try { return await navigator.storage.persist(); } catch { return null; }
}
