// Offline cache. Every file of one deploy is cached together under that deploy's version, so
// the app always runs a consistent set (page, worker and wasm from the same build). A new
// version installs in the background and waits; the page decides when it is safe to switch
// (never during a game). See checkForUpdate in app.js.

const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = `neutroemu-${VERSION}`;

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // The query string makes the CDN fetch this deploy's files, not stale cached ones.
    await Promise.all(FILES.map(async (f) => {
      const res = await fetch(`${f}?v=${VERSION}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`${f}: ${res.status}`);
      await cache.put(f, res);
    }));
    if (!self.registration.active) await self.skipWaiting(); // first install: nothing to protect
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('neutroemu-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const scope = new URL(self.registration.scope);
    const path = req.mode === 'navigate' ? './' : `./${url.pathname.slice(scope.pathname.length)}`;
    return (await cache.match(path)) || fetch(req);
  })());
});
