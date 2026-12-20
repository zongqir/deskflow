const CACHE_NAME = "deskflow-shell-__DESKFLOW_BUILD__";
const SHELL_URLS = [
  "/",
  "/index.html",
  "/theme-init.js",
  "/manifest.webmanifest",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
];
const PRECACHE_ASSETS = /*__DESKFLOW_PRECACHE__*/[];
const DEFERRED_PRECACHE_ASSETS = /*__DESKFLOW_DEFERRED_PRECACHE__*/[];

async function cacheUrlsWithLimit(cache, urls, limit) {
  if (!Array.isArray(urls) || urls.length === 0) return;
  let idx = 0;
  const workerCount = Math.min(Math.max(1, limit), urls.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (idx < urls.length) {
      const url = urls[idx++];
      try {
        if (await cache.match(url)) continue;
        await cache.add(url);
      } catch {
        // non-fatal best-effort precache
      }
    }
  });
  await Promise.all(workers);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        await cache.addAll(SHELL_URLS);
        await cacheUrlsWithLimit(cache, PRECACHE_ASSETS, 4);
      })
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
      .then(() => {
        if (Array.isArray(DEFERRED_PRECACHE_ASSETS) && DEFERRED_PRECACHE_ASSETS.length > 0) {
          void caches
            .open(CACHE_NAME)
            .then((cache) => cacheUrlsWithLimit(cache, DEFERRED_PRECACHE_ASSETS, 2))
            .catch(() => {});
        }
      })
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never cache dynamic API endpoints or the service worker script itself
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;

  // Navigation requests & manifest: network-first (bypass HTTP cache), fallback to cached shell offline
  if (req.mode === "navigate" || url.pathname === "/manifest.webmanifest") {
    const cacheKey = req.mode === "navigate" ? "/index.html" : req;
    event.respondWith(
      fetch(new Request(req, { cache: "no-store" }))
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy)).catch(() => {})
            );
          }
          return res;
        })
        .catch(() => caches.match(cacheKey))
    );
    return;
  }

  // Vite content-hashed immutable assets: pure cache-first (zero redundant network traffic on hit)
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {})
            );
          }
          return res;
        });
      })
    );
    return;
  }

  // Non-hashed static assets (icons, etc.): stale-while-revalidate properly bound to event.waitUntil
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(new Request(req, { cache: "no-cache" }))
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {})
            );
          }
          return res;
        })
        .catch(() => cached);
      if (cached) {
        event.waitUntil(networkFetch.then(() => {}).catch(() => {}));
        return cached;
      }
      return networkFetch;
    })
  );
});
