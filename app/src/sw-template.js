/* Körjournal service worker – genereras vid bygget (se vite.config.ts).
 *
 * - App-skalet cachas så att appen öppnas även när telefonen inte är ansluten till Pi:n.
 * - /api/* går alltid mot nätet (data cachas av appen själv i IndexedDB).
 * - Kartbitar (OSM, Esri) cachas (cache-first) så att tidigare visade kartor fungerar offline.
 */
const VERSION = '__VERSION__';
const SHELL = `shell-${VERSION}`;
const TILES = 'tiles-v2';   // v1 kunde innehålla nekade (403) kartbitar – rensas vid aktivering
const ASSETS = __ASSETS__;
const MAX_TILES = 3000;
// Kartkällor (se src/lib/maptiles.ts): OpenStreetMap och Esri.
const TILE_HOSTS = ['tile.openstreetmap.org', 'server.arcgisonline.com'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => (k.startsWith('shell-') && k !== SHELL) || (k.startsWith('tiles-') && k !== TILES)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function trimTiles() {
  const cache = await caches.open(TILES);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (TILE_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith('.' + h))) {
    event.respondWith(
      caches.open(TILES).then(async (cache) => {
        const hit = await cache.match(req.url);
        if (hit) return hit;
        try {
          // CORS (OSM tillåter det) så att felsvar syns och aldrig sparas; bara ursprunget som Referer.
          let res;
          try {
            res = await fetch(req.url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'strict-origin-when-cross-origin' });
          } catch (e) {
            // Kartkällan tillåter inte CORS (eller nätfel): hämta som vanligt, men spara inte (status okänd).
            return await fetch(req);
          }
          if (res.ok) {
            cache.put(req.url, res.clone());
            trimTiles();
          }
          return res;
        } catch (e) {
          return new Response('', { status: 504 });
        }
      }),
    );
    return;
  }

  if (url.origin !== self.location.origin || url.pathname.includes('/api/')) return;

  // App-skal: cache först, uppdatera i bakgrunden.
  event.respondWith(
    caches.open(SHELL).then(async (cache) => {
      const hit = await cache.match(req, { ignoreSearch: true }) ||
        (req.mode === 'navigate' ? await cache.match('./') : undefined);
      const network = fetch(req).then((res) => {
        if (res.ok && ASSETS.some((a) => url.pathname.endsWith(a.replace('./', '/')))) cache.put(req, res.clone());
        return res;
      }).catch(() => undefined);
      return hit || (await network) || new Response('Offline', { status: 503 });
    }),
  );
});
