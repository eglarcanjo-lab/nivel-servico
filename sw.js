// Service worker: o app abre e funciona sem internet.
// Arquivos do app: vêm do cache na hora (mesmo sem sinal ou com sinal fraco) e são atualizados em segundo plano.
// Cada versão nova muda o nome do CACHE: o aparelho baixa tudo de novo e o app recarrega uma vez.
const CACHE = 'ns-v43';
const ASSETS = ['./', 'index.html', 'styles.css', 'app.js', 'manifest.webmanifest', 'icon.svg', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  // cache: 'reload' = ignora o cache HTTP do navegador e pega os arquivos novos do servidor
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
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return; // nuvem (Supabase) passa direto
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = (await c.match(req, { ignoreSearch: true }))
      || (req.mode === 'navigate' ? (await c.match('./')) || (await c.match('index.html')) : null);
    const net = fetch(req, { cache: 'no-cache' }).then((r) => { if (r.ok && r.type === 'basic') c.put(req, r.clone()); return r; });
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    try { return await net; } catch { return new Response('Sem internet e sem cópia deste arquivo no aparelho.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }); }
  })());
});
