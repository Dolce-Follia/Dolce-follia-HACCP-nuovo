/* Dolce Follia HACCP — guscio offline (27/12/2026)
   Permette di APRIRE l'app senza Internet: pagina e file vengono
   dalla cache del telefono. Con Internet si scarica sempre la
   versione fresca (rete per prima), la cache e' solo la riserva.
   I dati HACCP NON passano di qui: li gestisce app.js con la sua
   coda offline (df_haccp_pending_v1). Le chiamate a Supabase non
   vengono mai messe in cache. */
const CACHE_NAME = "dolce-follia-haccp-shell-v1";

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(["./", "./index.html"]).catch(() => {})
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

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Mai cache per Supabase (dati e login devono essere veri).
  if (url.hostname.endsWith("supabase.co")) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && (res.ok || res.type === "opaque")) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(req, { ignoreSearch: true }).then((cached) => {
          if (cached) return cached;
          if (req.mode === "navigate") return caches.match("./index.html", { ignoreSearch: true });
          throw new Error("Offline e file non in cache: " + req.url);
        })
      )
  );
});
