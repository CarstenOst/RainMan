// Caches only the app shell so RainMan opens offline. Weather data and map tiles always come
// from the network: a stale radar picture is worse than none.
const CACHE = 'rainman-shell-v1';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

const remember = (request, response) => {
  if (response.ok) {
    const copy = response.clone();
    caches.open(CACHE).then((cache) => cache.put(request, copy));
  }
  return response;
};

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    // network first so a new deploy shows up right away
    event.respondWith(
      fetch(request)
        .then((response) => remember(request, response))
        .catch(async () => (await caches.match(request)) ?? (await caches.match('./')) ?? Response.error()),
    );
    return;
  }
  // build assets have content hashes in their names, so a cached copy is always current
  event.respondWith(caches.match(request).then((hit) => hit ?? fetch(request).then((response) => remember(request, response))));
});
