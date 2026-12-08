import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildApp, createDeps } from "../src/app";
import type { AuthProvider } from "../src/auth";
import { loadEnv } from "../src/config";
import { contentSecurityPolicy, registerStatic } from "../src/static";

const SCRIPT = "\n  window.boot = 1;\n";
const INDEX = `<!doctype html><html><head><link href="/_app/immutable/entry/start.abc.js" rel="modulepreload"></head>
<body><div style="display: contents"><script>${SCRIPT}</script></div></body></html>`;
const hash = (s: string) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;

const provider: AuthProvider = {
  id: "oidc",
  name: "OIDC",
  async authorizationUrl() {
    return "https://idp.test/authorize";
  },
  async exchange() {
    throw new Error("unused");
  },
};

let tmp: string;
let app: FastifyInstance;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "static-"));
  const web = path.join(tmp, "web");
  fs.mkdirSync(path.join(web, "_app/immutable/entry"), { recursive: true });
  fs.writeFileSync(path.join(web, "index.html"), INDEX);
  fs.writeFileSync(path.join(web, "service-worker.js"), "self.addEventListener('fetch', () => {});");
  fs.writeFileSync(path.join(web, "manifest.webmanifest"), "{}");
  fs.writeFileSync(path.join(web, "_app/immutable/entry/start.abc.js"), "export const x = 1;");
  fs.writeFileSync(path.join(tmp, "secret.txt"), "outside the web root");
  fs.mkdirSync(path.join(tmp, "data"));
  const deps = createDeps({
    dataDir: path.join(tmp, "data"),
    auth: { baseUrl: "http://localhost:3000", providers: [provider], sessionSecret: "s".repeat(32), setupToken: "t".repeat(32) },
    renderSong: async () => ({ blocks: {}, chords: {}, chordErrors: {} }),
  });
  app = buildApp(deps);
  registerStatic(app, web);
});

afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const get = (url: string, method: "GET" | "HEAD" | "POST" = "GET") => app.inject({ method, url });

describe("static PWA", () => {
  test("serves index.html for / and client routes, with no-cache", async () => {
    for (const url of ["/", "/songs/abc-123", "/songs/abc/edit", "/setlists?x=1"]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(200);
      expect(res.headers["content-type"]).toMatch(/^text\/html/);
      expect(res.headers["cache-control"]).toBe("no-cache");
      expect(res.body).toBe(INDEX);
    }
  });

  test("HEAD on a client route gets the shell headers", async () => {
    const res = await get("/songs/abc", "HEAD");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/html/);
  });

  test("missing assets and non-GET misses are 404, not the shell", async () => {
    for (const url of ["/_app/immutable/entry/missing.js", "/_app/version", "/missing.png", "/icon-1024.png"]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.body).not.toContain("<!doctype html>");
    }
    expect((await get("/songs/abc", "POST")).statusCode).toBe(404);
  });

  test("unknown /api and /auth paths are JSON 404s, not the shell", async () => {
    for (const url of ["/api/nope", "/api", "/auth/nope"]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.json()).toEqual({ error: "not found" });
    }
  });

  test("API and auth routes are unaffected", async () => {
    const me = await get("/api/me");
    expect(me.statusCode).toBe(401);
    expect(me.json()).toMatchObject({ error: "unauthorized" });
    const login = await get("/auth/login");
    expect(login.statusCode).toBe(302);
    expect(login.headers.location).toBe("https://idp.test/authorize");
  });

  test("hashed assets are immutable; the service worker is no-cache JavaScript", async () => {
    const asset = await get("/_app/immutable/entry/start.abc.js");
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(asset.headers["content-type"]).toMatch(/javascript/);

    const sw = await get("/service-worker.js");
    expect(sw.statusCode).toBe(200);
    expect(sw.headers["content-type"]).toMatch(/^(application|text)\/javascript/);
    expect(sw.headers["cache-control"]).toBe("no-cache");

    expect((await get("/index.html")).headers["cache-control"]).toBe("no-cache");
    expect((await get("/manifest.webmanifest")).headers["cache-control"]).toBe("no-cache");
  });

  test("does not serve files outside the web root", async () => {
    for (const url of ["/../secret.txt", "/%2e%2e/secret.txt", "/_app/../../secret.txt"]) {
      const res = await get(url);
      expect(res.statusCode, url).not.toBe(200);
      expect(res.body).not.toContain("outside the web root");
    }
  });

  test("every response carries the CSP and hardening headers", async () => {
    for (const url of ["/", "/songs/x", "/service-worker.js", "/_app/immutable/entry/start.abc.js", "/api/me", "/missing.png"]) {
      const res = await get(url);
      expect(res.headers["content-security-policy"], url).toBe(contentSecurityPolicy(INDEX));
      expect(res.headers["x-content-type-options"], url).toBe("nosniff");
      expect(res.headers["referrer-policy"], url).toBe("same-origin");
    }
  });
});

