/**
 * Sign-in (GitHub, Discord, Google, generic OIDC), sessions and the user/role/invite admin API.
 *
 * Sessions are stateless: a signed (HMAC, via @fastify/cookie) HttpOnly
 * SameSite=Lax cookie holding base64url JSON with an expiry 7 days out, and
 * either a user id (full session) or a verified OIDC identity that has no
 * user record yet (pending session). A full session is re-resolved against
 * the database on every request, so a deleted user loses access at once and
 * admin status is never read from the cookie. Logout only clears the cookie;
 * there is no server-side revocation of a copied cookie before it expires.
 */
import { createHash, randomBytes } from "node:crypto";
import fastifyCookie from "@fastify/cookie";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { AttemptLimiter } from "./attemptLimiter";
import { type OidcIdentity, type User, type UserStore, UserStoreError, type UserStoreErrorCode } from "./users";

export type ProviderId = "github" | "discord" | "google" | "oidc";

/** One way to sign in: OIDC (Google, generic) or plain OAuth 2 (GitHub, Discord). */
export interface AuthProvider {
  id: ProviderId;
  /** Shown on the sign-in button. */
  name: string;
  authorizationUrl(p: {
    redirectUri: string;
    state: string;
    nonce: string;
    /** S256 PKCE challenge. */
    codeChallenge: string;
  }): Promise<string>;
  /** Exchanges the code in `callbackUrl` and returns the verified identity; throws on any failure. */
  exchange(p: {
    callbackUrl: URL;
    redirectUri: string;
    state: string;
    nonce: string;
    codeVerifier: string;
  }): Promise<OidcIdentity>;
}

export type AuthConfig = {
  /** Public origin (and optional path prefix) of this instance, e.g. https://songs.example.com */
  baseUrl: string;
  /** At least one. Routes are /auth/login/:id and /auth/callback/:id. */
  providers: AuthProvider[];
  /** Defaults to env SONGBOOK_SESSION_SECRET. Required, at least 32 characters. */
  sessionSecret?: string;
  /** Defaults to env SONGBOOK_SETUP_TOKEN. When empty, the admin claim is disabled. */
  setupToken?: string;
  now?: () => number;
};

export const SESSION_COOKIE = "songbook_session";
const FLOW_COOKIE = "songbook_oidc";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const FLOW_TTL_MS = 10 * 60 * 1000;

/**
 * `uid` + `iid`: a full session, valid only while identities row `iid` still belongs to `uid`
 * (unlinking a sign-in method ends the sessions made with it; cookies without `iid`, from
 * before this check, are refused and just need one new sign-in). `idn` + `iat`: a pending session.
 */
type SessionPayload = { exp: number; iat?: number; uid?: string; iid?: string; idn?: OidcIdentity };
type FlowPayload = {
  exp: number;
  provider: string;
  /** "link" attaches the identity to user `uid`; anything else is a sign-in. */
  intent?: "login" | "link";
  uid?: string;
  state: string;
  nonce: string;
  verifier: string;
};
type Session = { user: User } | { pending: OidcIdentity };

type AuthContext = { users: UserStore; now: () => number };

declare module "fastify" {
  interface FastifyInstance {
    songbookAuth: AuthContext;
  }
  interface FastifyRequest {
    user: User | null;
  }
}

const STATUS: Record<UserStoreErrorCode, number> = {
  invalid_token: 403,
  forbidden: 403,
  already_claimed: 409,
  already_registered: 409,
  invalid_invite: 404,
  not_found: 404,
  unknown_role: 400,
  invalid_role: 400,
  identity_taken: 409,
  last_identity: 409,
};

const random = () => randomBytes(32).toString("base64url");
const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

function readSigned<T extends { exp: number }>(request: FastifyRequest, name: string, now: number): T | null {
  const raw = request.cookies[name];
  if (!raw) return null;
  const { valid, value } = request.unsignCookie(raw);
  if (!valid || value === null) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as T;
    return typeof parsed.exp === "number" && parsed.exp > now ? parsed : null;
  } catch {
    return null;
  }
}

