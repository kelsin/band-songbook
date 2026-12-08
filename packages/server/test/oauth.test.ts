import { describe, expect, test } from "vitest";
import { discordProvider, githubProvider, type OAuthOptions } from "../src/oauth";

type Call = { url: string; init: RequestInit };
type Reply = Response | (() => Response | Promise<Response>) | "hang";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Injected fetch: replies are consumed in order (token endpoint, then user endpoint). */
function stub(...replies: Reply[]) {
  const calls: Call[] = [];
  const fetch = ((url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    const r = replies.shift();
    if (!r) return Promise.reject(new Error("unexpected fetch"));
    if (r === "hang") {
      return new Promise<Response>((_, reject) =>
        init.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
      );
    }
    return Promise.resolve(typeof r === "function" ? r() : r);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const creds = { clientId: "cid", clientSecret: "csecret" };
const endpoints = { authorizeUrl: "https://gh.test/authorize", tokenUrl: "https://gh.test/token", userUrl: "https://api.gh.test/user" };
const dEndpoints = { authorizeUrl: "https://dc.test/authorize", tokenUrl: "https://dc.test/token", userUrl: "https://dc.test/me" };
const REDIRECT = "http://localhost:3000/auth/callback/github";
const callback = (qs: string) => new URL(`${REDIRECT}?${qs}`);
const exchangeArgs = (qs = "code=thecode&state=st") => ({
  callbackUrl: callback(qs),
  redirectUri: REDIRECT,
  state: "st",
  nonce: "n",
  codeVerifier: "verifier",
});
const gh = (o: OAuthOptions = {}) => githubProvider(creds, { endpoints, ...o });

describe("authorizationUrl", () => {
  test("github: state, S256 challenge, read:user scope, fixed host by default", async () => {
    const url = new URL(
      await gh().authorizationUrl({ redirectUri: REDIRECT, state: "st", nonce: "n", codeChallenge: "chal" }),
    );
    expect(url.origin + url.pathname).toBe("https://gh.test/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "cid",
      redirect_uri: REDIRECT,
      response_type: "code",
      scope: "read:user",
      state: "st",
      code_challenge: "chal",
      code_challenge_method: "S256",
    });
    const real = new URL(
      await githubProvider(creds).authorizationUrl({ redirectUri: REDIRECT, state: "s", nonce: "n", codeChallenge: "c" }),
    );
    expect(real.origin + real.pathname).toBe("https://github.com/login/oauth/authorize");
  });

  test("discord: identify scope, fixed host by default", async () => {
    const p = discordProvider(creds);
    const url = new URL(await p.authorizationUrl({ redirectUri: REDIRECT, state: "s", nonce: "n", codeChallenge: "c" }));
    expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(url.searchParams.get("scope")).toBe("identify");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });

  test("ids and display names", () => {
    expect(githubProvider(creds)).toMatchObject({ id: "github", name: "GitHub" });
    expect(discordProvider(creds)).toMatchObject({ id: "discord", name: "Discord" });
  });
});

describe("github exchange", () => {
  test("maps the numeric id to the subject and name||login to the display name", async () => {
    const { fetch, calls } = stub(json({ access_token: "tok", token_type: "bearer" }), json({ id: 583231, login: "octocat", name: "The Octocat" }));
    const identity = await gh({ fetch }).exchange(exchangeArgs());
    expect(identity).toEqual({ issuer: "github", subject: "583231", name: "The Octocat" });

    const [token, user] = calls;
    expect(token!.url).toBe("https://gh.test/token");
    expect(token!.init.method).toBe("POST");
    expect(token!.init.redirect).toBe("error");
    expect((token!.init.headers as Record<string, string>).accept).toBe("application/json");
    const form = new URLSearchParams(token!.init.body as string);
    expect(Object.fromEntries(form)).toEqual({
      grant_type: "authorization_code",
      code: "thecode",
      redirect_uri: REDIRECT,
      client_id: "cid",
      client_secret: "csecret",
      code_verifier: "verifier",
    });
    expect(user!.url).toBe("https://api.gh.test/user");
    expect(user!.init.redirect).toBe("error");
    const h = user!.init.headers as Record<string, string>;
    expect(h.authorization).toBe("Bearer tok");
    expect(h["user-agent"]).toBeTruthy();
  });

  test("falls back to login when name is null or blank", async () => {
    for (const name of [null, "  "]) {
      const { fetch } = stub(json({ access_token: "t" }), json({ id: 1, login: "octocat", name }));
      expect((await gh({ fetch }).exchange(exchangeArgs())).name).toBe("octocat");
    }
  });

  test("uses fixed hosts when no endpoints are given", async () => {
    const { fetch, calls } = stub(json({ access_token: "t" }), json({ id: 1, login: "a" }));
    await githubProvider(creds, { fetch }).exchange(exchangeArgs());
    expect(calls.map((c) => c.url)).toEqual(["https://github.com/login/oauth/access_token", "https://api.github.com/user"]);
  });

  test.each([
    ["missing id", { login: "a" }],
    ["null id", { id: null, login: "a" }],
    ["empty string id", { id: "", login: "a" }],
    ["unsafe integer id", { id: 2 ** 60, login: "a" }],
    ["fractional id", { id: 1.5, login: "a" }],
    ["negative id", { id: -3, login: "a" }],
    ["object id", { id: { x: 1 }, login: "a" }],
    ["array body", [1]],
    ["string body", "hi"],
  ])("rejects a user with %s", async (_n, body) => {
    const { fetch } = stub(json({ access_token: "t" }), json(body));
    await expect(gh({ fetch }).exchange(exchangeArgs())).rejects.toThrow();
  });

  test("github reports token errors with status 200", async () => {
    const { fetch } = stub(json({ error: "bad_verification_code" }));
    await expect(gh({ fetch }).exchange(exchangeArgs())).rejects.toThrow();
  });

  test("a missing code, an error callback or a state mismatch never reaches the network", async () => {
    const { fetch, calls } = stub();
    const p = gh({ fetch });
    await expect(p.exchange(exchangeArgs("state=st"))).rejects.toThrow();
    await expect(p.exchange(exchangeArgs("error=access_denied&state=st"))).rejects.toThrow();
    await expect(p.exchange(exchangeArgs("code=c&state=other"))).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  test("non-200 from either endpoint", async () => {
    await expect(gh({ fetch: stub(json({ error: "x" }, 400)).fetch }).exchange(exchangeArgs())).rejects.toThrow();
    await expect(
      gh({ fetch: stub(json({ access_token: "t" }), json({ message: "no" }, 401)).fetch }).exchange(exchangeArgs()),
    ).rejects.toThrow();
  });

  test("non-JSON bodies", async () => {
    await expect(gh({ fetch: stub(new Response("<html>")).fetch }).exchange(exchangeArgs())).rejects.toThrow();
    await expect(
      gh({ fetch: stub(json({ access_token: "t" }), new Response("nope")).fetch }).exchange(exchangeArgs()),
    ).rejects.toThrow();
  });

  test("oversize responses are rejected, by header and by streamed size", async () => {
    const big = "x".repeat(2000);
    const declared = new Response("{}", { headers: { "content-length": "2000" } });
    await expect(gh({ fetch: stub(declared).fetch, maxBytes: 1000 }).exchange(exchangeArgs())).rejects.toThrow(/large/);
    const streamed = new Response(JSON.stringify({ access_token: big }));
    await expect(gh({ fetch: stub(streamed).fetch, maxBytes: 1000 }).exchange(exchangeArgs())).rejects.toThrow(/large/);
  });

  test("times out", async () => {
    const { fetch } = stub("hang");
    await expect(gh({ fetch, timeoutMs: 20 }).exchange(exchangeArgs())).rejects.toThrow();
  });

  test("errors never contain the code, the secret or the token", async () => {
    const { fetch } = stub(json({ access_token: "tok-SECRET" }), json({ message: "bad" }, 500));
    const err = await gh({ fetch }).exchange(exchangeArgs()).catch((e: Error) => e);
    const text = String((err as Error).stack);
    for (const s of ["thecode", "csecret", "tok-SECRET", "verifier"]) expect(text).not.toContain(s);
  });
});

describe("discord exchange", () => {
  const dc = (fetch: typeof globalThis.fetch) => discordProvider(creds, { fetch, endpoints: dEndpoints });

  test("maps the snowflake id and global_name||username", async () => {
    const { fetch, calls } = stub(json({ access_token: "tok" }), json({ id: "80351110224678912", username: "nelly", global_name: "Nelly" }));
    expect(await dc(fetch).exchange(exchangeArgs())).toEqual({ issuer: "discord", subject: "80351110224678912", name: "Nelly" });
    expect(calls[1]!.url).toBe("https://dc.test/me");
    expect((calls[1]!.init.headers as Record<string, string>).authorization).toBe("Bearer tok");
  });

  test("falls back to username", async () => {
    const { fetch } = stub(json({ access_token: "t" }), json({ id: "1", username: "nelly", global_name: null }));
    expect((await dc(fetch).exchange(exchangeArgs())).name).toBe("nelly");
  });

  test("uses fixed hosts when no endpoints are given", async () => {
    const { fetch, calls } = stub(json({ access_token: "t" }), json({ id: "1", username: "n" }));
    await discordProvider(creds, { fetch }).exchange(exchangeArgs());
    expect(calls.map((c) => c.url)).toEqual(["https://discord.com/api/oauth2/token", "https://discord.com/api/users/@me"]);
  });

  test("rejects a missing id", async () => {
    const { fetch } = stub(json({ access_token: "t" }), json({ username: "n" }));
    await expect(dc(fetch).exchange(exchangeArgs())).rejects.toThrow();
  });
});
