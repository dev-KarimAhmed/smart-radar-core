// bynkcom Standalone Sovereign Service Worker (V3.0 - Zero External Worker Dependency)
const CACHE_VERSION = 'bynkcom-pwa-v3';
const SHELL_CACHE = `${CACHE_VERSION}-shell`;
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const PAGES_CACHE = `${CACHE_VERSION}-pages`;
const OFFLINE_FALLBACK_URL = '/offline.html';

const PRECACHE_URLS = [
  OFFLINE_FALLBACK_URL,
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/logo-square.png',
];

const STATIC_ASSET_PATTERN = /^\/(?:_next\/static\/|icons\/|assets\/|sounds\/)/;
const NEVER_CACHE_PREFIXES = ['/api/', '/admin'];

function isNeverCachedPath(pathname) {
  return NEVER_CACHE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix),
  );
}

function isCacheableSuccess(response) {
  if (!response || response.status !== 200) return false;
  if (response.type !== 'basic' && response.type !== 'cors') return false;
  const cacheControl = (response.headers.get('Cache-Control') || '').toLowerCase();
  if (cacheControl.includes('no-store') || cacheControl.includes('private')) return false;
  return true;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        Promise.all(
          PRECACHE_URLS.map((url) =>
            cache.add(new Request(url, { cache: 'reload' })).catch(() => undefined),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  const activeCaches = new Set([SHELL_CACHE, STATIC_CACHE, PAGES_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => !activeCaches.has(key))
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function handleNavigationRequest(request, url) {
  const pathnameKey = new Request(url.origin + url.pathname, { method: 'GET' });
  try {
    const networkResponse = await fetch(request);
    if (networkResponse && networkResponse.ok && !isNeverCachedPath(url.pathname)) {
      const copy = networkResponse.clone();
      caches
        .open(PAGES_CACHE)
        .then((cache) => cache.put(pathnameKey, copy))
        .catch(() => undefined);
    }
    return networkResponse;
  } catch {
    const pagesCache = await caches.open(PAGES_CACHE);
    const exactMatch = await pagesCache.match(request);
    if (exactMatch) return exactMatch;

    const pathnameMatch = await pagesCache.match(pathnameKey);
    if (pathnameMatch) return pathnameMatch;

    const shellCache = await caches.open(SHELL_CACHE);
    const offlinePage = await shellCache.match(OFFLINE_FALLBACK_URL);
    if (offlinePage) return offlinePage;

    return new Response('Offline', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

async function handleStaticAssetRequest(request) {
  const staticCache = await caches.open(STATIC_CACHE);
  const cached = await staticCache.match(request);
  if (cached) return cached;

  const networkResponse = await fetch(request);
  if (isCacheableSuccess(networkResponse)) {
    staticCache.put(request, networkResponse.clone()).catch(() => undefined);
  }
  return networkResponse;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isNeverCachedPath(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigationRequest(request, url));
    return;
  }

  if (STATIC_ASSET_PATTERN.test(url.pathname)) {
    event.respondWith(handleStaticAssetRequest(request));
  }
});
