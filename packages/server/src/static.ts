/**
 * Serves the built PWA (packages/web/build) from the same origin as the API.
 *
 * - Hashed files under /_app/immutable/ are cached for a year; everything else
 *   (index.html, service-worker.js, the manifest, icons) is `no-cache`, so a new
 *   deploy and a new service worker are picked up at once.
 * - Unknown GET/HEAD paths outside /api, /auth and /_app whose last segment has no
 *   file extension are client-side routes and get index.html (SPA fallback). Any
 *   other miss, including a missing asset, is a 404.
 * - Every response carries a Content-Security-Policy, X-Content-Type-Options and
 *   Referrer-Policy. SvelteKit's adapter-static puts its bootstrap in an inline
 *   <script>, so script-src allows exactly that script by SHA-256 hash, computed
 *   from index.html at startup, rather than 'unsafe-inline'. Stylesheets must come
 *   from 'self', but style *attributes* are allowed (style-src-attr 'unsafe-inline'):
 *   SvelteKit's runtime route announcer and app.html's wrapper div use them. Inline
 *   CSS cannot run script; song SVGs are sanitised client-side and keep no style
 *   attributes anyway. frame-ancestors 'none' stops other sites framing the app.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance, FastifyReply } from "fastify";

const IMMUTABLE = "public, max-age=31536000, immutable";
const NO_CACHE = "no-cache";

const sha256 = (text: string) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

/** Builds the CSP for the app shell, allowing its inline script(s) by hash. */
export function contentSecurityPolicy(indexHtml: string): string {
  const scripts = [...indexHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => sha256(m[1]!));
  return [
    "default-src 'self'",
    ["script-src 'self'", ...new Set(scripts)].join(" "),
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "img-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

function isClientRoute(url: string): boolean {
  const pathname = url.split("?")[0]!;
  if (/^\/(api|auth|_app)(\/|$)/.test(pathname)) return false;
  const last = pathname.slice(pathname.lastIndexOf("/") + 1);
  return !last.includes(".");
}

export function registerStatic(app: FastifyInstance, webDir: string): void {
  const index = fs.readFileSync(path.join(webDir, "index.html"), "utf8");
  const csp = contentSecurityPolicy(index);

  app.addHook("onSend", async (_request, reply) => {
    reply.header("content-security-policy", csp);
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "same-origin");
  });

  app.register(fastifyStatic, {
    root: webDir,
    index: false,
    cacheControl: false,
    setHeaders(reply, filePath) {
      const rel = path.relative(webDir, filePath).split(path.sep).join("/");
      reply.header("cache-control", rel.startsWith("_app/immutable/") ? IMMUTABLE : NO_CACHE);
    },
  });

  const shell = (reply: FastifyReply) =>
    reply.code(200).type("text/html; charset=utf-8").header("cache-control", NO_CACHE).send(index);
  app.get("/", (_request, reply) => shell(reply));
  app.setNotFoundHandler((request, reply) => {
    if ((request.method === "GET" || request.method === "HEAD") && isClientRoute(request.url)) return shell(reply);
    return reply.code(404).send({ error: "not found" });
  });
}
