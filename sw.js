const CACHE_NAME = "lunch-tracker-v22";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./style.css?v=22",
  "./config.js?v=18",
  "./calc.js?v=18",
  "./app.js?v=21",
  "./manifest.json",
  "./icon.svg?v=14",
  "./avatars/me.jpg?v=18",
  "./avatars/kaushal.jpg",
  "./avatars/himans.jpg?v=17",
  "./avatars/biraj.jpg?v=18",
  "./avatars/tirtha.jpg",
  "./avatars/prince.jpg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    url.hostname.includes("script.google.com") ||
    url.hostname.includes("googleusercontent.com")
  ) {
    return;
  }

  // HTML navigation: network with 2.5s timeout, instant fallback to cached index.html offline
  if (event.request.mode === "navigate" || url.pathname.endsWith("/") || url.pathname.endsWith(".html")) {
    event.respondWith(
      Promise.race([
        fetch(event.request).then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put("./index.html", clone));
          }
          return res;
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2500)),
      ]).catch(() => caches.match("./index.html").then((r) => r || caches.match("./")))
    );
    return;
  }

  // Static assets (CSS/JS/SVG/Fonts): instant cache-first + background revalidate
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request)
        .then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
