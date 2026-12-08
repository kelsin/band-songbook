import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  type AuthConfig,
  type AuthProvider,
  registerAuthRoutes,
  requireAdmin,
  requireUser,
  SESSION_COOKIE,
} from "../src/auth";
import { openDb } from "../src/db";
import { type OidcIdentity, UserStore, UserStoreError } from "../src/users";

const SETUP = "correct-horse-battery-staple-0123456789";
const SECRET = "test-session-secret-0123456789abcdef";
const DAY = 24 * 60 * 60 * 1000;
const ORIGIN = "http://localhost:3000";

const alice: OidcIdentity = { issuer: "https://idp.test", subject: "alice", name: "Alice" };
const bob: OidcIdentity = { issuer: "https://idp.test", subject: "bob", name: "Bob" };
const carol: OidcIdentity = { issuer: "https://idp.test", subject: "carol", name: "Carol" };

let now: number;
const clock = () => now;

describe("UserStore", () => {
  let users: UserStore;
  beforeEach(() => {
    now = Date.UTC(2026, 0, 1);
    users = new UserStore(openDb(":memory:"), clock);
  });

  test("claimAdmin with a wrong token throws", () => {
    expect(() => users.claimAdmin("wrong", SETUP, alice)).toThrow(UserStoreError);
    expect(users.byIdentity(alice.issuer, alice.subject)).toBeUndefined();
  });

  test("claimAdmin is disabled when no setup token is configured", () => {
    expect(() => users.claimAdmin("", "", alice)).toThrow(UserStoreError);
  });

  test("claimAdmin with the right token makes an admin; a second claim throws", () => {
    const admin = users.claimAdmin(SETUP, SETUP, alice);
    expect(admin).toMatchObject({ name: "Alice", isAdmin: true, roles: [] });
    expect(users.byIdentity(alice.issuer, alice.subject)).toEqual(admin);
    expect(() => users.claimAdmin(SETUP, SETUP, bob)).toThrow(/already/);
    expect(() => users.claimAdmin(SETUP, SETUP, alice)).toThrow(/already/);
    expect(users.list()).toHaveLength(1);
  });

  test("identity key is (issuer, subject)", () => {
    users.claimAdmin(SETUP, SETUP, alice);
    expect(users.byIdentity("https://other.test", "alice")).toBeUndefined();
  });

  test("an invite code works once", () => {
    const admin = users.claimAdmin(SETUP, SETUP, alice);
    const code = users.createInvite(admin);
    const member = users.acceptInvite(code, bob);
    expect(member).toMatchObject({ name: "Bob", isAdmin: false, roles: [] });
    expect(() => users.acceptInvite(code, carol)).toThrow(UserStoreError);
    expect(users.byIdentity(carol.issuer, carol.subject)).toBeUndefined();
  });

  test("an invite code does not work after 7 days", () => {
    const admin = users.claimAdmin(SETUP, SETUP, alice);
    const code = users.createInvite(admin);
    now += 7 * DAY + 1;
    expect(() => users.acceptInvite(code, bob)).toThrow(UserStoreError);
  });

  test("an existing user cannot burn an invite", () => {
    const admin = users.claimAdmin(SETUP, SETUP, alice);
    const code = users.createInvite(admin);
    expect(() => users.acceptInvite(code, alice)).toThrow(/already/);
    expect(users.acceptInvite(code, bob).name).toBe("Bob");
  });

  test("invite codes are 128-bit random and stored hashed", () => {
    const db = openDb(":memory:");
    const store = new UserStore(db, clock);
    const admin = store.claimAdmin(SETUP, SETUP, alice);
    const code = store.createInvite(admin);
    expect(Buffer.from(code, "base64url")).toHaveLength(16);
    const dump = JSON.stringify(db.prepare("SELECT * FROM invites").all());
    expect(dump).not.toContain(code);
  });

  test("only the admin can create invites, define roles and set roles", () => {
    const admin = users.claimAdmin(SETUP, SETUP, alice);
    const member = users.acceptInvite(users.createInvite(admin), bob);
    expect(() => users.createInvite(member)).toThrow(/admin/);
    expect(() => users.defineRole(member, "Guitar")).toThrow(/admin/);
    users.defineRole(admin, "Guitar");
    expect(() => users.setRoles(member, member.id, ["Guitar"])).toThrow(/admin/);
    // A forged User object claiming admin is not trusted.
    expect(() => users.setRoles({ ...member, isAdmin: true }, member.id, ["Guitar"])).toThrow(/admin/);
    expect(users.get(member.id)?.roles).toEqual([]);
  });

  test("admin defines roles and assigns them", () => {
    const admin = users.claimAdmin(SETUP, SETUP, alice);
    const member = users.acceptInvite(users.createInvite(admin), bob);
    users.defineRole(admin, "Guitar");
    users.defineRole(admin, "Vocals");
    users.defineRole(admin, "Guitar");
    expect(users.listRoles()).toEqual(["Guitar", "Vocals"]);
    users.setRoles(admin, member.id, ["Vocals", "Guitar", "Vocals"]);
    expect(users.get(member.id)?.roles).toEqual(["Guitar", "Vocals"]);
    users.setRoles(admin, member.id, ["Vocals"]);
    expect(users.get(member.id)?.roles).toEqual(["Vocals"]);
    expect(() => users.setRoles(admin, member.id, ["Drums"])).toThrow(/role/);
    expect(() => users.setRoles(admin, "nope", ["Vocals"])).toThrow(UserStoreError);
    expect(() => users.defineRole(admin, "   ")).toThrow(UserStoreError);
  });
});

