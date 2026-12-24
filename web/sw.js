// Offline cache for the app shell. Bump VERSION (and BUILD in js/app.js) when files change.
// Network first, always revalidated with the server (cache: 'no-cache'), so a new deploy is picked
// up on the next start; the cached copy is only used offline.
const VERSION = 'octatrick-v17';
const FILES = [
  './', 'index.html', 'style.css', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'js/app.js', 'js/engine.js', 'js/model.js', 'js/kit.js', 'js/store.js', 'js/export.js', 'js/importer.js', 'js/fx.js',
  'js/lofi-worklet.js', 'js/rec-worklet.js', 'js/library.js', 'js/editor.js', 'js/stretch.js', 'js/knob.js', 'js/valuepad.js', 'js/backup.js', 'js/live.js', 'js/tuner.js', 'js/finisher.js',
  'pkg/ot_bridge.js', 'pkg/ot_bridge_bg.wasm',
];
self.addEventListener('install', e => e.waitUntil(
  caches.open(VERSION)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting())
));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // a navigation request can't be re-initialised, so fetch its URL instead
  const net = req.mode === 'navigate' ? fetch(req.url, { cache: 'no-cache' }) : fetch(req, { cache: 'no-cache' });
  e.respondWith(net.then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
    return r;
  }).catch(() => caches.match(req, { ignoreSearch: true })));
});