function resolveSession(request: FastifyRequest): Session | null {
  const { users, now } = request.server.songbookAuth;
  const payload = readSigned<SessionPayload>(request, SESSION_COOKIE, now());
  if (!payload) return null;
  if (payload.uid) {
    if (!payload.iid || !users.ownsIdentity(payload.uid, payload.iid)) return null;
    const user = users.get(payload.uid);
    return user ? { user } : null;
  }
  if (payload.idn) {
    const row = users.identityRow(payload.idn.issuer, payload.idn.subject);
    if (!row) return { pending: payload.idn };
    // The identity belongs to a user now. Only a pending cookie issued after that point may become a
    // full session; one issued earlier must not gain access to an account linked later.
    if (typeof payload.iat !== "number" || row.createdAt > payload.iat) return null;
    const user = users.get(row.userId);
    return user ? { user } : null;
  }
  return null;
}

/** preHandler: 401 unless the request carries a full (non-pending) user session. */
export async function requireUser(request: FastifyRequest, reply: FastifyReply) {
  const session = resolveSession(request);
  if (!session || !("user" in session)) return reply.code(401).send({ error: "unauthorized" });
  request.user = session.user;
}

/** preHandler: 401 without a user session, 403 for a non-admin. */
export async function requireAdmin(request: FastifyRequest, reply: FastifyReply) {
  const session = resolveSession(request);
  if (!session || !("user" in session)) return reply.code(401).send({ error: "unauthorized" });
  if (!session.user.isAdmin) return reply.code(403).send({ error: "forbidden" });
  request.user = session.user;
}

