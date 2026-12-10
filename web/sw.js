// Receives a file shared to Kritt from another app (Web Share Target, where the platform supports it: Chrome and Edge on Android and desktop).
// It caches nothing else and never answers any other request. The shared file stays on this device until the seller picks a deal and
// confirms the client's consent in the Add a meeting dialog; only then does it go through the normal upload. iOS Safari has no Web Share Target.
const BUCKET = "kritt-shared-file";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "POST" || url.origin !== self.location.origin || url.pathname !== "/share-target") return;
  event.respondWith(
    (async () => {
      try {
        const form = await event.request.formData();
        const file = form.get("file");
        if (file && typeof file === "object" && "size" in file) {
          const cache = await caches.open(BUCKET);
          await cache.put("/shared-file", new Response(file, { headers: { "content-type": file.type || "application/octet-stream", "x-filename": encodeURIComponent(file.name || "shared") } }));
        }
      } catch {
        /* nothing usable was shared: the dialog just opens empty */
      }
      return Response.redirect("/deals?add=1&shared=1", 303);
    })(),
  );
});
