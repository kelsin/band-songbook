import http from "node:http";
import type { AddressInfo } from "node:net";
import { parseTuning } from "@songbook/format";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { loadEnv, rendererFromEnv } from "../src/config";
import * as lily from "../src/lilypond";
import { httpRenderer, MAX_RESPONSE_BYTES } from "../src/rendererClient";
import { buildRendererApp, MAX_BODY_BYTES } from "../src/rendererServer";

const tuning = parseTuning("standard");

describe("renderer mode selection", () => {
  test("unset means in-process", () => {
    expect(rendererFromEnv({})).toBeNull();
    expect(rendererFromEnv({ SONGBOOK_RENDERER_URL: "  " })).toBeNull();
  });
  test("url and optional token", () => {
    expect(rendererFromEnv({ SONGBOOK_RENDERER_URL: "http://renderer:8081/" })).toEqual({
      url: "http://renderer:8081",
      token: null,
    });
    expect(
      rendererFromEnv({ SONGBOOK_RENDERER_URL: "http://r:1", SONGBOOK_RENDERER_TOKEN: " t " }),
    ).toEqual({ url: "http://r:1", token: "t" });
  });
  test("non-http urls are rejected", () => {
    expect(() => rendererFromEnv({ SONGBOOK_RENDERER_URL: "ftp://x" })).toThrow(/SONGBOOK_RENDERER_URL/);
    expect(() => rendererFromEnv({ SONGBOOK_RENDERER_URL: "nope" })).toThrow(/SONGBOOK_RENDERER_URL/);
  });
  test("loadEnv carries it", () => {
    const base = {
      SONGBOOK_BASE_URL: "http://localhost:3000",
      SONGBOOK_OIDC_ISSUER: "https://i",
      SONGBOOK_OIDC_CLIENT_ID: "c",
      SONGBOOK_OIDC_CLIENT_SECRET: "s",
    };
    expect(loadEnv(base).renderer).toBeNull();
    expect(loadEnv({ ...base, SONGBOOK_RENDERER_URL: "http://r:8081" }).renderer?.url).toBe("http://r:8081");
  });
});

