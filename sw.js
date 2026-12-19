// Offline cache for the app shell. Bump VERSION when files change.
const VERSION = 'v41';
const FILES = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'props.js', 'logo-white.png', 'logo-dark.jpg', 'vendor/jspdf.umd.min.js', 'projects.js', 'sync.js', 'sheets.js', 'swipe.js', 'more.js', 'markup.js', 'fonts/barlow-300.woff2', 'fonts/barlow-400.woff2', 'fonts/barlow-500.woff2', 'fonts/barlow-600.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, {cache: 'reload'}))))); self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // address lookups go straight to the network
  // Network first so updates show up; fall back to cache when offline.
  // no-cache: always ask GitHub for the newest copy instead of using the phone's 10-minute web cache.
  e.respondWith(fetch(e.request.url, {cache: 'no-cache', credentials: 'same-origin'}).then(r => { const c = r.clone(); caches.open(VERSION).then(x => x.put(e.request, c)); return r; })
    .catch(() => caches.match(e.request, {ignoreSearch: true}).then(r => r || caches.match('index.html'))));
});
