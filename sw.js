// ספרים בקול: keeps every file on the phone so the app works offline.
// Change VERSION whenever any file other than index.html changes.
const VERSION = 'v11';
const CACHE = 'sfarim-bekol-' + VERSION;
const FILES = [
  './', './index.html', './manifest.webmanifest',
  './icons/apple-touch-icon.png', './icons/icon-192.png', './icons/icon-512.png',
  './lib/jszip.min.js', './lib/pdf.min.js', './lib/pdf.worker.min.js',
  './lib/tesseract.min.js', './lib/worker.min.js',
  './lib/core/tesseract-core-simd-lstm.wasm.js', './lib/core/tesseract-core-lstm.wasm.js',
  './lang/heb.js', './lang/eng.js'
];
const FONTS = 'sfarim-bekol-fonts';
const VOICES = 'sfarim-bekol-voices'; // downloaded AI voices, kept across updates

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== FONTS && k !== VOICES).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Google Fonts: use the saved copy, refresh it when online.
  if (/fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
    e.respondWith(caches.open(FONTS).then(async c => {
      const hit = await c.match(req);
      const net = fetch(req).then(r => { c.put(req, r.clone()); return r; }).catch(() => hit);
      return hit || net;
    }));
    return;
  }
  if (url.origin !== location.origin) return;

  // The page itself: try the network first so updates arrive, fall back to the saved copy.
  if (req.mode === 'navigate') {
    e.respondWith(Promise.race([fetch(req), timeout(4000)])
      .then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put('./index.html', copy)); return r; })
      .catch(() => caches.match('./index.html').then(hit => hit || fetch(req))));
    return;
  }

  // Everything else: the saved copy first. Files of the AI voice engine are saved the first time they are used.
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(r => {
    if (r.ok && /\/(lib\/ort|lib\/piper|tts)\//.test(url.pathname)) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return r;
  })));
});