describe("http renderer client", () => {
  let server: http.Server;
  let seen: { url?: string; auth?: string; body?: unknown };
  let reply: (res: http.ServerResponse) => void;
  let url: string;

  beforeEach(async () => {
    seen = {};
    reply = (res) => res.end(JSON.stringify({ ok: true, staff: "<svg/>" }));
    server = http.createServer((req, res) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => {
        seen = { url: req.url, auth: req.headers.authorization, body: JSON.parse(data) };
        res.setHeader("content-type", "application/json");
        reply(res);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => void server.close());

  test("posts the block and returns the result, with the bearer token", async () => {
    const r = await httpRenderer({ url, token: "tok" }).block("piano", "c'4", tuning);
    expect(r).toEqual({ ok: true, staff: "<svg/>" });
    expect(seen).toMatchObject({ url: "/render", auth: "Bearer tok", body: { instrument: "piano", source: "c'4", tuning } });
  });

  test("no token, no authorization header; chord route", async () => {
    reply = (res) => res.end(JSON.stringify({ ok: true, svg: "<svg/>" }));
    expect(await httpRenderer({ url, token: null }).chord("Am", tuning)).toEqual({ ok: true, svg: "<svg/>" });
    expect(seen.url).toBe("/chord");
    expect(seen.auth).toBeUndefined();
  });

  test("renderer error JSON is passed through, also on 4xx", async () => {
    reply = (res) => {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: "bad source" }));
    };
    expect(await httpRenderer({ url, token: null }).block("generic", "x", tuning)).toEqual({ ok: false, error: "bad source" });
  });

  test("garbage response, timeout and refused connection are Renderer unavailable", async () => {
    const unavailable = { ok: false, error: "Renderer unavailable" };
    reply = (res) => res.end("<html>");
    expect(await httpRenderer({ url, token: null }).block("generic", "x", tuning)).toEqual(unavailable);
    reply = () => {}; // never answers
    expect(await httpRenderer({ url, token: null }, 100).block("generic", "x", tuning)).toEqual(unavailable);
    server.close();
    expect(await httpRenderer({ url, token: null }).block("generic", "x", tuning)).toEqual(unavailable);
  });

  test("malformed or oversized responses are Renderer unavailable", async () => {
    const unavailable = { ok: false, error: "Renderer unavailable" };
    for (const body of [{ ok: true }, { ok: true, staff: 1 }, { ok: true, staff: "s", tab: 2 }, { ok: "yes" }, { ok: false }, null, [1]]) {
      reply = (res) => res.end(JSON.stringify(body));
      expect(await httpRenderer({ url, token: null }).block("generic", "x", tuning), JSON.stringify(body)).toEqual(unavailable);
    }
    reply = (res) => res.end(JSON.stringify({ ok: true, svg: 1 }));
    expect(await httpRenderer({ url, token: null }).chord("Am", tuning)).toEqual(unavailable);
    reply = (res) => res.end(JSON.stringify({ ok: true, staff: "x".repeat(MAX_RESPONSE_BYTES) }));
    expect(await httpRenderer({ url, token: null }).block("generic", "x", tuning)).toEqual(unavailable);
  });

  test("keeps at most one request in flight, however many are started", async () => {
    let now = 0;
    let max = 0;
    reply = (res) => {
      max = Math.max(max, ++now);
      setTimeout(() => {
        now--;
        res.end(JSON.stringify({ ok: true, staff: "<svg/>" }));
      }, 20);
    };
    const r = httpRenderer({ url, token: null });
    const all = await Promise.all(Array.from({ length: 6 }, () => r.block("generic", "x", tuning)));
    expect(all.every((x) => x.ok)).toBe(true);
    expect(max).toBe(1);
  });

  test("renderBlock uses the renderer when SONGBOOK_RENDERER_URL is set", async () => {
    vi.stubEnv("SONGBOOK_RENDERER_URL", url);
    try {
      expect(await lily.renderBlock("piano", "\\new PianoStaff <<>>", tuning)).toEqual({ ok: true, staff: "<svg/>" });
      expect(seen.url).toBe("/render"); // and checkSource did not reject \new
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("renderer handler", () => {
  const post = (app: ReturnType<typeof buildRendererApp>, url: string, payload: unknown, headers = {}) =>
    app.inject({ method: "POST", url, payload: payload as object, headers });

  test("rejects malformed requests", async () => {
    const app = buildRendererApp({ logLevel: "silent" });
    for (const body of [{}, { instrument: "kazoo", source: "c", tuning }, { instrument: "piano", source: 1, tuning }, { instrument: "piano", source: "c", tuning: { name: "x", strings: [1] } }]) {
      const res = await post(app, "/render", body);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ ok: false, error: "Invalid request" });
    }
    expect((await post(app, "/chord", { chord: 1, tuning })).statusCode).toBe(400);
  });

  test("rejects non-JSON and oversized bodies", async () => {
    const app = buildRendererApp({ logLevel: "silent" });
    const text = await app.inject({ method: "POST", url: "/render", payload: "x", headers: { "content-type": "text/plain" } });
    expect(text.statusCode).toBe(400); // never parsed as a request
    const big = await post(app, "/render", { instrument: "piano", source: "x".repeat(MAX_BODY_BYTES), tuning });
    expect(big.statusCode).toBe(413);
    expect(big.json()).toEqual({ ok: false, error: "Request too large" });
  });

  test("requires the bearer token when configured", async () => {
    const app = buildRendererApp({ token: "secret", logLevel: "silent" });
    const body = { chord: "H", tuning }; // "H" is not a chord: cheap, never spawns LilyPond
    expect((await post(app, "/chord", body)).statusCode).toBe(401);
    expect((await post(app, "/chord", body, { authorization: "Bearer nope" })).statusCode).toBe(401);
    const ok = await post(app, "/chord", body, { authorization: "Bearer secret" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ ok: false, error: "Unsupported chord name" });
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
  });

  test("renders without the source allowlist", async () => {
    const spy = vi.spyOn(lily, "renderBlockLocal").mockResolvedValue({ ok: true, staff: "<svg/>" });
    const app = buildRendererApp({ logLevel: "silent" });
    const res = await post(app, "/render", { instrument: "piano", source: "#(display 1)", tuning });
    expect(res.json()).toEqual({ ok: true, staff: "<svg/>" });
    expect(spy).toHaveBeenCalledWith("piano", "#(display 1)", tuning, false);
    spy.mockRestore();
  });
});
