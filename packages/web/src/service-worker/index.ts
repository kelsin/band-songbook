import { version } from "$app/env";
import { assets, immutable } from "$app/manifest";
import { self } from "$app/service-worker";

const CACHE = `shell-${version}`;
const SHELL = "index.html";

/** Manifest paths are relative to the base path, which is the worker's scope. */
const url = (path: string) => new URL(path.replace(/^\//, ""), self.registration.scope).href;

const PRECACHE = [...immutable.map((f) => f.path), ...assets.map((f) => f.path), SHELL].map(url);

/** The API and auth flow are network only: never served from or written to a cache. */
function isNetworkOnly(u: URL): boolean {
  const scope = new URL(self.registration.scope).pathname;
  const rest = u.pathname.startsWith(scope) ? u.pathname.slice(scope.length) : u.pathname.slice(1);
  return /^(api|auth)(\/|$)/.test(rest);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(PRECACHE);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const u = new URL(request.url);
  if (u.origin !== self.location.origin || isNetworkOnly(u)) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      // SPA: every navigation gets the cached app shell, so the app opens offline.
      if (request.mode === "navigate") {
        const shell = await cache.match(url(SHELL));
        if (shell) return shell;
        return fetch(request);
      }
      return (await cache.match(request)) ?? fetch(request);
    })(),
  );
});
