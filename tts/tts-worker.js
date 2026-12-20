// Free offline English voice (Piper) for ספרים בקול. Runs on the phone.
importScripts('../lib/ort/ort.wasm.min.js', '../lib/piper/piper_phonemize.js');
const LIB = new URL('../lib/', self.location).href;
ort.env.wasm.wasmPaths = LIB + 'ort/';
ort.env.wasm.numThreads = 1;
const HF = 'https://huggingface.co/diffusionstudio/piper-voices/resolve/main/';
const VOICE_CACHE = 'sfarim-bekol-voices';

let ph = null, phOut = [], sess = null, cfg = null, current = '';

async function phonemizer() {
  if (!ph) ph = await createPiperPhonemize({
    print: l => phOut.push(l), printErr: () => {}, noInitialRun: true,
    locateFile: f => LIB + 'piper/' + f
  });
  return ph;
}

// Voices are kept in the phone's private file storage (OPFS); the browser cache is only a fallback.
const fname = url => url.split('/').pop();
async function voiceDir() { const root = await navigator.storage.getDirectory(); return root.getDirectoryHandle('voices', { create: true }); }
// IndexedDB is the main store (it is what keeps the books, and it survives restarts).
let vdbp = null;
function vdb() { if (!vdbp) vdbp = new Promise((res, rej) => { const r = indexedDB.open('sfarim-bekol-voices', 1); r.onupgradeneeded = () => r.result.createObjectStore('files'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); return vdbp; }
async function vtx(mode, fn) { const d = await vdb(); return new Promise((res, rej) => { const t = d.transaction('files', mode); const q = fn(t.objectStore('files')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); }); }
async function readStored(url) {
  try { const b = await vtx('readonly', s => s.get(url)); if (b && b.size > 0) return b; } catch (e) {}
  try { const d = await voiceDir(); const f = await (await d.getFileHandle(fname(url))).getFile(); if (f.size > 0) return f; } catch (e) {}
  try { const c = await caches.open(VOICE_CACHE); const r = await c.match(url); if (r) return await r.blob(); } catch (e) {}
  return null;
}
async function writeStored(url, blob) {
  let err = null;
  try { await vtx('readwrite', s => s.put(blob, url)); const back = await vtx('readonly', s => s.get(url)); if (back && back.size === blob.size) return; } catch (e) { err = e; }
  try {
    const d = await voiceDir(); const fh = await d.getFileHandle(fname(url), { create: true });
    if (fh.createSyncAccessHandle) {
      const h = await fh.createSyncAccessHandle();
      try { const buf = new Uint8Array(await blob.arrayBuffer()); h.truncate(0); h.write(buf, { at: 0 }); h.flush(); } finally { h.close(); }
    } else { const w = await fh.createWritable(); await w.write(blob); await w.close(); }
    const back = await readStored(url); if (back && back.size === blob.size) return;
  } catch (e) { err = e; }
  try { const c = await caches.open(VOICE_CACHE); await c.put(url, new Response(blob)); const back = await c.match(url); if (back) return; } catch (e) { err = e; }
  throw new Error('storage ' + (err && err.name || ''));
}
async function removeStored(url) {
  try { await vtx('readwrite', s => s.delete(url)); } catch (e) {}
  try { const d = await voiceDir(); await d.removeEntry(fname(url)); } catch (e) {}
  try { const c = await caches.open(VOICE_CACHE); await c.delete(url); } catch (e) {}
}
async function getFile(url, onProgress) {
  const hit = await readStored(url);
  if (hit) return hit;
  const r = await fetch(url);
  if (!r.ok) throw new Error('download ' + r.status);
  const total = +(r.headers.get('Content-Length') || 0);
  const reader = r.body.getReader(); const parts = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    parts.push(value); got += value.length;
    if (onProgress) onProgress(got, total);
  }
  const blob = new Blob(parts);
  await writeStored(url, blob);
  return blob;
}

async function load(path) {
  if (current === path && sess) return;
  cfg = JSON.parse(await (await getFile(HF + path + '.json')).text());
  const model = await getFile(HF + path, (got, total) => postMessage({ type: 'progress', got, total }));
  sess = await ort.InferenceSession.create(new Uint8Array(await model.arrayBuffer()), { executionProviders: ['wasm'] });
  await phonemizer();
  current = path;
}

async function synth(text) {
  const p = await phonemizer();
  phOut.length = 0;
  p.callMain(['-l', cfg.espeak.voice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
  const ids = JSON.parse(phOut.join('')).phoneme_ids;
  const inf = cfg.inference || {};
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale ?? 0.667, inf.length_scale ?? 1, inf.noise_w ?? 0.8]), [3])
  };
  if (cfg.speaker_id_map && Object.keys(cfg.speaker_id_map).length) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
  const out = await sess.run(feeds);
  const pcm = Float32Array.from(out.output.data);
  return { pcm, rate: cfg.audio.sample_rate };
}

onmessage = async e => {
  const m = e.data;
  try {
    if (m.type === 'load') { await load(m.path); postMessage({ id: m.id, ok: true }); }
    else if (m.type === 'synth') { const r = await synth(m.text); postMessage({ id: m.id, ok: true, pcm: r.pcm, rate: r.rate }, [r.pcm.buffer]); }
    else if (m.type === 'stored') {
      postMessage({ id: m.id, ok: true, has: !!(await readStored(HF + m.path)) && !!(await readStored(HF + m.path + '.json')) });
    }
    else if (m.type === 'remove') {
      await removeStored(HF + m.path); await removeStored(HF + m.path + '.json');
      if (current === m.path) { sess = null; current = ''; }
      postMessage({ id: m.id, ok: true });
    }
  } catch (err) { postMessage({ id: m.id, ok: false, error: String(err && err.message || err) }); }
};
