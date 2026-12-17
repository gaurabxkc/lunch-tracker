importScripts("./idb.js");

const CACHE_NAME = "lunch-tracker-v32";
const SYNC_TAG = "sync-lunch-queue";
const LOCK_NAME = "lunch_outbox_sync";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./style.css?v=32",
  "./idb.js?v=23",
  "./config.js?v=31",
  "./calc.js?v=30",
  "./app.js?v=31",
  "./manifest.json",
  "./icon.svg?v=14",
  "./avatars/ink/me.jpg?v=31",
  "./avatars/ink/kaushal.jpg?v=31",
  "./avatars/ink/himans.jpg?v=31",
  "./avatars/ink/biraj.jpg?v=31",
  "./avatars/ink/tirtha.jpg?v=31",
  "./avatars/ink/prince.jpg?v=31",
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

// ==================== LOCKED BACKGROUND SYNC (ZERO DUPLICATES) ====================
async function withSyncLock(fn) {
  if (self.navigator && self.navigator.locks && self.navigator.locks.request) {
    return self.navigator.locks.request(LOCK_NAME, fn);
  }
  return fn();
}

async function syncOutboxInSW() {
  return withSyncLock(async () => {
    const meta = await self.LunchDB.getMeta();
    if (!meta || !meta.apiUrl || !meta.username || !meta.pin || meta.role !== "admin") {
      return;
    }
    const items = await self.LunchDB.getOutbox();
    if (!items.length) return;

    let syncedCount = 0;
    let lastServerRes = null;

    for (const item of items) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      let res;
      try {
        res = await fetch(meta.apiUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          signal: controller.signal,
          body: JSON.stringify({
            action: "add_entry",
            clientId: item.clientId,
            username: meta.username,
            pin: meta.pin,
            me: item.me || 0,
            amounts: item.amounts || {},
            remarks: item.remarks || "",
            date: item.sheetDate || "",
            day: item.day || "",
            limit: 50,
          }),
        });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        throw new Error("HTTP " + res.status);
      }
      const data = await res.json();
      if (!data.ok) {
        if (String(data.error || "").toLowerCase().includes("invalid")) {
          return;
        }
        throw new Error(data.error || "Sync error");
      }
      await self.LunchDB.remove(item.clientId);
      syncedCount++;
      lastServerRes = data;
    }

    if (syncedCount > 0) {
      const clients = await self.clients.matchAll({ includeUncontrolled: true });
      clients.forEach((client) => {
        client.postMessage({
          type: "BG_SYNC_DONE",
          syncedCount,
          data: lastServerRes,
        });
      });
    }
  });
}

self.addEventListener("sync", (event) => {
  if (event.tag === SYNC_TAG) {
    event.waitUntil(syncOutboxInSW());
  }
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SYNC_NOW") {
    event.waitUntil(syncOutboxInSW());
  }
});

// ==================== FETCH CACHE ====================
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    url.hostname.includes("script.google.com") ||
    url.hostname.includes("googleusercontent.com")
  ) {
    return;
  }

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
