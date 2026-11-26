const scope = new URL(self.registration.scope);
const urlFor = (path) => new URL(path, scope).href;
const cachePrefix = `nightshift-shell-${encodeURIComponent(scope.pathname)}-`;
const cacheName = `${cachePrefix}3`;
const indexUrl = urlFor('index.html');
const assets = new Set([
  'styles.css',
  'app.mjs',
  'domain.mjs',
  'dates.mjs',
  'schedule.mjs',
  'payroll.mjs',
  'storage.mjs',
  'register-sw.mjs',
  'site.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
].map(urlFor));

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const requests = [indexUrl, ...assets].map((url) => new Request(url, { cache: 'reload' }));
    await cache.addAll(requests);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith(cachePrefix) && key !== cacheName)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function networkFirst(request, cacheKey) {
  let response;
  try {
    response = await fetch(request, { cache: 'no-cache' });
  } catch {
    // The shell remains available when the connection drops.
  }

  if (response && response.status < 500) {
    if (response.ok) {
      try {
        const cache = await caches.open(cacheName);
        await cache.put(cacheKey, response.clone());
      } catch {
        // A storage quota or platform restriction must not block an online visit.
      }
    }
    return response;
  }

  return (await caches.match(cacheKey, { cacheName })) || response || Response.error();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const hrefWithoutQuery = url.origin + url.pathname;
  const isAppNavigation = request.mode === 'navigate'
    && (hrefWithoutQuery === scope.href || hrefWithoutQuery === indexUrl);

  if (isAppNavigation) {
    event.respondWith(networkFirst(request, indexUrl));
  } else if (assets.has(url.href)) {
    event.respondWith(networkFirst(request, url.href));
  }
});
