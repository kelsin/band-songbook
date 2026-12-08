import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildApp, type AppDeps, createDeps } from "../src/app";
import { type AuthProvider, SESSION_COOKIE } from "../src/auth";
import type { SongRenders } from "../src/renderPipeline";
import type { OidcIdentity } from "../src/users";

const SETUP = "correct-horse-battery-staple-0123456789";
const alice: OidcIdentity = { issuer: "https://idp.test", subject: "alice", name: "Alice" };
const provider: AuthProvider = {
  id: "oidc",
  name: "OIDC",
  async authorizationUrl(p) {
    const u = new URL("https://idp.test/authorize");
    u.searchParams.set("state", p.state);
    return u.toString();
  },
  async exchange() {
    return alice;
  },
};
const auth = { baseUrl: "http://localhost:3000", sessionSecret: "test-session-secret-0123456789abcdef", setupToken: SETUP, providers: [provider] };
const src = (title = "T") => `---\ntitle: ${title}\ntuning: Standard\n---\n\n## Verse\n[Am]Hello\n`;
const fakeRenders: SongRenders = { blocks: {}, chords: { Am: "<svg/>" }, chordErrors: {} };

let tmp: string;
let app: FastifyInstance;
let deps: AppDeps & { backfilled: Promise<void> };
let as: { cookies: Record<string, string> };

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sync-"));
  deps = createDeps({ dataDir: tmp, auth, renderSong: async () => fakeRenders });
  app = buildApp(deps);
  const start = await app.inject({ method: "GET", url: "/auth/login" });
  const flow = start.cookies.find((c) => c.name === "songbook_oidc")!;
  const state = new URL(start.headers.location as string).searchParams.get("state");
  const cb = await app.inject({ method: "GET", url: `/auth/callback?code=x&state=${state}`, cookies: { songbook_oidc: flow.value } });
  const pending = cb.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  const res = await app.inject({ method: "POST", url: "/api/setup", payload: { token: SETUP }, cookies: { [SESSION_COOKIE]: pending } });
  as = { cookies: { [SESSION_COOKIE]: res.cookies.find((c) => c.name === SESSION_COOKIE)!.value } };
});
afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
  app.inject({ method, url, ...(payload && { payload }), ...as });
const sync = async () => (await call("GET", "/api/sync")).json();
const revision = async () => (await call("GET", "/api/sync/revision")).json().revision as number;
const createSong = async (title = "T") => (await call("POST", "/api/songs", { source: src(title) })).json() as { id: string };

describe("sync", () => {
  test("requires a session", async () => {
    expect((await app.inject({ method: "GET", url: "/api/sync" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/sync/revision" })).statusCode).toBe(401);
  });

  test("includes renders, me, roles, lists and archived songs", async () => {
    const { id } = await createSong();
    await deps.pipeline.idle();
    await call("PUT", `/api/songs/${id}/archived`, { archived: true });
    await call("POST", "/api/roles", { name: "Guitar" });
    await call("POST", "/api/playlists", { name: "P", songIds: [id] });
    const body = await sync();
    expect(body.songs).toHaveLength(1);
    expect(body.songs[0]).toMatchObject({ id, version: 2, renders: fakeRenders });
    expect(body.songs[0].source).toMatch(/archived: true/);
    expect(body.me).toMatchObject({ name: "Alice", isAdmin: true });
    expect(body.roles).toEqual(["Guitar"]);
    expect(body.playlists).toHaveLength(1);
    expect(body.setlists).toEqual([]);
    expect(body.errors).toEqual([]);
    expect(body.revision).toBe(await revision());
  });

  test("renders is null when none is stored; songs sorted by id", async () => {
    const ids = [(await createSong("A")).id, (await createSong("B")).id, (await createSong("C")).id];
    await deps.pipeline.idle();
    fs.rmSync(path.join(tmp, "renders", `${ids[0]}.json`));
    const body = await sync();
    expect(body.songs.map((s: { id: string }) => s.id)).toEqual([...ids].sort());
    expect(body.songs.find((s: { id: string }) => s.id === ids[0]).renders).toBeNull();
    expect(body.songs.filter((s: { renders: unknown }) => s.renders !== null)).toHaveLength(2);
  });

  test("a malformed render file is sent as null renders, not passed through", async () => {
    const { id } = await createSong();
    await deps.pipeline.idle();
    expect((await sync()).songs[0].renders).toEqual({ ...fakeRenders, forVersion: 1 });
    fs.writeFileSync(path.join(tmp, "renders", `${id}.json`), "[]");
    expect((await sync()).songs[0].renders).toBeNull();
  });

  test("revision rises after save, playlist, setlist, role, role assignment and render write", async () => {
    let last = await revision();
    const rose = async () => {
      const r = await revision();
      expect(r).toBeGreaterThan(last);
      last = r;
    };
    const { id } = await createSong();
    await deps.pipeline.idle();
    await rose(); // create + render write
    await call("PUT", `/api/songs/${id}`, { source: src("T2"), baseVersion: 1 });
    await rose();
    deps.renders.write(id, fakeRenders);
    await rose(); // a render write alone
    const pl = (await call("POST", "/api/playlists", { name: "P", songIds: [id] })).json();
    await rose();
    await call("PUT", `/api/playlists/${pl.id}`, { name: "P2", songIds: [] });
    await rose();
    const sl = (await call("POST", "/api/setlists", { name: "S", entries: [{ songId: id }] })).json();
    await rose();
    await call("PUT", `/api/setlists/${sl.id}`, { name: "S2", entries: [] });
    await rose();
    await call("POST", "/api/roles", { name: "Guitar" });
    await rose();
    const me = (await call("GET", "/api/me")).json().user;
    await call("PUT", `/api/users/${me.id}/roles`, { roles: ["Guitar"] });
    await rose();
    await call("PUT", `/api/songs/${id}/archived`, { archived: true });
    await rose();
  });

  test("a failing request does not bump the revision", async () => {
    const before = await revision();
    await call("PUT", "/api/playlists/nope", { name: "x", songIds: [] });
    expect(await revision()).toBe(before);
  });

  test("a corrupt song file is listed under errors while other songs still return", async () => {
    const good = await createSong("Good");
    const bad = await createSong("Bad");
    await deps.pipeline.idle();
    fs.writeFileSync(path.join(tmp, "songs", `${bad.id}.song`), "not a song at all");
    const body = await sync();
    expect(body.songs.map((s: { id: string }) => s.id)).toEqual([good.id]);
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0].id).toBe(bad.id);
    expect(body.errors[0].errors.length).toBeGreaterThan(0);
  });
});
