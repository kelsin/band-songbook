import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildApp, createDeps, type AppDeps } from "../src/app";
import { type AuthProvider, SESSION_COOKIE } from "../src/auth";
import { assertSafeId, UnsafeIdError } from "../src/ids";
import { RenderStore, type SongRenders } from "../src/renderPipeline";
import { SongStore } from "../src/songStore";
import { openDb } from "../src/db";
import type { OidcIdentity } from "../src/users";

const SETUP = "correct-horse-battery-staple-0123456789";
const SECRET = "test-session-secret-0123456789abcdef";
const alice: OidcIdentity = { issuer: "https://idp.test", subject: "alice", name: "Alice" };

const provider: AuthProvider = {
  id: "oidc",
  name: "OIDC",
  async authorizationUrl(p) {
    const u = new URL("https://idp.test/authorize");
    u.searchParams.set("state", p.state);
    return u.toString();
  },
  async exchange(p) {
    if (p.callbackUrl.searchParams.get("code") !== "alice") throw new Error("bad code");
    return alice;
  },
};
const auth = { baseUrl: "http://localhost:3000", sessionSecret: SECRET, setupToken: SETUP, providers: [provider] };

const src = (title = "T", extra = "") => `---\ntitle: ${title}\ntuning: Standard\n${extra}---\n\n## Verse\n[Am]Hello\n`;
const fakeRenders: SongRenders = { blocks: {}, chords: { Am: "<svg/>" }, chordErrors: {} };

let tmp: string;
beforeEach(() => void (tmp = fs.mkdtempSync(path.join(os.tmpdir(), "api-"))));
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function setup() {
  const deps = createDeps({ dataDir: tmp, auth, renderSong: async () => fakeRenders });
  return { deps, app: buildApp(deps) };
}

async function sessionFor(app: FastifyInstance): Promise<{ cookies: Record<string, string> }> {
  const start = await app.inject({ method: "GET", url: "/auth/login" });
  const flow = start.cookies.find((c) => c.name === "songbook_oidc")!;
  const state = new URL(start.headers.location as string).searchParams.get("state");
  const cb = await app.inject({
    method: "GET",
    url: `/auth/callback?code=alice&state=${state}`,
    cookies: { songbook_oidc: flow.value },
  });
  const pending = cb.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  const res = await app.inject({
    method: "POST",
    url: "/api/setup",
    payload: { token: SETUP },
    cookies: { [SESSION_COOKIE]: pending },
  });
  expect(res.statusCode).toBe(200);
  return { cookies: { [SESSION_COOKIE]: res.cookies.find((c) => c.name === SESSION_COOKIE)!.value } };
}

