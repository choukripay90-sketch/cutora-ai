// Caches the app shell. Model files are cached separately, by the app, under "cutora-engine-*".
// Hosts often send "Vary: Origin"; ignoring it lets module requests find the cached copy offline.
const SHELL = 'cutora-shell-__BUILD__'
const FILES = __FILES__
self.addEventListener('install', (e) => e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())))
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('cutora-shell-') && k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim())))

// Cross-origin isolation enables multi-threaded inference on hosts that cannot set headers.
const isolate = (r) => {
  if (!r || r.type === 'opaque' || r.status === 0) return r
  const h = new Headers(r.headers)
  h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'require-corp'); h.set('Cross-Origin-Resource-Policy', 'same-origin')
  return new Response(r.status === 204 || r.status === 304 ? null : r.body, { status: r.status, statusText: r.statusText, headers: h })
}
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url)
  if (e.request.method !== 'GET' || u.origin !== location.origin) return
  if (u.pathname.includes('/engine/') && !u.pathname.endsWith('.mjs')) return
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const c = r.clone(); e.waitUntil(caches.open(SHELL).then((s) => s.put('./', c))) } return isolate(r) }).catch(async () => isolate(await caches.match('./', { ignoreVary: true })) || Response.error()))
    return
  }
  e.respondWith(caches.match(e.request, { ignoreVary: true }).then((hit) => isolate(hit) || fetch(e.request).then((r) => {
    if (r.ok && (u.pathname.includes('/assets/') || u.pathname.endsWith('.mjs'))) { const c = r.clone(); e.waitUntil(caches.open(SHELL).then((s) => s.put(e.request, c))) }
    return isolate(r)
  })))
})