// ---- routes -----------------------------------------------------------------

/** Stub IdP: the authorization "code" is the subject of a known identity. */
function stubProvider(identities: OidcIdentity[]) {
  const calls: { authorize: Parameters<AuthProvider["authorizationUrl"]>[0][] } = { authorize: [] };
  const provider: AuthProvider = {
    id: "oidc",
    name: "OIDC",
    async authorizationUrl(p) {
      calls.authorize.push(p);
      const u = new URL("https://idp.test/authorize");
      u.searchParams.set("state", p.state);
      u.searchParams.set("nonce", p.nonce);
      u.searchParams.set("code_challenge", p.codeChallenge);
      u.searchParams.set("redirect_uri", p.redirectUri);
      return u.toString();
    },
    async exchange(p) {
      const code = p.callbackUrl.searchParams.get("code");
      const found = identities.find((i) => i.subject === code);
      if (!found) throw new Error("bad code");
      return found;
    },
  };
  return { provider, calls };
}

describe("auth routes", () => {
  let app: FastifyInstance;
  let users: UserStore;
  let calls: ReturnType<typeof stubProvider>["calls"];

  function build(overrides: Partial<AuthConfig> = {}) {
    now = Date.UTC(2026, 0, 1);
    users = new UserStore(openDb(":memory:"), clock);
    const stub = stubProvider([alice, bob, carol]);
    calls = stub.calls;
    app = Fastify();
    registerAuthRoutes(app, users, {
      baseUrl: "http://localhost:3000",
      sessionSecret: SECRET,
      setupToken: SETUP,
      providers: [stub.provider],
      now: clock,
      ...overrides,
    });
    app.get("/api/songs", { preHandler: requireUser }, async (req) => ({ songs: [], by: req.user?.name }));
    app.get("/api/admin-only", { preHandler: requireAdmin }, async () => ({ ok: true }));
    return app;
  }

  beforeEach(() => build());
  afterEach(() => app.close());

  /** Runs the login + callback round trip and returns the session cookie value. */
  async function login(who: OidcIdentity): Promise<string> {
    const start = await app.inject({ method: "GET", url: "/auth/login" });
    expect(start.statusCode).toBe(302);
    expect(start.headers.location).toMatch(/^https:\/\/idp\.test\/authorize\?/);
    const flow = start.cookies.find((c) => c.name === "songbook_oidc");
    expect(flow?.httpOnly).toBe(true);
    const { state } = calls.authorize.at(-1)!;
    const cb = await app.inject({
      method: "GET",
      url: `/auth/callback?code=${who.subject}&state=${state}`,
      cookies: { songbook_oidc: flow!.value },
    });
    expect(cb.statusCode).toBe(302);
    const session = cb.cookies.find((c) => c.name === SESSION_COOKIE);
    expect(session).toBeDefined();
    expect(session!.httpOnly).toBe(true);
    expect(session!.sameSite).toBe("Lax");
    return session!.value;
  }

  const as = (cookie: string) => ({ cookies: { [SESSION_COOKIE]: cookie } });

  async function setupAdmin(): Promise<string> {
    const pending = await login(alice);
    const res = await app.inject({ method: "POST", url: "/api/setup", payload: { token: SETUP }, ...as(pending) });
    expect(res.statusCode).toBe(200);
    return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  }

  async function invite(adminCookie: string): Promise<string> {
    const res = await app.inject({ method: "POST", url: "/api/invites", ...as(adminCookie) });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { code: string; url: string };
    expect(body.url).toBe(`http://localhost:3000/invite/${body.code}`);
    return body.code;
  }

  async function memberSession(adminCookie: string, who = bob): Promise<string> {
    const code = await invite(adminCookie);
    const pending = await login(who);
    const res = await app.inject({ method: "POST", url: `/api/invites/${code}/accept`, ...as(pending) });
    expect(res.statusCode).toBe(200);
    return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  }

  test("unauthenticated request to a protected route returns 401", async () => {
    const res = await app.inject({ method: "GET", url: "/api/songs" });
    expect(res.statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/me" })).statusCode).toBe(401);
  });

  test("login uses PKCE (S256), state and nonce", async () => {
    await login(alice);
    const p = calls.authorize[0]!;
    expect(p.state.length).toBeGreaterThanOrEqual(22);
    expect(p.nonce.length).toBeGreaterThanOrEqual(22);
    expect(p.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.redirectUri).toBe("http://localhost:3000/auth/callback");
  });

  test("callback rejects a mismatched state or a missing flow cookie", async () => {
    const start = await app.inject({ method: "GET", url: "/auth/login" });
    const flow = start.cookies.find((c) => c.name === "songbook_oidc")!;
    const bad = await app.inject({
      method: "GET",
      url: "/auth/callback?code=alice&state=forged",
      cookies: { songbook_oidc: flow.value },
    });
    expect(bad.statusCode).toBe(400);
    const { state } = calls.authorize[0]!;
    const noCookie = await app.inject({ method: "GET", url: `/auth/callback?code=alice&state=${state}` });
    expect(noCookie.statusCode).toBe(400);
  });

  test("a pending session can see /api/me but not protected routes", async () => {
    const pending = await login(alice);
    const me = await app.inject({ method: "GET", url: "/api/me", ...as(pending) });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toEqual({ pending: { name: "Alice" } });
    expect((await app.inject({ method: "GET", url: "/api/songs", ...as(pending) })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/users", ...as(pending) })).statusCode).toBe(401);
  });

  test("wrong setup token is rejected; right token makes admin; second claim rejected", async () => {
    const pending = await login(alice);
    const wrong = await app.inject({ method: "POST", url: "/api/setup", payload: { token: "nope" }, ...as(pending) });
    expect(wrong.statusCode).toBe(403);
    const ok = await app.inject({ method: "POST", url: "/api/setup", payload: { token: SETUP }, ...as(pending) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ user: { name: "Alice", isAdmin: true } });
    const admin = ok.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
    const me = await app.inject({ method: "GET", url: "/api/me", ...as(admin) });
    expect(me.json()).toMatchObject({ user: { name: "Alice", isAdmin: true } });

    const bobPending = await login(bob);
    const second = await app.inject({ method: "POST", url: "/api/setup", payload: { token: SETUP }, ...as(bobPending) });
    expect(second.statusCode).toBe(409);
  });

  test("setup requires an OIDC session", async () => {
    const res = await app.inject({ method: "POST", url: "/api/setup", payload: { token: SETUP } });
    expect(res.statusCode).toBe(401);
  });

  test("logging in again as an existing user yields a full session", async () => {
    await setupAdmin();
    const again = await login(alice);
    const me = await app.inject({ method: "GET", url: "/api/me", ...as(again) });
    expect(me.json()).toMatchObject({ user: { name: "Alice", isAdmin: true } });
  });

  test("invite link works once", async () => {
    const admin = await setupAdmin();
    const code = await invite(admin);
    const bobPending = await login(bob);
    const ok = await app.inject({ method: "POST", url: `/api/invites/${code}/accept`, ...as(bobPending) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ user: { name: "Bob", isAdmin: false } });
    const carolPending = await login(carol);
    const again = await app.inject({ method: "POST", url: `/api/invites/${code}/accept`, ...as(carolPending) });
    expect(again.statusCode).toBe(404);
  });

  test("invite link does not work after expiry", async () => {
    const admin = await setupAdmin();
    const code = await invite(admin);
    now += 7 * DAY + 1;
    const bobPending = await login(bob);
    const res = await app.inject({ method: "POST", url: `/api/invites/${code}/accept`, ...as(bobPending) });
    expect(res.statusCode).toBe(404);
  });

  test("member gets 403 on admin routes, 200 on member routes", async () => {
    const admin = await setupAdmin();
    const member = await memberSession(admin);
    expect((await app.inject({ method: "GET", url: "/api/users", ...as(member) })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/roles", ...as(member) })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/invites", ...as(member) })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/admin-only", ...as(member) })).statusCode).toBe(403);
    const songs = await app.inject({ method: "GET", url: "/api/songs", ...as(member) });
    expect(songs.statusCode).toBe(200);
    expect(songs.json()).toEqual({ songs: [], by: "Bob" });
  });

  test("non-admin setRoles is rejected", async () => {
    const admin = await setupAdmin();
    const member = await memberSession(admin);
    await app.inject({ method: "POST", url: "/api/roles", payload: { name: "Guitar" }, ...as(admin) });
    const bobId = users.byIdentity(bob.issuer, bob.subject)!.id;
    const res = await app.inject({
      method: "PUT",
      url: `/api/users/${bobId}/roles`,
      payload: { roles: ["Guitar"] },
      ...as(member),
    });
    expect(res.statusCode).toBe(403);
    expect(users.get(bobId)?.roles).toEqual([]);
  });

  test("admin manages roles and members", async () => {
    const admin = await setupAdmin();
    await memberSession(admin);
    const created = await app.inject({ method: "POST", url: "/api/roles", payload: { name: "Guitar" }, ...as(admin) });
    expect(created.statusCode).toBe(201);
    const roles = await app.inject({ method: "GET", url: "/api/roles", ...as(admin) });
    expect(roles.json()).toEqual({ roles: ["Guitar"] });
    const bobId = users.byIdentity(bob.issuer, bob.subject)!.id;
    const set = await app.inject({
      method: "PUT",
      url: `/api/users/${bobId}/roles`,
      payload: { roles: ["Guitar"] },
      ...as(admin),
    });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({ user: { id: bobId, roles: ["Guitar"] } });
    const unknown = await app.inject({
      method: "PUT",
      url: `/api/users/${bobId}/roles`,
      payload: { roles: ["Drums"] },
      ...as(admin),
    });
    expect(unknown.statusCode).toBe(400);
    const missing = await app.inject({ method: "PUT", url: "/api/users/nope/roles", payload: { roles: [] }, ...as(admin) });
    expect(missing.statusCode).toBe(404);
    const list = await app.inject({ method: "GET", url: "/api/users", ...as(admin) });
    expect(list.json().users.map((u: { name: string }) => u.name)).toEqual(["Alice", "Bob"]);
  });

  test("a tampered session cookie is rejected", async () => {
    const admin = await setupAdmin();
    const member = await memberSession(admin);
    // Swap the signed payload for the admin's while keeping the member's signature.
    const [adminPayload] = admin.split(".");
    const sig = member.slice(member.lastIndexOf("."));
    const forged = `${adminPayload}${sig}`;
    expect((await app.inject({ method: "GET", url: "/api/users", ...as(forged) })).statusCode).toBe(401);
    const flipped = member.slice(0, 5) + (member[5] === "A" ? "B" : "A") + member.slice(6);
    expect((await app.inject({ method: "GET", url: "/api/songs", ...as(flipped) })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/songs", ...as("garbage") })).statusCode).toBe(401);
  });

  test("sessions expire after 7 days", async () => {
    const admin = await setupAdmin();
    now += 7 * DAY + 1;
    expect((await app.inject({ method: "GET", url: "/api/me", ...as(admin) })).statusCode).toBe(401);
  });

  test("cookies are Secure when baseUrl is https", async () => {
    await app.close();
    build({ baseUrl: "https://songs.example.com" });
    const start = await app.inject({ method: "GET", url: "/auth/login" });
    expect(start.cookies.find((c) => c.name === "songbook_oidc")?.secure).toBe(true);
    const flow = start.cookies.find((c) => c.name === "songbook_oidc")!;
    const cb = await app.inject({
      method: "GET",
      url: `/auth/callback?code=alice&state=${calls.authorize[0]!.state}`,
      cookies: { songbook_oidc: flow.value },
    });
    expect(cb.cookies.find((c) => c.name === SESSION_COOKIE)?.secure).toBe(true);
  });

  test("registerAuthRoutes refuses a missing or short session secret", () => {
    const a = Fastify();
    expect(() => registerAuthRoutes(a, users, { ...baseCfg(), sessionSecret: "" })).toThrow(/SESSION_SECRET/);
    expect(() => registerAuthRoutes(Fastify(), users, { ...baseCfg(), sessionSecret: "short" })).toThrow(
      /SESSION_SECRET/,
    );
  });

  test("registerAuthRoutes refuses a short setup token; empty means setup disabled", async () => {
    expect(() => registerAuthRoutes(Fastify(), users, { ...baseCfg(), setupToken: "x".repeat(31) })).toThrow(
      /SETUP_TOKEN/,
    );
    expect(() => registerAuthRoutes(Fastify(), users, { ...baseCfg(), setupToken: "x".repeat(32) })).not.toThrow();
    await app.close();
    build({ setupToken: "" });
    const pending = await login(alice);
    const res = await app.inject({ method: "POST", url: "/api/setup", payload: { token: "" }, ...as(pending) });
    expect(res.statusCode).toBe(403);
  });

  const setup = (cookie: string, token: string) =>
    app.inject({ method: "POST", url: "/api/setup", payload: { token }, ...as(cookie) });

  test("6th setup attempt after 5 failures returns 429 even with the right token", async () => {
    const pending = await login(alice);
    for (let i = 0; i < 5; i++) expect((await setup(pending, `wrong-${i}`)).statusCode).toBe(403);
    const blocked = await setup(pending, SETUP);
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    expect(users.list()).toHaveLength(0);
    // A fresh login as the same identity is still limited.
    expect((await setup(await login(alice), SETUP)).statusCode).toBe(429);
  });

  test("setup limiter resets after the 15 minute window", async () => {
    const pending = await login(alice);
    for (let i = 0; i < 5; i++) await setup(pending, `wrong-${i}`);
    expect((await setup(pending, SETUP)).statusCode).toBe(429);
    now += 15 * 60 * 1000;
    expect((await setup(pending, SETUP)).statusCode).toBe(200);
  });

  test("a successful claim is not blocked by failures below the limit", async () => {
    const pending = await login(alice);
    for (let i = 0; i < 4; i++) expect((await setup(pending, `wrong-${i}`)).statusCode).toBe(403);
    expect((await setup(pending, SETUP)).statusCode).toBe(200);
  });

  test("invite accept is limited to 5 failures per identity", async () => {
    const admin = await setupAdmin();
    const code = await invite(admin);
    const pending = await login(bob);
    const accept = (c: string) =>
      app.inject({ method: "POST", url: `/api/invites/${c}/accept`, ...as(pending) });
    for (let i = 0; i < 5; i++) expect((await accept(`bogus-${i}`)).statusCode).toBe(404);
    const blocked = await accept(code);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers["retry-after"]).toBeDefined();
    now += 15 * 60 * 1000;
    expect((await accept(code)).statusCode).toBe(200);
  });

  test("logout (like link start) needs a same-origin Origin header", async () => {
    const admin = await setupAdmin();
    for (const headers of [{}, { origin: "https://evil.test" }, { origin: "null" }]) {
      const res = await app.inject({ method: "POST", url: "/auth/logout", headers, ...as(admin) });
      expect(res.statusCode).toBe(403);
      expect(res.cookies.find((c) => c.name === SESSION_COOKIE)).toBeUndefined();
    }
  });

  test("logout clears the session cookie", async () => {
    const admin = await setupAdmin();
    const res = await app.inject({ method: "POST", url: "/auth/logout", headers: { origin: ORIGIN }, ...as(admin) });
    expect(res.statusCode).toBe(204);
    const cleared = res.cookies.find((c) => c.name === SESSION_COOKIE)!;
    expect(cleared.value).toBe("");
  });
});

describe("several providers", () => {
  let app: FastifyInstance;
  const calls: Record<string, Parameters<AuthProvider["authorizationUrl"]>[0][]> = { github: [], discord: [] };

  const make = (id: "github" | "discord" | "oidc", subject: string): AuthProvider => ({
    id,
    name: id,
    async authorizationUrl(p) {
      (calls[id] ??= []).push(p);
      return `https://${id}.test/authorize?state=${p.state}`;
    },
    async exchange(p) {
      if (p.callbackUrl.searchParams.get("code") !== "ok") throw new Error("bad code");
      return { issuer: id, subject, name: `${id} user` };
    },
  });

  function build(providers: AuthProvider[]) {
    now = Date.UTC(2026, 0, 1);
    app = Fastify();
    registerAuthRoutes(app, new UserStore(openDb(":memory:"), clock), {
      baseUrl: "http://localhost:3000",
      sessionSecret: SECRET,
      setupToken: SETUP,
      providers,
      now: clock,
    });
    return app;
  }
  afterEach(() => app.close());

  const flowCookie = (res: { cookies: { name: string; value: string }[] }) =>
    res.cookies.find((c) => c.name === "songbook_oidc")!.value;

  test("each provider has its own login and callback route and redirect URI", async () => {
    build([make("github", "1"), make("discord", "2")]);
    for (const id of ["github", "discord"]) {
      const start = await app.inject({ method: "GET", url: `/auth/login/${id}` });
      expect(start.statusCode).toBe(302);
      expect(start.headers.location).toMatch(new RegExp(`^https://${id}\\.test/authorize`));
      const p = calls[id]!.at(-1)!;
      expect(p.redirectUri).toBe(`http://localhost:3000/auth/callback/${id}`);
      const cb = await app.inject({
        method: "GET",
        url: `/auth/callback/${id}?code=ok&state=${p.state}`,
        cookies: { songbook_oidc: flowCookie(start) },
      });
      expect(cb.statusCode).toBe(302);
      expect(cb.cookies.find((c) => c.name === SESSION_COOKIE)).toBeDefined();
    }
  });

  test("a callback cannot complete with state issued for another provider", async () => {
    build([make("github", "1"), make("discord", "2")]);
    const start = await app.inject({ method: "GET", url: "/auth/login/github" });
    const { state } = calls.github!.at(-1)!;
    const cb = await app.inject({
      method: "GET",
      url: `/auth/callback/discord?code=ok&state=${state}`,
      cookies: { songbook_oidc: flowCookie(start) },
    });
    expect(cb.statusCode).toBe(400);
    expect(cb.cookies.find((c) => c.name === SESSION_COOKIE)).toBeUndefined();
  });

  test("a callback without the flow cookie is refused", async () => {
    build([make("github", "1")]);
    const start = await app.inject({ method: "GET", url: "/auth/login/github" });
    const url = `/auth/callback/github?code=ok&state=${calls.github!.at(-1)!.state}`;
    expect((await app.inject({ method: "GET", url, cookies: { songbook_oidc: flowCookie(start) } })).statusCode).toBe(302);
    // The server only asks the browser to drop the flow cookie; it keeps no server-side state.
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(400);
  });

  test("replaying a callback with a copied flow cookie re-runs the exchange: the provider's one-time code is the guard", async () => {
    const used = new Set<string>();
    const once: AuthProvider = {
      ...make("github", "1"),
      async exchange(p) {
        const code = p.callbackUrl.searchParams.get("code")!;
        if (used.has(code)) throw new Error("code already used");
        used.add(code);
        return { issuer: "github", subject: "1", name: "g" };
      },
    };
    build([once]);
    const start = await app.inject({ method: "GET", url: "/auth/login/github" });
    const req = {
      method: "GET" as const,
      url: `/auth/callback/github?code=c1&state=${calls.github!.at(-1)!.state}`,
      cookies: { songbook_oidc: flowCookie(start) },
    };
    expect((await app.inject(req)).statusCode).toBe(302);
    expect((await app.inject(req)).statusCode).toBe(401);
  });

  test("a failed exchange answers a generic message without leaking details", async () => {
    build([make("github", "1")]);
    const start = await app.inject({ method: "GET", url: "/auth/login/github" });
    const res = await app.inject({
      method: "GET",
      url: `/auth/callback/github?code=bad&state=${calls.github!.at(-1)!.state}`,
      cookies: { songbook_oidc: flowCookie(start) },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "Sign-in failed" });
  });

  test("an unknown provider is a 404 on both routes", async () => {
    build([make("github", "1")]);
    expect((await app.inject({ method: "GET", url: "/auth/login/nope" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/auth/callback/nope?code=ok&state=x" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/auth/login/discord" })).statusCode).toBe(404);
  });

  test("legacy /auth/login and /auth/callback exist only when oidc is the sole provider", async () => {
    build([make("github", "1"), make("oidc", "3")]);
    expect((await app.inject({ method: "GET", url: "/auth/login" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/auth/callback?code=ok&state=x" })).statusCode).toBe(404);
    await app.close();

    build([make("github", "1")]);
    expect((await app.inject({ method: "GET", url: "/auth/login" })).statusCode).toBe(404);
    await app.close();

    build([make("oidc", "3")]);
    const start = await app.inject({ method: "GET", url: "/auth/login" });
    expect(start.statusCode).toBe(302);
    // The legacy redirect URI stays registered-compatible for both entry points.
    expect(calls.oidc!.at(-1)!.redirectUri).toBe("http://localhost:3000/auth/callback");
    const viaId = await app.inject({ method: "GET", url: "/auth/login/oidc" });
    expect(viaId.statusCode).toBe(302);
    expect(calls.oidc!.at(-1)!.redirectUri).toBe("http://localhost:3000/auth/callback");
    const cb = await app.inject({
      method: "GET",
      url: `/auth/callback?code=ok&state=${calls.oidc!.at(-1)!.state}`,
      cookies: { songbook_oidc: flowCookie(viaId) },
    });
    expect(cb.statusCode).toBe(302);
  });

  test("the same person on two providers is two users", async () => {
    build([make("github", "7"), make("discord", "7")]);
    const users: string[] = [];
    for (const id of ["github", "discord"]) {
      const start = await app.inject({ method: "GET", url: `/auth/login/${id}` });
      const cb = await app.inject({
        method: "GET",
        url: `/auth/callback/${id}?code=ok&state=${calls[id]!.at(-1)!.state}`,
        cookies: { songbook_oidc: flowCookie(start) },
      });
      users.push(cb.cookies.find((c) => c.name === SESSION_COOKIE)!.value);
    }
    expect(users[0]).not.toBe(users[1]);
  });

  test("/api/me lists the providers to signed-out visitors", async () => {
    build([make("github", "1"), make("discord", "2")]);
    const res = await app.inject({ method: "GET", url: "/api/me" });
    expect(res.statusCode).toBe(401);
    expect(res.json().providers).toEqual([
      { id: "github", name: "github" },
      { id: "discord", name: "discord" },
    ]);
  });

  test("registerAuthRoutes refuses an empty provider list", () => {
    expect(() =>
      registerAuthRoutes(Fastify(), new UserStore(openDb(":memory:"), clock), {
        baseUrl: "http://localhost:3000",
        sessionSecret: SECRET,
        setupToken: SETUP,
        providers: [],
      }),
    ).toThrow(/provider/);
  });
});

describe("account linking", () => {
  let app: FastifyInstance;
  let users: UserStore;
  const calls: Record<string, Parameters<AuthProvider["authorizationUrl"]>[0][]> = {};
  /** Provider whose code is the subject to sign in as ("code=1"). */
  const make = (id: "github" | "discord"): AuthProvider => ({
    id,
    name: id,
    async authorizationUrl(p) {
      (calls[id] ??= []).push(p);
      return `https://${id}.test/authorize?state=${p.state}`;
    },
    async exchange(p) {
      const sub = p.callbackUrl.searchParams.get("code");
      if (!sub) throw new Error("bad code");
      return { issuer: id, subject: sub, name: `${id}-${sub}` };
    },
  });

  beforeEach(() => {
    now = Date.UTC(2026, 0, 1);
    users = new UserStore(openDb(":memory:"), clock);
    app = Fastify();
    registerAuthRoutes(app, users, {
      baseUrl: "http://localhost:3000",
      sessionSecret: SECRET,
      setupToken: SETUP,
      providers: [make("github"), make("discord")],
      now: clock,
    });
  });
  afterEach(() => app.close());

  const as = (cookie: string) => ({ cookies: { [SESSION_COOKIE]: cookie } });
  const val = (res: { cookies: { name: string; value: string }[] }, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;

  /** Starts a flow (login or link) and returns the callback request for `sub`. */
  async function flow(id: string, kind: "login" | "link", sub: string, session?: string) {
    const start =
      kind === "login"
        ? await app.inject({ method: "GET", url: `/auth/login/${id}` })
        : await app.inject({ method: "POST", url: `/auth/link/${id}`, headers: { origin: ORIGIN }, ...(session ? as(session) : {}) });
    const state = calls[id]!.at(-1)!.state;
    return { start, state, cb: (provider = id, cookies: Record<string, string> = {}) =>
      app.inject({
        method: "GET",
        url: `/auth/callback/${provider}?code=${sub}&state=${state}`,
        cookies: { songbook_oidc: val(start, "songbook_oidc")!, ...cookies },
      }) };
  }

  async function signIn(id: "github" | "discord", sub: string): Promise<string> {
    const f = await flow(id, "login", sub);
    return val(await f.cb(), SESSION_COOKIE)!;
  }

  async function admin(): Promise<string> {
    const pending = await signIn("github", "1");
    const res = await app.inject({ method: "POST", url: "/api/setup", payload: { token: SETUP }, ...as(pending) });
    return val(res, SESSION_COOKIE)!;
  }

  const me = async (cookie: string) => (await app.inject({ method: "GET", url: "/api/me", ...as(cookie) })).json();

  test("/api/me lists linked identities and configured providers for a signed-in user", async () => {
    const a = await admin();
    const body = await me(a);
    expect(body.identities).toEqual([{ id: expect.any(String), provider: "github", name: "github-1" }]);
    expect(body.providers).toEqual([{ id: "github", name: "github" }, { id: "discord", name: "discord" }]);
  });

  test("link flow attaches the identity without changing the session", async () => {
    const a = await admin();
    const f = await flow("discord", "link", "5", a);
    expect(f.start.statusCode).toBe(200);
    expect(f.start.json().url).toMatch(/^https:\/\/discord\.test\/authorize/);
    expect(calls.discord!.at(-1)!.redirectUri).toBe("http://localhost:3000/auth/callback/discord");
    const cb = await f.cb("discord", as(a).cookies);
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("http://localhost:3000/account?link=ok");
    expect(val(cb, SESSION_COOKIE)).toBeUndefined();
    expect((await me(a)).identities.map((i: { provider: string }) => i.provider)).toEqual(["github", "discord"]);
    // The new method signs in as the same user.
    const viaDiscord = await signIn("discord", "5");
    expect((await me(viaDiscord)).user.id).toBe((await me(a)).user.id);
  });

  test("linking requires a signed-in user", async () => {
    const post = (url: string, extra: object = {}) =>
      app.inject({ method: "POST", url, headers: { origin: ORIGIN }, ...extra });
    expect((await post("/auth/link/discord")).statusCode).toBe(401);
    const pending = await signIn("github", "1");
    expect((await post("/auth/link/discord", as(pending))).statusCode).toBe(401);
    const a = await admin();
    expect((await post("/auth/link/nope", as(a))).statusCode).toBe(404);
  });

  test("starting a link needs a same-origin POST (a GET or a foreign Origin is refused)", async () => {
    const a = await admin();
    expect((await app.inject({ method: "GET", url: "/auth/link/discord", ...as(a) })).statusCode).toBe(404);
    for (const headers of [{}, { origin: "https://evil.test" }]) {
      const res = await app.inject({ method: "POST", url: "/auth/link/discord", headers, ...as(a) });
      expect(res.statusCode).toBe(403);
      expect(res.cookies.find((c) => c.name === "songbook_oidc")).toBeUndefined();
    }
  });

  test("linking an identity that belongs to another user is refused without saying whose", async () => {
    const a = await admin();
    const invite = (await app.inject({ method: "POST", url: "/api/invites", ...as(a) })).json().code;
    const bobPending = await signIn("discord", "7");
    await app.inject({ method: "POST", url: `/api/invites/${invite}/accept`, ...as(bobPending) });
    const f = await flow("discord", "link", "7", a);
    const cb = await f.cb("discord", as(a).cookies);
    expect(cb.headers.location).toBe("http://localhost:3000/account?link=taken");
    expect((await me(a)).identities).toHaveLength(1);
  });

  test("linking the same identity twice is a no-op success", async () => {
    const a = await admin();
    for (let i = 0; i < 2; i++) {
      const f = await flow("discord", "link", "5", a);
      expect((await f.cb("discord", as(a).cookies)).headers.location).toBe("http://localhost:3000/account?link=ok");
    }
    expect((await me(a)).identities).toHaveLength(2);
  });

  test("link fails when the session expired or changed mid-flow", async () => {
    const a = await admin();
    const f = await flow("discord", "link", "5", a);
    // Session gone.
    const none = await f.cb();
    expect(none.headers.location).toBe("http://localhost:3000/account?link=session");
    // A different user's session.
    const invite = (await app.inject({ method: "POST", url: "/api/invites", ...as(a) })).json().code;
    const bobPending = await signIn("discord", "7");
    const bob = val(await app.inject({ method: "POST", url: `/api/invites/${invite}/accept`, ...as(bobPending) }), SESSION_COOKIE)!;
    const g = await flow("discord", "link", "5", a);
    expect((await g.cb("discord", as(bob).cookies)).headers.location).toBe("http://localhost:3000/account?link=session");
    expect((await me(a)).identities).toHaveLength(1);
    expect((await me(bob)).identities).toHaveLength(1);
  });

  test("a link flow started by user A cannot complete while signed in as a different full user B", async () => {
    const a = await admin();
    const invite = (await app.inject({ method: "POST", url: "/api/invites", ...as(a) })).json().code;
    const bobPending = await signIn("discord", "7");
    const bob = val(await app.inject({ method: "POST", url: `/api/invites/${invite}/accept`, ...as(bobPending) }), SESSION_COOKIE)!;
    const f = await flow("github", "link", "8", a);
    const cb = await f.cb("github", as(bob).cookies);
    expect(cb.headers.location).toBe("http://localhost:3000/account?link=session");
    expect((await me(a)).identities).toHaveLength(1);
    expect((await me(bob)).identities).toHaveLength(1);
  });

  test("unlinking a method ends the sessions made with it; sessions via another method live on", async () => {
    const viaGithub = await admin();
    const f = await flow("discord", "link", "5", viaGithub);
    await f.cb("discord", as(viaGithub).cookies);
    const viaDiscord = await signIn("discord", "5");
    const [github] = (await me(viaGithub)).identities;
    expect((await app.inject({ method: "DELETE", url: `/api/me/identities/${github.id}`, ...as(viaDiscord) })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/api/me", ...as(viaGithub) })).statusCode).toBe(401);
    expect((await me(viaDiscord)).identities).toHaveLength(1);
    // The last method cannot be removed.
    const [last] = (await me(viaDiscord)).identities;
    expect((await app.inject({ method: "DELETE", url: `/api/me/identities/${last.id}`, ...as(viaDiscord) })).statusCode).toBe(409);
    expect((await app.inject({ method: "GET", url: "/api/me", ...as(viaDiscord) })).statusCode).toBe(200);
  });

  test("a session cookie from before identity tracking (no iid) is refused", async () => {
    const a = await admin();
    const uid = (await me(a)).user.id;
    const legacy = app.signCookie(Buffer.from(JSON.stringify({ uid, exp: now + DAY })).toString("base64url"));
    expect((await app.inject({ method: "GET", url: "/api/me", ...as(legacy) })).statusCode).toBe(401);
  });

  test("a pending cookie does not become a full session for an identity linked after it was issued", async () => {
    const a = await admin();
    const pending = await signIn("discord", "5");
    expect((await me(pending)).pending).toBeDefined();
    now += 1000;
    const f = await flow("discord", "link", "5", a);
    await f.cb("discord", as(a).cookies);
    // Discord 5 now belongs to the admin; the older pending cookie must not reach that account.
    expect((await app.inject({ method: "GET", url: "/api/me", ...as(pending) })).statusCode).toBe(401);
    // A fresh sign-in is a full session.
    expect((await me(await signIn("discord", "5"))).user).toBeDefined();
  });

  test("a login flow can never link, and a link flow can never sign in", async () => {
    const a = await admin();
    const login = await flow("discord", "login", "5");
    const cb = await login.cb("discord", as(a).cookies);
    // It signed in as the (new, pending) discord identity; the admin got nothing linked.
    expect(val(cb, SESSION_COOKIE)).toBeDefined();
    expect((await me(a)).identities).toHaveLength(1);

    const link = await flow("discord", "link", "5", a);
    const lcb = await link.cb("discord", as(a).cookies);
    expect(val(lcb, SESSION_COOKIE)).toBeUndefined();
    // A link flow replayed with no session does not start one either.
    const link2 = await flow("discord", "link", "6", a);
    expect(val(await link2.cb(), SESSION_COOKIE)).toBeUndefined();
  });

  test("a link callback for another provider is rejected", async () => {
    const a = await admin();
    const f = await flow("discord", "link", "5", a);
    const cb = await f.cb("github", as(a).cookies);
    expect(cb.statusCode).toBe(400);
    expect((await me(a)).identities).toHaveLength(1);
  });

  test("a failed provider exchange on a link flow reports failure and links nothing", async () => {
    const a = await admin();
    const start = await app.inject({ method: "POST", url: "/auth/link/discord", headers: { origin: ORIGIN }, ...as(a) });
    const cb = await app.inject({
      method: "GET",
      url: `/auth/callback/discord?state=${calls.discord!.at(-1)!.state}`,
      cookies: { songbook_oidc: val(start, "songbook_oidc")!, ...as(a).cookies },
    });
    expect(cb.headers.location).toBe("http://localhost:3000/account?link=failed");
  });

  test("unlink one of two; the last one is refused", async () => {
    const a = await admin();
    const f = await flow("discord", "link", "5", a);
    await f.cb("discord", as(a).cookies);
    const [first, second] = (await me(a)).identities;
    expect((await app.inject({ method: "DELETE", url: `/api/me/identities/${second.id}`, ...as(a) })).statusCode).toBe(204);
    const last = await app.inject({ method: "DELETE", url: `/api/me/identities/${first.id}`, ...as(a) });
    expect(last.statusCode).toBe(409);
    expect((await app.inject({ method: "DELETE", url: "/api/me/identities/nope", ...as(a) })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `/api/me/identities/${first.id}` })).statusCode).toBe(401);
    expect((await me(a)).identities).toHaveLength(1);
  });
});

function baseCfg(): AuthConfig {
  return {
    baseUrl: "http://localhost:3000",
    sessionSecret: SECRET,
    setupToken: SETUP,
    providers: [stubProvider([]).provider],
  };
}