describe("contentSecurityPolicy", () => {
  test("allows only the shell's own inline script, by hash", () => {
    expect(contentSecurityPolicy(INDEX)).toBe(
      [
        "default-src 'self'",
        `script-src 'self' ${hash(SCRIPT)}`,
        "style-src 'self'",
        "style-src-attr 'unsafe-inline'",
        "frame-src 'none'",
        "frame-ancestors 'none'",
        "img-src 'self' data:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join("; "),
    );
  });

  test("external scripts add no hash", () => {
    const csp = contentSecurityPolicy('<script src="/a.js"></script><script type="module" src="/b.js"></script>');
    expect(csp).toContain("script-src 'self'; style-src");
  });
});

describe("loadEnv", () => {
  const base = {
    SONGBOOK_BASE_URL: "https://songs.example.com",
    SONGBOOK_OIDC_ISSUER: "https://idp.example.com",
    SONGBOOK_OIDC_CLIENT_ID: "id",
    SONGBOOK_OIDC_CLIENT_SECRET: "secret",
  };

  test("defaults the data dir to /data", () => {
    const env = loadEnv(base);
    expect(env.dataDir).toBe("/data");
    expect(env.providers).toEqual({ oidc: { issuerUrl: "https://idp.example.com", clientId: "id", clientSecret: "secret" } });
    expect(loadEnv({ ...base, SONGBOOK_DATA_DIR: "/srv/x", SONGBOOK_WEB_DIR: "/w" })).toMatchObject({
      dataDir: "/srv/x",
      webDir: "/w",
    });
  });

  test("SONGBOOK_BASE_URL must be the root of a host", () => {
    expect(() => loadEnv({ ...base, SONGBOOK_BASE_URL: "https://example.com/songs" })).toThrow(
      "SONGBOOK_BASE_URL must not contain a path",
    );
    expect(loadEnv({ ...base, SONGBOOK_BASE_URL: "https://songs.example.com/" }).baseUrl).toBe("https://songs.example.com/");
  });

  test("names every missing required variable", () => {
    expect(() => loadEnv({ ...base, SONGBOOK_BASE_URL: "" })).toThrow(
      "missing required environment variables: SONGBOOK_BASE_URL",
    );
  });

  test("at least one sign-in provider must be configured", () => {
    expect(() => loadEnv({ SONGBOOK_BASE_URL: "https://x" })).toThrow(/no sign-in provider configured/);
  });

  test("each provider is optional and any one is enough", () => {
    const only = (env: Record<string, string>) => loadEnv({ SONGBOOK_BASE_URL: "https://x", ...env }).providers;
    expect(only({ SONGBOOK_GITHUB_CLIENT_ID: "a", SONGBOOK_GITHUB_CLIENT_SECRET: "b" })).toEqual({
      github: { clientId: "a", clientSecret: "b" },
    });
    expect(
      only({
        SONGBOOK_DISCORD_CLIENT_ID: "a",
        SONGBOOK_DISCORD_CLIENT_SECRET: "b",
        SONGBOOK_GOOGLE_CLIENT_ID: "c",
        SONGBOOK_GOOGLE_CLIENT_SECRET: "d",
      }),
    ).toEqual({ discord: { clientId: "a", clientSecret: "b" }, google: { clientId: "c", clientSecret: "d" } });
  });

  test("a provider with only some of its settings is a startup error", () => {
    const bad = (env: Record<string, string>) => () => loadEnv({ ...base, ...env });
    expect(bad({ SONGBOOK_GITHUB_CLIENT_ID: "a" })).toThrow("also set SONGBOOK_GITHUB_CLIENT_SECRET");
    expect(bad({ SONGBOOK_GOOGLE_CLIENT_SECRET: "a" })).toThrow("also set SONGBOOK_GOOGLE_CLIENT_ID");
    expect(bad({ SONGBOOK_DISCORD_CLIENT_ID: "a", SONGBOOK_DISCORD_CLIENT_SECRET: "  " })).toThrow(
      "also set SONGBOOK_DISCORD_CLIENT_SECRET",
    );
    expect(() => loadEnv({ SONGBOOK_BASE_URL: "https://x", SONGBOOK_OIDC_ISSUER: "https://i" })).toThrow(
      "also set SONGBOOK_OIDC_CLIENT_ID, SONGBOOK_OIDC_CLIENT_SECRET",
    );
  });
});
