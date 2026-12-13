// Service worker for the Scramjet frames under /sj/.
// Bundles and runtime are adapted from 55GMS (github.com/55gms/55GMS,
// AGPL-3.0) and Interstellar (github.com/UseInterstellar, AGPL-3.0).
importScripts("/sj/vendor/vendor-worker.js");

const frames = self.$jetController;

// The controller owns routing, activation and worker recovery. Leave local
// requests to the browser instead of intercepting every asset.
self.addEventListener("fetch", (event) => {
  if (frames.shouldRoute(event)) {
    event.respondWith(frames.route(event));
  }
});

// Tell the pages that own a controller when this worker starts again, so a
// restarted worker does not leave their frames unrouted.
setTimeout(async () => {
  const scope = new URL(registration.scope).pathname;
  const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of windows) {
    if (new URL(client.url).pathname.startsWith(scope)) continue;
    client.postMessage({ $controller$swrevive: {} });
  }
}, 100);
