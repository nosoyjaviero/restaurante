const CACHE_NAME = "mesa-shell-v5";
const APP_SHELL = ["/menu/", "/manifest.webmanifest", "/icons/mesa.svg", "/assets/app.js", "/assets/index.css"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const requestUrl = new URL(event.request.url);
  if (event.request.method !== "GET" || requestUrl.origin !== self.location.origin || requestUrl.pathname.startsWith("/api/")) return;

  if (event.request.mode === "navigate" || ["/assets/app.js", "/assets/index.css"].includes(requestUrl.pathname)) {
    event.respondWith(
      fetch(event.request)
        .then(async (response) => {
          if (response.ok) {
            const copy = response.clone();
            try {
              const cache = await caches.open(CACHE_NAME);
              await cache.put(event.request.mode === "navigate" ? "/" : event.request, copy);
            } catch (error) {
              console.error("No se pudo actualizar la caché de Mesa.", error);
            }
          }
          return response;
        })
        .catch(async () => (await caches.match(event.request.mode === "navigate" ? "/" : event.request))
          ?? (event.request.mode === "navigate" ? await caches.match("/menu/") : undefined)
          ?? Response.error()),
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => cached ?? fetch(event.request).then(async (response) => {
      if (response.ok) {
        const copy = response.clone();
        try {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(event.request, copy);
        } catch (error) {
          console.error("No se pudo guardar el recurso en caché.", error);
        }
      }
      return response;
    })),
  );
});
