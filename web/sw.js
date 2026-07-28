// Minimal service worker: caches the app shell so the window opens instantly and
// shows a proper "your PC is offline" screen instead of a browser error.
//
// It deliberately caches ONLY the shell (html/css/js/icons). Your business data
// is never stored on the phone — every number is fetched live from your PC, so a
// lost phone holds nothing.

const SHELL = 'assistant-shell-v1';
const FILES = [
  '/', '/index.html', '/styles.css', '/app.js',
  '/vendor/chart.umd.min.js',
  '/icons/icon-192.png', '/icons/icon-512.png',
  '/manifest.webmanifest',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Never cache API calls or pairing — those must always hit the PC live.
  if (url.pathname.startsWith('/api/') || url.pathname === '/pair') return;
  if (e.request.method !== 'GET') return;

  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(SHELL).then((c) => c.put(e.request, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || caches.match('/index.html')))
  );
});
