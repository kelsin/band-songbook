import { describe, expect, test, vi } from "vitest";
import {
  acceptInvite,
  claimAdmin,
  claimErrorText,
  decideScreen,
  fetchMe,
  fetchAccount,
  inviteCodeFromPath,
  linkMessage,
  startLink,
  unlinkIdentity,
  loginPath,
  type KeyValueStore,
  peekInviteCode,
  rememberInviteCode,
  forgetInviteCode,
} from "../src/lib/session";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const stub = (res: Response | Error) =>
  vi.fn(async () => {
    if (res instanceof Error) throw res;
    return res;
  }) as unknown as typeof fetch;
const calls = (f: typeof fetch) => (f as unknown as ReturnType<typeof vi.fn>).mock.calls;

describe("fetchMe", () => {
  test("user, pending, signed out, offline and error", async () => {
    const user = { id: "u1", name: "A", isAdmin: true, roles: [] };
    expect(await fetchMe(stub(json(200, { user })))).toEqual({ kind: "user", user });
    expect(await fetchMe(stub(json(200, { pending: { name: "Bo" } })))).toEqual({ kind: "pending", name: "Bo" });
    expect(await fetchMe(stub(json(401, { error: "unauthorized" })))).toEqual({ kind: "signedOut", providers: [] });
    expect(
      await fetchMe(
        stub(json(401, { error: "unauthorized", providers: [{ id: "github", name: "GitHub" }, { id: 7 }, "x"] })),
      ),
    ).toEqual({ kind: "signedOut", providers: [{ id: "github", name: "GitHub" }] });
    expect(await fetchMe(stub(new TypeError("network")))).toEqual({ kind: "offline" });
    expect(await fetchMe(stub(json(500, {})))).toEqual({ kind: "error" });
    expect(await fetchMe(stub(json(200, { nonsense: 1 })))).toEqual({ kind: "error" });
  });
});

describe("decideScreen", () => {
  test("pending sessions finish sign-in instead of syncing", () => {
    expect(decideScreen({ kind: "pending", name: "Bo" }, { hasCache: false, onInvite: false })).toBe("finishSignIn");
    expect(decideScreen({ kind: "pending", name: "Bo" }, { hasCache: true, onInvite: true })).toBe("finishSignIn");
  });

  test("signed out goes to login unless a cached library can be read (an invite link always signs in)", () => {
    expect(decideScreen({ kind: "signedOut", providers: [] }, { hasCache: false, onInvite: false })).toBe("login");
    expect(decideScreen({ kind: "signedOut", providers: [] }, { hasCache: true, onInvite: false })).toBe("app");
    expect(decideScreen({ kind: "signedOut", providers: [] }, { hasCache: true, onInvite: true })).toBe("login");
  });

  test("users, offline and errors show the app (sync reports problems)", () => {
    const user = { id: "u1", name: "A", isAdmin: false, roles: [] };
    for (const me of [{ kind: "user", user } as const, { kind: "offline" } as const, { kind: "error" } as const]) {
      expect(decideScreen(me, { hasCache: false, onInvite: true })).toBe("app");
    }
  });
});

describe("claimAdmin", () => {
  test("posts the token in the JSON body, never the URL", async () => {
    const f = stub(json(200, { user: {} }));
    expect(await claimAdmin("secret-token", f)).toEqual({ ok: true });
    const [url, init] = calls(f)[0]!;
    expect(url).toBe("/api/setup");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ token: "secret-token" });
  });

  test("maps failures", async () => {
    expect(await claimAdmin("x", stub(json(403, { error: "invalid setup token" })))).toEqual({ ok: false, error: "invalid_token" });
    expect(await claimAdmin("x", stub(json(409, { error: "admin already claimed" })))).toEqual({ ok: false, error: "already_claimed" });
    expect(await claimAdmin("x", stub(json(409, { error: "already registered" })))).toEqual({ ok: false, error: "already_registered" });
    expect(await claimAdmin("x", stub(json(429, { error: "too many attempts" }, { "retry-after": "600" })))).toEqual({
      ok: false,
      error: "rate_limited",
      retryAfterSec: 600,
    });
    expect(await claimAdmin("x", stub(json(401, {})))).toEqual({ ok: false, error: "unauthorized" });
    expect(await claimAdmin("x", stub(new TypeError("net")))).toEqual({ ok: false, error: "offline" });
    expect(await claimAdmin("x", stub(json(500, {})))).toEqual({ ok: false, error: "error" });
  });
});

