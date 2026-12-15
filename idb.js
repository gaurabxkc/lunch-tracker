// Non-volatile IndexedDB storage shared between Window (app.js) and Service Worker (sw.js)
(function (root) {
  const DB_NAME = "lunch_tracker_db";
  const DB_VERSION = 1;
  const STORE_OUTBOX = "outbox";
  const STORE_META = "meta";

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          db.createObjectStore(STORE_OUTBOX, { keyPath: "clientId" });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function withStore(storeName, mode, fn) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let result;
      try {
        result = fn(store);
      } catch (err) {
        reject(err);
        return;
      }
      tx.oncomplete = () => resolve(result && "result" in result ? result.result : result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("IndexedDB aborted"));
    });
  }

  const LunchDB = {
    async saveMeta(meta) {
      return withStore(STORE_META, "readwrite", (s) =>
        s.put({ key: "auth", ...meta })
      );
    },
    async getMeta() {
      return withStore(STORE_META, "readonly", (s) => s.get("auth"));
    },
    async clearMeta() {
      return withStore(STORE_META, "readwrite", (s) => s.delete("auth"));
    },
    async enqueue(entry) {
      return withStore(STORE_OUTBOX, "readwrite", (s) => s.put(entry));
    },
    async getOutbox() {
      const items = await withStore(STORE_OUTBOX, "readonly", (s) => s.getAll());
      return (items || []).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    },
    async remove(clientId) {
      return withStore(STORE_OUTBOX, "readwrite", (s) => s.delete(clientId));
    },
    async clearOutbox() {
      return withStore(STORE_OUTBOX, "readwrite", (s) => s.clear());
    },
  };

  root.LunchDB = LunchDB;
})(typeof self !== "undefined" ? self : window);
