const ASSET_VER = '2.2';
const CACHE_PREFIX = 'wows-curve-lab-';
const CACHE_NAME = CACHE_PREFIX + 'v' + ASSET_VER;
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css?v=' + ASSET_VER,
  './boot-guard.js?v=' + ASSET_VER,
  './data.js?v=' + ASSET_VER,
  './app.js?v=' + ASSET_VER
];
const OPTIONAL_ASSETS = [
  './icon.svg',
  './manifest.webmanifest'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(CORE_ASSETS.map(u => new Request(u, { cache: 'no-cache' })));
    await Promise.allSettled(
      OPTIONAL_ASSETS.map(u => cache.add(new Request(u, { cache: 'no-cache' })))
    );
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter(k => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
        .map(k => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

function isCacheable(response) {
  return Boolean(response && response.ok && response.status === 200 && response.type === 'basic');
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (url.origin !== self.location.origin) return;
  const scopePath = new URL(self.registration.scope).pathname;
  if (!url.pathname.startsWith(scopePath)) return;

  // HTML navigation: network-first online; offline falls back to the precached entry paired with ASSET_VER
  // (never overwrites cached index.html with arbitrary navigated assets or mismatched newer HTML).
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        return await fetch(request);
      } catch {
        const cache = await caches.open(CACHE_NAME).catch(() => null);
        if (cache) {
          const hit = (await cache.match('./index.html')) || (await cache.match('./'));
          if (hit) return hit;
        }
        return new Response('当前处于离线状态且尚未缓存页面，请联网后重试。', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    })());
    return;
  }

  // Versioned & static project assets: cache-first with safe network backfill.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME).catch(() => null);
    if (cache) {
      const cached = await cache.match(request);
      if (cached) return cached;
    }
    const fresh = await fetch(request);
    if (cache && isCacheable(fresh)) {
      event.waitUntil(cache.put(request, fresh.clone()).catch(() => {}));
    }
    return fresh;
  })());
});
