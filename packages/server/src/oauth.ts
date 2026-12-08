/**
 * Plain OAuth 2 authorization-code sign-in for GitHub and Discord (neither issues OIDC ID
 * tokens). State and a PKCE S256 challenge are sent; the identity is the provider's numeric
 * account id (never the mutable username or email). All requests go to fixed hosts, never
 * follow redirects, time out and cap the response size. Errors carry no codes, secrets or tokens.
 */
import type { AuthProvider } from "./auth";

export type Endpoints = { authorizeUrl: string; tokenUrl: string; userUrl: string };
export type OAuthOptions = {
  /** Tests only: replaces the fixed provider endpoints. */
  endpoints?: Endpoints;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  maxBytes?: number;
};
type Creds = { clientId: string; clientSecret: string };

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 64 * 1024;
const USER_AGENT = "songbook";

async function readJson(res: Response, maxBytes: number): Promise<unknown> {
  if (!res.ok) throw new Error(`provider answered ${res.status}`);
  const declared = Number(res.headers.get("content-length"));
  if (declared > maxBytes) throw new Error("provider response too large");
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (res.body) {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new Error("provider response too large");
      chunks.push(chunk);
    }
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("provider response is not JSON");
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** A numeric (safe, non-negative integer) or non-empty string account id, as a string. */
function accountId(v: unknown): string {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return String(v);
  if (typeof v === "string" && v.trim() && v.length <= 64) return v;
  throw new Error("provider returned no valid account id");
}

type Spec = {
  id: "github" | "discord";
  name: string;
  scope: string;
  endpoints: Endpoints;
  /** Display name from the user object. */
  displayName: (user: Record<string, unknown>) => string | undefined;
  userHeaders: Record<string, string>;
};

function oauth2Provider(spec: Spec, creds: Creds, opts: OAuthOptions): AuthProvider {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? MAX_BYTES;
  const { endpoints } = spec;

  const request = async (url: string, init: RequestInit) =>
    readJson(await doFetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) }), maxBytes);

  return {
    id: spec.id,
    name: spec.name,

    async authorizationUrl({ redirectUri, state, codeChallenge }) {
      const url = new URL(endpoints.authorizeUrl);
      url.search = new URLSearchParams({
        client_id: creds.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: spec.scope,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      }).toString();
      return url.toString();
    },

    async exchange({ callbackUrl, redirectUri, state, codeVerifier }) {
      const code = callbackUrl.searchParams.get("code");
      if (!code || callbackUrl.searchParams.get("state") !== state) throw new Error("callback has no code or a wrong state");

      const token = await request(endpoints.tokenUrl, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": USER_AGENT },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
          code_verifier: codeVerifier,
        }).toString(),
      });
      // GitHub reports a bad code as 200 with an `error` field, so look for the token itself.
      const accessToken = isObject(token) ? text(token.access_token) : undefined;
      if (!accessToken) throw new Error("token endpoint returned no access token");

      const user = await request(endpoints.userUrl, {
        headers: { accept: "application/json", authorization: `Bearer ${accessToken}`, "user-agent": USER_AGENT, ...spec.userHeaders },
      });
      if (!isObject(user)) throw new Error("user endpoint returned no object");
      const subject = accountId(user.id);
      return { issuer: spec.id, subject, name: spec.displayName(user) ?? subject };
    },
  };
}

export function githubProvider(creds: Creds, opts: OAuthOptions = {}): AuthProvider {
  return oauth2Provider(
    {
      id: "github",
      name: "GitHub",
      scope: "read:user",
      endpoints: opts.endpoints ?? {
        authorizeUrl: "https://github.com/login/oauth/authorize",
        tokenUrl: "https://github.com/login/oauth/access_token",
        userUrl: "https://api.github.com/user",
      },
      displayName: (u) => text(u.name) ?? text(u.login),
      userHeaders: { accept: "application/vnd.github+json" },
    },
    creds,
    opts,
  );
}

export function discordProvider(creds: Creds, opts: OAuthOptions = {}): AuthProvider {
  return oauth2Provider(
    {
      id: "discord",
      name: "Discord",
      scope: "identify",
      endpoints: opts.endpoints ?? {
        authorizeUrl: "https://discord.com/oauth2/authorize",
        tokenUrl: "https://discord.com/api/oauth2/token",
        userUrl: "https://discord.com/api/users/@me",
      },
      displayName: (u) => text(u.global_name) ?? text(u.username),
      userHeaders: {},
    },
    creds,
    opts,
  );
}
