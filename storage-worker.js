// Background worker for the app's private file storage (OPFS).
// Writes happen here because Safari only allows the synchronous file handle
// (createSyncAccessHandle) in workers; it streams big files without holding
// them in memory.
//
// Messages in:  {id, cmd: "download", files: [{name, url, bytes}]}
//               {id, cmd: "writeIndex", index}
//               {id, cmd: "remove", names}
//               {id, cmd: "stress", targetMB}
// Messages out: {id, type: "progress" | "done" | "error", ...}

const MAPS_DIR = "maps";
const MB = 1024 * 1024;
let mapsDir;

async function maps() {
  if (!mapsDir) {
    const root = await navigator.storage.getDirectory();
    mapsDir = await root.getDirectoryHandle(MAPS_DIR, { create: true });
  }
  return mapsDir;
}

async function openSync(dir, name) {
  const fh = await dir.getFileHandle(name, { create: true });
  return fh.createSyncAccessHandle();
}

async function download(id, files) {
  const dir = await maps();
  const total = files.reduce((s, f) => s + f.bytes, 0);
  let done = 0;
  let lastPost = 0;
  for (const f of files) {
    const res = await fetch(f.url, { cache: "no-store" });
    if (!res.ok) throw new Error(`${f.name}: server answered ${res.status}`);
    const h = await openSync(dir, f.name);
    let pos = 0;
    try {
      await h.truncate(0);
      const reader = res.body.getReader();
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        const n = h.write(value, { at: pos });
        pos += typeof n === "number" ? n : value.byteLength;
        done += value.byteLength;
        const now = Date.now();
        if (now - lastPost > 150) {
          lastPost = now;
          postMessage({ id, type: "progress", done, total, file: f.name });
        }
      }
      await h.flush();
    } finally {
      await h.close();
    }
    if (pos !== f.bytes) throw new Error(`${f.name}: got ${pos} bytes, expected ${f.bytes}`);
  }
  postMessage({ id, type: "progress", done: total, total });
}

async function writeIndex(index) {
  const h = await openSync(await maps(), "index.json");
  try {
    const data = new TextEncoder().encode(JSON.stringify(index));
    await h.truncate(0);
    h.write(data, { at: 0 });
    await h.flush();
  } finally {
    await h.close();
  }
}

async function remove(names) {
  const dir = await maps();
  for (const n of names) {
    try { await dir.removeEntry(n); } catch (e) { if (e.name !== "NotFoundError") throw e; }
  }
}

async function stress(id, targetMB) {
  const root = await navigator.storage.getDirectory();
  const name = "storage-test.bin";
  const chunk = new Uint8Array(8 * MB);
  // random bytes, so nothing along the way can compress the test away
  for (let i = 0; i < chunk.length; i += 65536) crypto.getRandomValues(chunk.subarray(i, i + 65536));
  const before = await navigator.storage.estimate();
  let written = 0;
  let stopped = null;
  const h = await openSync(root, name);
  try {
    while (written < targetMB * MB) {
      try {
        const n = h.write(chunk, { at: written });
        const wrote = typeof n === "number" ? n : chunk.length;
        written += wrote;
        if (wrote < chunk.length) { stopped = "Short write: storage full"; break; }
        if (written % (64 * MB) === 0) await h.flush();
      } catch (e) {
        stopped = `${e.name}: ${e.message}`;
        break;
      }
      postMessage({ id, type: "progress", done: written, total: targetMB * MB });
    }
    try { await h.flush(); } catch (e) { stopped = stopped || `${e.name}: ${e.message}`; }
  } finally {
    await h.close();
  }
  const during = await navigator.storage.estimate();
  await root.removeEntry(name);
  return { writtenMB: Math.round(written / MB), targetMB, stopped, before, during };
}

onmessage = async (ev) => {
  const { id, cmd } = ev.data;
  try {
    let result;
    if (cmd === "download") result = await download(id, ev.data.files);
    else if (cmd === "writeIndex") result = await writeIndex(ev.data.index);
    else if (cmd === "remove") result = await remove(ev.data.names);
    else if (cmd === "stress") result = await stress(id, ev.data.targetMB);
    else throw new Error(`unknown command ${cmd}`);
    postMessage({ id, type: "done", result });
  } catch (e) {
    postMessage({ id, type: "error", name: e.name, message: e.message });
  }
};
