// Service worker: o app abre e funciona sem internet.
// Cada versão nova muda o nome do CACHE: o aparelho baixa tudo de novo e o app recarrega uma vez
// (também apaga o cache do app anterior).
const CACHE = 'nsx-v52';
const ASSETS = ['./', 'index.html', 'styles.css', 'catalogo.js', 'nucleo.js', 'app.js', 'manifest.webmanifest', 'icon.svg', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const ks = await caches.keys();
    await Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const u = new URL(req.url);
  if (req.method !== 'GET' || u.origin !== location.origin || u.pathname.endsWith('dados.enc')) return; // a base publicada vem sempre da rede
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = (await c.match(req, { ignoreSearch: true }))
      || (req.mode === 'navigate' ? (await c.match('./')) || (await c.match('index.html')) : null);
    const net = fetch(req, { cache: 'no-cache' }).then((r) => { if (r.ok && r.type === 'basic') c.put(req, r.clone()); return r; });
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    try { return await net; } catch { return new Response('Sem internet e sem cópia deste arquivo no aparelho.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }); }
  })());
});
