// Offline cache for the app shell. Bump VERSION when files change.
const VERSION = 'octatrick-v4';
const FILES = [
  './', 'index.html', 'style.css', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'js/app.js', 'js/engine.js', 'js/model.js', 'js/kit.js', 'js/store.js', 'js/export.js', 'js/importer.js', 'js/fx.js', 'js/lofi-worklet.js', 'js/library.js', 'js/editor.js', 'js/stretch.js',
  'pkg/ot_bridge.js', 'pkg/ot_bridge_bg.wasm',
];
self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request).then(r => {
    const copy = r.clone();
    caches.open(VERSION).then(c => c.put(e.request, copy));
    return r;
  }).catch(() => caches.match(e.request)));
});