describe("library api", () => {
  let app: FastifyInstance;
  let deps: AppDeps & { backfilled: Promise<void> };
  let as: { cookies: Record<string, string> };
  beforeEach(async () => {
    ({ app, deps } = setup());
    as = await sessionFor(app);
  });
  afterEach(() => app.close());

  const post = async (url: string, payload: unknown) => app.inject({ method: "POST", url, payload: payload as object, ...as });
  const put = async (url: string, payload: unknown) => app.inject({ method: "PUT", url, payload: payload as object, ...as });
  const get = async (url: string) => app.inject({ method: "GET", url, ...as });
  const createSong = async (title = "T") => (await post("/api/songs", { source: src(title) })).json() as { id: string; version: number };

  test("create, get with renders, update, conflict", async () => {
    const created = await post("/api/songs", { source: src() });
    expect(created.statusCode).toBe(201);
    const { id, version } = created.json();
    expect(version).toBe(1);
    await deps.pipeline.idle();
    const got = (await get(`/api/songs/${id}`)).json();
    expect(got).toMatchObject({ id, version: 1, source: src(), renders: fakeRenders });

    const upd = await put(`/api/songs/${id}`, { source: src("T2"), baseVersion: 1 });
    expect(upd.json()).toEqual({ version: 2 });
    const conflict = await put(`/api/songs/${id}`, { source: src("T3"), baseVersion: 1 });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({ error: "conflict", currentVersion: 2 });

    const list = (await get("/api/songs")).json().songs;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id, title: "T2", version: 2 });
    const revs = (await get(`/api/songs/${id}/revisions`)).json().revisions;
    expect(revs.map((r: { version: number }) => r.version)).toEqual([1, 2]);
    const me = (await get("/api/me")).json().user;
    expect(revs[0].author).toBe(me.id);
  });

  test("invalid source is 422; unknown song 404; bad body 400", async () => {
    const bad = await post("/api/songs", { source: "no header here" });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().errors.length).toBeGreaterThan(0);
    const { id } = await createSong();
    expect((await put(`/api/songs/${id}`, { source: "nope", baseVersion: 1 })).statusCode).toBe(422);
    expect((await get("/api/songs/does-not-exist")).statusCode).toBe(404);
    expect((await post("/api/songs", { source: 5 })).statusCode).toBe(400);
    expect((await post("/api/songs", {})).statusCode).toBe(400);
    expect((await post("/api/songs", { source: "x".repeat(200_001) })).statusCode).toBe(400);
    expect((await put(`/api/songs/${id}`, { source: src() })).statusCode).toBe(400);
  });

  test("archive then restore flips the header flag and bumps the version", async () => {
    const { id } = await createSong();
    const a = await put(`/api/songs/${id}/archived`, { archived: true });
    expect(a.json()).toEqual({ version: 2 });
    let song = (await get(`/api/songs/${id}`)).json();
    expect(song.source).toMatch(/archived: true/);
    expect((await get("/api/songs")).json().songs[0].archived).toBe(true);
    const r = await put(`/api/songs/${id}/archived`, { archived: false });
    expect(r.json()).toEqual({ version: 3 });
    song = (await get(`/api/songs/${id}`)).json();
    expect(song.source).toMatch(/archived: false/);
    expect((await get("/api/songs")).json().songs[0].archived).toBe(false);
    expect((await put(`/api/songs/${id}/archived`, { archived: "yes" })).statusCode).toBe(400);
    expect((await put("/api/songs/nope/archived", { archived: true })).statusCode).toBe(404);
  });

  test("archive keeps unmodelled header fields and comments", async () => {
    const source = "---\ntitle: T\n# note\ncapo: 2\nkey: Em\ntuning: Standard\n---\n\n## Verse\n[Am]Hello\n";
    const { id } = (await post("/api/songs", { source })).json();
    await put(`/api/songs/${id}/archived`, { archived: true });
    const got = (await get(`/api/songs/${id}`)).json().source as string;
    expect(got).toContain("capo: 2");
    expect(got).toContain("key: Em");
    expect(got).toContain("# note");
    await put(`/api/songs/${id}/archived`, { archived: false });
    expect((await get(`/api/songs/${id}`)).json().source).toContain("capo: 2");
  });

  test("playlist order round-trips; unknown songs 422; delete", async () => {
    const a = await createSong("A");
    const b = await createSong("B");
    const created = await post("/api/playlists", { name: "Night", songIds: [b.id, a.id] });
    expect(created.statusCode).toBe(201);
    const { id } = created.json();
    expect((await get("/api/playlists")).json().playlists).toEqual([{ id, name: "Night", songIds: [b.id, a.id] }]);
    const upd = await put(`/api/playlists/${id}`, { name: "Night 2", songIds: [a.id, b.id] });
    expect(upd.json()).toEqual({ id, name: "Night 2", songIds: [a.id, b.id] });
    expect((await get("/api/playlists")).json().playlists[0].songIds).toEqual([a.id, b.id]);
    expect((await post("/api/playlists", { name: "x", songIds: ["ghost"] })).statusCode).toBe(422);
    expect((await put(`/api/playlists/${id}`, { name: "x", songIds: ["ghost"] })).statusCode).toBe(422);
    expect((await post("/api/playlists", { name: "", songIds: [] })).statusCode).toBe(400);
    expect((await post("/api/playlists", { name: "x".repeat(201), songIds: [] })).statusCode).toBe(400);
    expect((await put("/api/playlists/missing", { name: "x", songIds: [] })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `/api/playlists/${id}`, ...as })).statusCode).toBe(204);
    expect((await get("/api/playlists")).json().playlists).toEqual([]);
    expect((await app.inject({ method: "DELETE", url: `/api/playlists/${id}`, ...as })).statusCode).toBe(404);
  });

  test("playlists are limited to 500 songs", async () => {
    const { id } = await createSong();
    const res = await post("/api/playlists", { name: "big", songIds: Array(501).fill(id) });
    expect(res.statusCode).toBe(400);
    expect((await post("/api/playlists", { name: "ok", songIds: Array(500).fill(id) })).statusCode).toBe(201);
  });

  test("a set list may contain the same song twice", async () => {
    const a = await createSong("A");
    const b = await createSong("B");
    const entries = [{ songId: a.id }, { songId: b.id, note: "slow" }, { songId: a.id, note: "encore" }];
    const created = await post("/api/setlists", { name: "Gig", date: "2026-12-24", venue: "Pub", entries });
    expect(created.statusCode).toBe(201);
    const { id } = created.json();
    expect((await get("/api/setlists")).json().setlists).toEqual([
      { id, name: "Gig", date: "2026-12-24", venue: "Pub", entries },
    ]);
    const upd = await put(`/api/setlists/${id}`, { name: "Gig2", entries: entries.slice(0, 1) });
    expect(upd.json()).toEqual({ id, name: "Gig2", entries: [{ songId: a.id }] });
    expect((await post("/api/setlists", { name: "x", entries: [{ songId: "ghost" }] })).statusCode).toBe(422);
    expect((await post("/api/setlists", { name: "x", entries: [{ note: "n" }] })).statusCode).toBe(400);
    expect((await put("/api/setlists/missing", { name: "x", entries: [] })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `/api/setlists/${id}`, ...as })).statusCode).toBe(204);
    expect((await get("/api/setlists")).json().setlists).toEqual([]);
  });

  test("unsafe ids never reach the filesystem via routes", async () => {
    for (const bad of ["..%2F..%2Fx", "a%2Fb", "a.b", "%2e%2e"]) {
      for (const [method, url] of [
        ["GET", `/api/songs/${bad}`],
        ["GET", `/api/songs/${bad}/revisions`],
        ["PUT", `/api/songs/${bad}/archived`],
        ["PUT", `/api/songs/${bad}`],
        ["PUT", `/api/playlists/${bad}`],
        ["DELETE", `/api/setlists/${bad}`],
      ] as const) {
        const res = await app.inject({
          method,
          url,
          ...(method === "PUT" ? { payload: { source: src(), baseVersion: 1, archived: true, name: "x", songIds: [] } } : {}),
          ...as,
        });
        expect([400, 404]).toContain(res.statusCode);
      }
    }
    expect([400, 404]).toContain((await get("/api/songs/")).statusCode);
  });

  test("errors never echo internals", async () => {
    vi.spyOn(deps.store, "list").mockImplementation(() => {
      throw new Error("secret /var/db path");
    });
    const res = await get("/api/songs");
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toMatch(/secret|\/var/);
  });

  test("every route group requires a user", async () => {
    for (const [method, url] of [
      ["GET", "/api/songs"],
      ["POST", "/api/songs"],
      ["GET", "/api/songs/x"],
      ["PUT", "/api/songs/x"],
      ["GET", "/api/songs/x/revisions"],
      ["PUT", "/api/songs/x/archived"],
      ["GET", "/api/playlists"],
      ["POST", "/api/playlists"],
      ["PUT", "/api/playlists/x"],
      ["DELETE", "/api/playlists/x"],
      ["GET", "/api/setlists"],
      ["POST", "/api/setlists"],
      ["PUT", "/api/setlists/x"],
      ["DELETE", "/api/setlists/x"],
    ] as const) {
      const res = await app.inject({ method, url, payload: method === "GET" || method === "DELETE" ? undefined : {} });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });
});

