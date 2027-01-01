/* Dolce Follia HACCP — guscio offline v2 (01/01/2027)
   Apre l'app subito anche con Wi-Fi/4G debole del laboratorio:
   se la rete non risponde entro 4 secondi usa la copia salvata
   sul telefono. Con rete veloce scarica sempre la versione
   aggiornata. I dati HACCP NON passano di qui: li gestisce
   app.js con la sua coda offline. Supabase mai in cache. */
const CACHE_NAME = "dolce-follia-haccp-shell-v2";
const CORE_ASSETS = ["./", "./index.html", "./style.css", "./data.js"];
const NETWORK_TIMEOUT_MS = 4000;

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(CORE_ASSETS.map((url) => cache.add(url).catch(() => {})))
    )
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function fetchWithTimeout(req, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(req, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Mai cache per Supabase (dati e login devono essere veri).
  if (url.hostname.endsWith("supabase.co")) return;
  const isSameOrigin = url.origin === self.location.origin;
  event.respondWith((async () => {
    try {
      const res = isSameOrigin
        ? await fetchWithTimeout(req, NETWORK_TIMEOUT_MS)
        : await fetch(req);
      if (res && (res.ok || res.type === "opaque")) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
      }
      return res;
    } catch (err) {
      const cached = await caches.match(req, { ignoreSearch: true });
      if (cached) return cached;
      if (req.mode === "navigate") {
        const fallbackPage = await caches.match("./index.html", { ignoreSearch: true });
        if (fallbackPage) return fallbackPage;
      }
      return new Response("Connessione assente", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }
  })());
});
