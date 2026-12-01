// Service worker: deixa o app funcionando sem internet.
// Com sinal: busca a versão mais nova (até 4 s) e guarda no cache.
// Sem sinal (ou rede lenta): usa o que está no cache.
const CACHE = 'ns-v30';
const ASSETS = ['./', 'index.html', 'styles.css', 'app.js', 'manifest.webmanifest', 'icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const net = fetch(req, { cache: 'no-cache' }).then((r) => { if (r.ok) c.put(req, r.clone()); return r; });
    const timeout = new Promise((res) => setTimeout(res, 4000, null));
    try {
      const r = await Promise.race([net, timeout]);
      if (r) return r;
    } catch { /* offline */ }
    const hit = await c.match(req, { ignoreSearch: true });
    return hit || net;
  })());
});
