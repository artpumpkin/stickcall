/* Stick Call service worker: caches the app's own files for faster loading and offline launch.
 * It never stores personal data, and never touches the relay (/ws), the API (/api/) or /healthz. */
'use strict';

const VERSION = 'v11';
const SHELL = `stickcall-shell-${VERSION}`; // pages, manifest, icons
const ASSETS = `stickcall-assets-${VERSION}`; // /assets/* (hashed, immutable)
const RUNTIME = `stickcall-runtime-${VERSION}`; // other same-origin GETs (stale-while-revalidate)
const MODELS = 'stickcall-models-v1'; // /models/* and /mpwasm/* (~20 MB); bump only when the model changes
const KEEP = new Set([SHELL, ASSETS, RUNTIME, MODELS]);

const PAGES = ['/', '/terms', '/privacy'];
const PRECACHE = [
  ...PAGES,
  '/manifest.webmanifest',
  '/favicon.svg',
  '/favicon.ico',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/og.png',
];
const NAV_TIMEOUT_MS = 3000;
const MAX_ASSETS = 80; // hashed files pile up across deploys; keep the newest

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

const cacheable = (res) => !!res && res.status === 200 && res.type === 'basic';

/** Pull the hashed /assets/* files a page or stylesheet references, so the app opens offline after the first visit. */
function assetRefs(text) {
  const out = new Set();
  const re = /(?:href|src)="(\/assets\/[^"?#]+)"|url\(\s*['"]?(\/assets\/[^'")?#]+)/g;
  let m;
  while ((m = re.exec(text))) {
    const u = m[1] || m[2];
    if (!u.endsWith('.woff')) out.add(u); // woff2 is enough for every browser that has service workers
  }
  return [...out];
}

async function precache() {
  const shell = await caches.open(SHELL);
  const assets = await caches.open(ASSETS);
  const found = new Set();
  await Promise.allSettled(
    PRECACHE.map(async (url) => {
      const res = await fetch(new Request(url, { cache: 'reload' }));
      if (!cacheable(res)) return;
      if (PAGES.includes(url)) for (const a of assetRefs(await res.clone().text())) found.add(a);
      await shell.put(url, res);
    }),
  );
  // Second pass: stylesheets reference fonts.
  const css = [...found].filter((a) => a.endsWith('.css'));
  await Promise.allSettled(
    css.map(async (url) => {
      const res = await fetch(new Request(url, { cache: 'reload' }));
      if (!cacheable(res)) return;
      for (const a of assetRefs(await res.clone().text())) found.add(a);
      await assets.put(url, res);
    }),
  );
  await Promise.allSettled(
    [...found]
      .filter((a) => !css.includes(a))
      .map(async (url) => {
        if (await assets.match(url)) return;
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (cacheable(res)) await assets.put(url, res);
      }),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n.startsWith('stickcall-') && !KEEP.has(n)).map((n) => caches.delete(n)));
      if (self.registration.navigationPreload) {
        try { await self.registration.navigationPreload.enable(); } catch { /* not supported */ }
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && (event.data === 'SKIP_WAITING' || event.data.type === 'SKIP_WAITING')) self.skipWaiting();
});

/** Cache key for a navigation: the page path without its query (so /?source=pwa maps to /). */
function pageKey(url) {
  const p = url.pathname.replace(/\/index\.html$/, '/').replace(/\.html$/, '');
  return p === '' ? '/' : p;
}

async function navigate(event, url) {
  const key = pageKey(url);
  const cache = await caches.open(SHELL);
  const network = (async () => {
    const preloaded = await event.preloadResponse;
    const res = preloaded || (await fetch(event.request));
    if (cacheable(res) && PAGES.includes(key)) {
      const copy = res.clone();
      event.waitUntil(cache.put(key, copy));
    }
    return res;
  })();
  // Keep the network request alive for the cache update even if the timeout wins.
  event.waitUntil(network.catch(() => {}));

  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NAV_TIMEOUT_MS));
  try {
    const res = await Promise.race([network, timeout]);
    if (res && res.status < 500) return res; // a 502 during a deploy restart falls back to the cached app
    if (res) { const cached = (await cache.match(key)) || (await cache.match('/')); return cached || res; }
  } catch { /* offline or network error: fall through to the cache */ }

  const cached = (await cache.match(key)) || (await cache.match('/'));
  if (cached) return cached;
  try {
    return await network; // nothing cached yet: wait for the slow network after all
  } catch {
    return new Response(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline · Stick Call</title><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#07060f;color:#f4f1ff;font:16px system-ui,sans-serif;text-align:center;padding:24px"><p>You are offline. Stick Call needs a connection to find a partner.</p></body>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
  }
}

async function cacheFirst(event, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(event.request, { ignoreSearch: cacheName === MODELS });
  if (hit) return hit;
  const res = await fetch(event.request);
  if (cacheable(res)) {
    const put = cache.put(event.request, res.clone()).then(() => cacheName === MODELS && pruneRuntime(cache, event.request.url));
    event.waitUntil(cacheName === ASSETS ? put.then(() => trim(ASSETS, MAX_ASSETS)) : put);
  }
  return res;
}

/** Drop MediaPipe runtimes from older releases once a new versioned /mpwasm/<v>/ file is cached. */
async function pruneRuntime(cache, url) {
  const m = new URL(url).pathname.match(/^\/mpwasm\/([^/]+)\//);
  if (!m) return;
  for (const req of await cache.keys()) {
    const p = new URL(req.url).pathname;
    if (p.startsWith('/mpwasm/') && !p.startsWith(`/mpwasm/${m[1]}/`)) await cache.delete(req);
  }
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(RUNTIME);
  const hit = (await cache.match(event.request)) || (await caches.match(event.request, { cacheName: SHELL }));
  const update = fetch(event.request).then((res) => {
    if (cacheable(res)) return cache.put(event.request, res.clone()).then(() => res);
    return res;
  });
  if (hit) {
    event.waitUntil(update.catch(() => {}));
    return hit;
  }
  return update;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname;
  if (p === '/ws' || p.startsWith('/ws/') || p.startsWith('/api/') || p === '/api' || p === '/healthz' || p === '/sw.js') return;
  if (req.headers.has('range')) return; // let the browser handle partial requests

  if (req.mode === 'navigate') return event.respondWith(navigate(event, url));
  if (p.startsWith('/assets/')) return event.respondWith(cacheFirst(event, ASSETS));
  if (p.startsWith('/models/') || p.startsWith('/mpwasm/')) return event.respondWith(cacheFirst(event, MODELS));
  event.respondWith(staleWhileRevalidate(event));
});