describe("acceptInvite", () => {
  test("posts to the encoded invite path", async () => {
    const f = stub(json(200, { user: {} }));
    expect(await acceptInvite("a/b", f)).toEqual({ ok: true });
    expect(calls(f)[0]![0]).toBe("/api/invites/a%2Fb/accept");
  });

  test("maps failures", async () => {
    expect(await acceptInvite("c", stub(json(404, { error: "invalid or expired invite" })))).toEqual({ ok: false, error: "invalid_invite" });
    expect(await acceptInvite("c", stub(json(409, { error: "already registered" })))).toEqual({ ok: false, error: "already_registered" });
    expect(await acceptInvite("c", stub(json(429, {}, { "retry-after": "5" })))).toEqual({ ok: false, error: "rate_limited", retryAfterSec: 5 });
  });
});

describe("claimErrorText", () => {
  test("rate limit names the wait in minutes", () => {
    expect(claimErrorText({ error: "rate_limited", retryAfterSec: 600 })).toBe("Too many attempts. Try again in 10 minutes.");
    expect(claimErrorText({ error: "rate_limited", retryAfterSec: 30 })).toBe("Too many attempts. Try again in 1 minute.");
    expect(claimErrorText({ error: "invalid_invite" })).toMatch(/invalid, already used or expired/);
  });
});

describe("invite code persistence", () => {
  const memory = (): KeyValueStore => {
    const m = new Map<string, string>();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  };

  test("inviteCodeFromPath", () => {
    expect(inviteCodeFromPath("/invite/abc_DEF-123")).toBe("abc_DEF-123");
    expect(inviteCodeFromPath("/invite/abc/")).toBe("abc");
    expect(inviteCodeFromPath("/invite/")).toBeNull();
    expect(inviteCodeFromPath("/invites/abc")).toBeNull();
    expect(inviteCodeFromPath("/songs/abc")).toBeNull();
    expect(inviteCodeFromPath("/invite/a%2Fb")).toBe("a/b");
  });

  test("remember, peek and forget survive across reads", () => {
    const s = memory();
    expect(peekInviteCode(s)).toBeNull();
    rememberInviteCode(s, "abc");
    expect(peekInviteCode(s)).toBe("abc");
    forgetInviteCode(s);
    expect(peekInviteCode(s)).toBeNull();
  });
});

test("loginPath links to the provider's login route", () => {
  expect(loginPath("github")).toBe("/auth/login/github");
});

describe("sign-in methods", () => {
  test("fetchAccount reads identities and providers", async () => {
    const body = { user: {}, identities: [{ id: "i", provider: "github", name: "A" }], providers: [{ id: "github", name: "GitHub" }] };
    expect(await fetchAccount(stub(json(200, body)))).toEqual({ identities: body.identities, providers: body.providers });
    expect(await fetchAccount(stub(json(401, {})))).toBeNull();
    expect(await fetchAccount(stub(json(200, { user: {} })))).toBeNull();
    expect(await fetchAccount(stub(new TypeError("offline")))).toBeNull();
  });

  test("unlinkIdentity maps the status", async () => {
    expect(await unlinkIdentity("a/b", stub(new Response(null, { status: 204 })))).toBe("ok");
    expect(await unlinkIdentity("x", stub(json(409, {})))).toBe("last");
    expect(await unlinkIdentity("x", stub(json(500, {})))).toBe("error");
    expect(await unlinkIdentity("x", stub(new TypeError("offline")))).toBe("error");
    const f = stub(new Response(null, { status: 204 }));
    await unlinkIdentity("a/b", f);
    expect(calls(f)[0]).toEqual(["/api/me/identities/a%2Fb", { method: "DELETE", credentials: "same-origin" }]);
  });

  test("linkMessage", () => {
    expect(linkMessage("ok")?.ok).toBe(true);
    expect(linkMessage("taken")).toEqual({ ok: false, text: expect.stringContaining("different account") });
    expect(linkMessage("bogus")).toBeNull();
    expect(linkMessage(null)).toBeNull();
  });
});

test("startLink posts and returns the provider URL", async () => {
  const f = stub(json(200, { url: "https://github.com/login/oauth/authorize?x=1" }));
  expect(await startLink("git hub", f)).toBe("https://github.com/login/oauth/authorize?x=1");
  expect(calls(f)[0]).toEqual(["/auth/link/git%20hub", { method: "POST", credentials: "same-origin" }]);
  expect(await startLink("x", stub(json(401, {})))).toBeNull();
  expect(await startLink("x", stub(json(200, {})))).toBeNull();
  expect(await startLink("x", stub(new TypeError("offline")))).toBeNull();
});