describe("safe ids", () => {
  test("assertSafeId", () => {
    expect(assertSafeId("a1-B_2")).toBe("a1-B_2");
    for (const bad of ["", "../../x", "a/b", "a.b", "a b", "a\\b"]) expect(() => assertSafeId(bad)).toThrow(UnsafeIdError);
  });

  test("both stores reject unsafe ids before touching the filesystem", () => {
    const store = new SongStore(path.join(tmp, "songs"), openDb(":memory:"));
    const renders = new RenderStore(tmp);
    for (const bad of ["../../x", "a/b", ""]) {
      expect(() => store.get(bad)).toThrow(UnsafeIdError);
      expect(() => renders.get(bad)).toThrow(UnsafeIdError);
      expect(() => renders.write(bad, fakeRenders)).toThrow(UnsafeIdError);
    }
  });
});

describe("startup", () => {
  test("reindexes and renders songs whose stored render is missing, unreadable, or for another version", async () => {
    const songs = path.join(tmp, "songs");
    fs.mkdirSync(songs, { recursive: true });
    for (const id of ["current", "needs-render", "legacy", "stale", "corrupt"]) fs.writeFileSync(path.join(songs, `${id}.song`), src(id));
    fs.writeFileSync(path.join(songs, "broken.song"), "not a song");
    fs.writeFileSync(path.join(songs, "my song.song"), src("Space"));
    fs.writeFileSync(path.join(songs, "a.b.song"), src("Dot"));
    const rs = new RenderStore(tmp);
    rs.write("current", { ...fakeRenders, forVersion: 1 });
    rs.write("legacy", fakeRenders); // stored before versions were recorded
    rs.write("stale", { ...fakeRenders, forVersion: 5 }); // e.g. the file was edited on disk since
    fs.writeFileSync(path.join(tmp, "renders", "corrupt.json"), "{nope");

    const rendered: string[] = [];
    const deps = createDeps({
      dataDir: tmp,
      auth,
      renderSong: async (song) => {
        rendered.push(song.meta.title);
        return fakeRenders;
      },
    });
    await deps.backfilled;
    expect(deps.store.list().map((s) => s.id).sort()).toEqual(["corrupt", "current", "legacy", "needs-render", "stale"]);
    expect(rendered.sort()).toEqual(["corrupt", "legacy", "needs-render", "stale"]);
    expect(deps.renders.get("needs-render")).toEqual({ ...fakeRenders, forVersion: 1 });
    expect(deps.renders.get("stale")!.forVersion).toBe(1);
    deps.db.close();
  });
});
