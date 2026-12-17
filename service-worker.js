const CACHE_PREFIX = 'boardgame-manager-shell-';
// Bump the suffix when a shell file changes; waiting updates leave open pages untouched.
const CACHE_NAME = `${CACHE_PREFIX}v12`;
const SHELL_FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'style.css',
  'app.js',
  'catalog.js',
  'pwa.js',
  'storage.js',
  'zip-backup.js',
  'public-export.js',
  'service-worker.js',
  'vendor/fflate.min.js',
  'vendor/qrcode-generator.js',
  'vendor/fflate-LICENSE.txt',
  'vendor/qrcode-generator-LICENSE.txt',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
  'icons/icon-512.png'
];
const SHELL_URLS = new Set(SHELL_FILES.map(file =>
  new URL(file, self.registration.scope).href));
const INDEX_URL = new URL('index.html', self.registration.scope).href;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(SHELL_FILES.map(file =>
      new Request(new URL(file, self.registration.scope), { cache: 'reload' })));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const cacheNames = await caches.keys();
    await Promise.all(cacheNames
      .filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type !== 'BOARDGAME_GET_VERSION') return;
  event.ports?.[0]?.postMessage({ cacheName: CACHE_NAME });
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const requestUrl = new URL(request.url);
  if (requestUrl.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    const appPath = new URL('./', self.registration.scope).pathname;
    if (requestUrl.pathname !== appPath &&
        requestUrl.pathname !== new URL(INDEX_URL).pathname) return;
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      return await cache.match(INDEX_URL) || fetch(request);
    })());
    return;
  }

  if (!SHELL_URLS.has(requestUrl.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    return await cache.match(request) || fetch(request);
  })());
});
