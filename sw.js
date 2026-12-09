/* Service worker: permite abrir la app sin internet. */
const CACHE = 'cuaderno-puesto-v1.10.2';
const ARCHIVOS = ['./', 'index.html', 'app.css', 'app.js', 'voz.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/icon-180.png'];

self.addEventListener('install', e => {
  // cache:'reload' evita copiar archivos viejos que el celular tenga en memoria
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARCHIVOS.map(u => new Request(u, {cache: 'reload'})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Responde desde el caché y actualiza en segundo plano (la nueva versión se ve al volver a abrir).
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async c => {
    const guardado = await c.match(req, {ignoreSearch: true});
    const red = fetch(req).then(res => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => guardado);
    return guardado || red;
  }));
});
