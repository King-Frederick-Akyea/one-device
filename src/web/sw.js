// Service worker: makes the phone app installable, receives Android Share-menu posts, and caches the app shell.
const SHELL = 'od-shell-v1';
const FILES = ['/', '/index.html', '/app.css', '/app.js', '/motion.js', '/errs.js', '/mark.svg', '/mark-180.png', '/manifest.webmanifest'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/r/')) return; // live traffic to the laptop: never cached
  if (e.request.method === 'POST' && url.pathname === '/share') return e.respondWith(receiveShare(e.request));
  if (e.request.method !== 'GET') return;
  // network first (always fresh), cached shell when offline
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match('/'))));
});

// Android Share menu -> stash what was shared, then open the app, which sends it with the pairing key.
async function receiveShare(request) {
  const form = await request.formData();
  const cache = await caches.open('od-share');
  let n = 0;
  for (const f of form.getAll('files')) {
    if (typeof f === 'string') continue;
    await cache.put(`/shared/${n++}`, new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || 'file') } }));
  }
  const text = [form.get('title'), form.get('text'), form.get('url')].filter(Boolean).join('\n').trim();
  if (text) await cache.put(`/shared/${n++}`, new Response(text, { headers: { 'content-type': 'text/plain', 'x-text': '1' } }));
  return Response.redirect('/?share=1', 303);
}