export function registerAuthRoutes(app: FastifyInstance, users: UserStore, cfg: AuthConfig): void {
  const secret = cfg.sessionSecret ?? process.env.SONGBOOK_SESSION_SECRET ?? "";
  if (secret.length < 32) {
    throw new Error("SONGBOOK_SESSION_SECRET must be set to at least 32 characters");
  }
  const setupToken = cfg.setupToken ?? process.env.SONGBOOK_SETUP_TOKEN ?? "";
  if (setupToken && setupToken.length < 32) {
    throw new Error("SONGBOOK_SETUP_TOKEN must be at least 32 characters (or unset to disable setup)");
  }
  const now = cfg.now ?? Date.now;
  const base = cfg.baseUrl.replace(/\/+$/, "");
  if (cfg.providers.length === 0) throw new Error("at least one sign-in provider is required");
  const byId = new Map(cfg.providers.map((p) => [p.id, p]));
  // Existing deployments registered <base>/auth/callback with their OIDC provider; it keeps
  // working while the generic OIDC provider is the only one configured.
  const legacy = cfg.providers.length === 1 && cfg.providers[0]!.id === "oidc";
  const redirectUriFor = (id: string) => `${base}/auth/callback${legacy ? "" : `/${id}`}`;
  const secure = new URL(base).protocol === "https:";
  const cookieOpts = { httpOnly: true, sameSite: "lax", secure, signed: true } as const;

  const publicProviders = cfg.providers.map(({ id, name }) => ({ id, name }));

  app.register(fastifyCookie, { secret });
  app.decorate("songbookAuth", { users, now });
  app.decorateRequest("user", null);

  const startSession = (reply: FastifyReply, s: { uid: string; identity: OidcIdentity } | { idn: OidcIdentity }) => {
    let body: Record<string, unknown>;
    if ("idn" in s) body = { idn: s.idn, iat: now() };
    else {
      const row = users.identityRow(s.identity.issuer, s.identity.subject);
      if (!row || row.userId !== s.uid) throw new Error("identity does not belong to the user");
      body = { uid: s.uid, iid: row.id };
    }
    return reply.setCookie(SESSION_COOKIE, encode({ ...body, exp: now() + SESSION_TTL_MS }), {
      ...cookieOpts,
      path: "/",
      maxAge: SESSION_TTL_MS / 1000,
    });
  };

  /** State-changing requests that do not ride on JSON bodies must come from this origin. */
  const baseOrigin = new URL(base).origin;
  const sameOrigin = (request: FastifyRequest, reply: FastifyReply): boolean => {
    if (request.headers.origin === baseOrigin) return true;
    reply.code(403).send({ error: "forbidden origin" });
    return false;
  };

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof UserStoreError) return reply.code(STATUS[err.code]).send({ error: err.message });
    throw err;
  };

  // At most 5 failed setup/invite attempts per OIDC identity per 15 minutes.
  const limiter = new AttemptLimiter(5, 15 * 60 * 1000, now);
  const limited = <T>(
    kind: string,
    identity: OidcIdentity,
    countsAsFailure: UserStoreErrorCode,
    reply: FastifyReply,
    attempt: () => T,
  ) => {
    const key = JSON.stringify([kind, identity.issuer, identity.subject]);
    const waitMs = limiter.retryAfterMs(key);
    if (waitMs > 0) {
      return reply
        .code(429)
        .header("retry-after", String(Math.ceil(waitMs / 1000)))
        .send({ error: "too many attempts" });
    }
    try {
      const result = attempt();
      limiter.reset(key);
      return result;
    } catch (err) {
      if (err instanceof UserStoreError && err.code === countsAsFailure) limiter.fail(key);
      return fail(reply, err);
    }
  };

  const pendingOnly = (request: FastifyRequest, reply: FastifyReply): OidcIdentity | null => {
    const session = resolveSession(request);
    if (!session) {
      reply.code(401).send({ error: "unauthorized" });
      return null;
    }
    if ("user" in session) {
      reply.code(409).send({ error: "already registered" });
      return null;
    }
    return session.pending;
  };

  /** Sets the flow cookie and returns the provider's authorization URL. */
  const startFlow = async (provider: AuthProvider, reply: FastifyReply, linkUid?: string): Promise<string> => {
    const flow: FlowPayload = {
      exp: now() + FLOW_TTL_MS,
      provider: provider.id,
      ...(linkUid ? { intent: "link" as const, uid: linkUid } : {}),
      state: random(),
      nonce: random(),
      verifier: random(),
    };
    const codeChallenge = createHash("sha256").update(flow.verifier).digest("base64url");
    const url = await provider.authorizationUrl({
      redirectUri: redirectUriFor(provider.id),
      state: flow.state,
      nonce: flow.nonce,
      codeChallenge,
    });
    reply.setCookie(FLOW_COOKIE, encode(flow), { ...cookieOpts, path: "/auth", maxAge: FLOW_TTL_MS / 1000 });
    return url;
  };

  const login = async (provider: AuthProvider | undefined, reply: FastifyReply) => {
    if (!provider) return reply.code(404).send({ error: "unknown sign-in provider" });
    return reply.redirect(await startFlow(provider, reply));
  };

  const callback = async (provider: AuthProvider | undefined, request: FastifyRequest, reply: FastifyReply) => {
    if (!provider) return reply.code(404).send({ error: "unknown sign-in provider" });
    const flow = readSigned<FlowPayload>(request, FLOW_COOKIE, now());
    reply.clearCookie(FLOW_COOKIE, { path: "/auth" });
    const query = request.query as Record<string, string | undefined>;
    // The flow cookie is bound to the provider that started it.
    if (!flow || flow.provider !== provider.id || query.state !== flow.state) {
      return reply.code(400).send({ error: "invalid login state" });
    }

    const redirectUri = redirectUriFor(provider.id);
    const callbackUrl = new URL(redirectUri);
    callbackUrl.search = new URL(request.url, "http://callback").search;
    const linking = flow.intent === "link";
    const account = (result: string) => reply.redirect(`${base}/account?link=${result}`);
    let identity: OidcIdentity;
    try {
      identity = await provider.exchange({
        callbackUrl,
        redirectUri,
        state: flow.state,
        nonce: flow.nonce,
        codeVerifier: flow.verifier,
      });
    } catch (err) {
      request.log.warn({ err, provider: provider.id }, "sign-in exchange failed");
      return linking ? account("failed") : reply.code(401).send({ error: "Sign-in failed" });
    }
    identity = { ...identity, provider: provider.id };
    if (linking) {
      // Never starts a session: only attaches to the user who started the flow, if still signed in as them.
      const session = resolveSession(request);
      if (!session || !("user" in session) || session.user.id !== flow.uid) return account("session");
      try {
        users.linkIdentity(session.user.id, identity);
      } catch (err) {
        if (err instanceof UserStoreError && err.code === "identity_taken") return account("taken");
        request.log.warn({ err, provider: provider.id }, "linking failed");
        return account("failed");
      }
      return account("ok");
    }
    const user = users.byIdentity(identity.issuer, identity.subject);
    startSession(reply, user ? { uid: user.id, identity } : { idn: identity });
    return reply.redirect(`${base}/`);
  };

  app.get<{ Params: { provider: string } }>("/auth/login/:provider", (request, reply) =>
    login(byId.get(request.params.provider as ProviderId), reply),
  );
  app.get<{ Params: { provider: string } }>("/auth/callback/:provider", (request, reply) =>
    callback(byId.get(request.params.provider as ProviderId), request, reply),
  );
  // Same-origin POST (not a navigation an other site can trigger); answers the provider URL for the
  // page to navigate to, so no form redirect has to satisfy the CSP's form-action.
  app.post<{ Params: { provider: string } }>("/auth/link/:provider", async (request, reply) => {
    if (!sameOrigin(request, reply)) return reply;
    const session = resolveSession(request);
    if (!session || !("user" in session)) return reply.code(401).send({ error: "unauthorized" });
    const provider = byId.get(request.params.provider as ProviderId);
    if (!provider) return reply.code(404).send({ error: "unknown sign-in provider" });
    return { url: await startFlow(provider, reply, session.user.id) };
  });
  if (legacy) {
    app.get("/auth/login", (_request, reply) => login(cfg.providers[0], reply));
    app.get("/auth/callback", (request, reply) => callback(cfg.providers[0], request, reply));
  }

  app.post("/auth/logout", async (request, reply) => {
    if (!sameOrigin(request, reply)) return reply;
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return reply.code(204).send();
  });

  app.get("/api/me", async (request, reply) => {
    const session = resolveSession(request);
    // Signed-out visitors get the sign-in options along with the 401.
    if (!session) {
      return reply.code(401).send({ error: "unauthorized", providers: publicProviders });
    }
    return "user" in session
      ? { user: session.user, identities: users.identities(session.user.id), providers: publicProviders }
      : { pending: { name: session.pending.name } };
  });

  app.delete<{ Params: { id: string } }>("/api/me/identities/:id", { preHandler: requireUser }, async (request, reply) => {
    try {
      users.unlinkIdentity(request.user!.id, request.params.id);
      return reply.code(204).send();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Body: { token: string } }>(
    "/api/setup",
    {
      schema: {
        body: {
          type: "object",
          required: ["token"],
          properties: { token: { type: "string", maxLength: 1024 } },
        },
      },
    },
    async (request, reply) => {
      const pending = pendingOnly(request, reply);
      if (!pending) return reply;
      return limited("setup", pending, "invalid_token", reply, () => {
        const user = users.claimAdmin(request.body.token, setupToken, pending);
        startSession(reply, { uid: user.id, identity: pending });
        return { user };
      });
    },
  );

  app.post<{ Params: { code: string } }>("/api/invites/:code/accept", async (request, reply) => {
    const pending = pendingOnly(request, reply);
    if (!pending) return reply;
    return limited("invite", pending, "invalid_invite", reply, () => {
      const user = users.acceptInvite(request.params.code, pending);
      startSession(reply, { uid: user.id, identity: pending });
      return { user };
    });
  });

  app.get("/api/users", { preHandler: requireAdmin }, async () => ({ users: users.list() }));

  app.get("/api/roles", { preHandler: requireAdmin }, async () => ({ roles: users.listRoles() }));

  app.post<{ Body: { name: string } }>(
    "/api/roles",
    {
      preHandler: requireAdmin,
      schema: {
        body: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
      },
    },
    async (request, reply) => {
      try {
        users.defineRole(request.user!, request.body.name);
        return reply.code(201).send({ roles: users.listRoles() });
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  app.put<{ Params: { id: string }; Body: { roles: string[] } }>(
    "/api/users/:id/roles",
    {
      preHandler: requireAdmin,
      schema: {
        body: {
          type: "object",
          required: ["roles"],
          properties: { roles: { type: "array", items: { type: "string" }, maxItems: 100 } },
        },
      },
    },
    async (request, reply) => {
      try {
        users.setRoles(request.user!, request.params.id, request.body.roles);
        return { user: users.get(request.params.id) };
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  app.post("/api/invites", { preHandler: requireAdmin }, async (request, reply) => {
    try {
      const code = users.createInvite(request.user!);
      return { code, url: `${base}/invite/${code}` };
    } catch (err) {
      return fail(reply, err);
    }
  });
}
