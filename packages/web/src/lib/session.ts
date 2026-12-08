// Sign-in state and the first-run flows a pending session (signed in with OIDC, not yet a
// member) needs: claiming admin with the setup token, or accepting an invite link.
import type { User } from "./api";

/** A configured way to sign in (the server's /api/me lists them for signed-out visitors). */
export type Provider = { id: string; name: string };

export const loginPath = (providerId: string): string => `/auth/login/${encodeURIComponent(providerId)}`;

export type MeState =
  | { kind: "user"; user: User }
  | { kind: "pending"; name: string }
  | { kind: "signedOut"; providers: Provider[] }
  | { kind: "offline" }
  | { kind: "error" };

export async function fetchMe(f: typeof fetch = fetch): Promise<MeState> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { kind: "offline" };
  let res: Response;
  try {
    res = await f("/api/me", { credentials: "same-origin" });
  } catch {
    return { kind: "offline" };
  }
  if (res.status === 401) return { kind: "signedOut", providers: await providersFrom(res) };
  if (!res.ok) return { kind: "error" };
  try {
    const body = (await res.json()) as { user?: User; pending?: { name?: unknown } };
    if (body.user) return { kind: "user", user: body.user };
    if (body.pending) return { kind: "pending", name: typeof body.pending.name === "string" ? body.pending.name : "" };
  } catch {
    // fall through
  }
  return { kind: "error" };
}

async function providersFrom(res: Response): Promise<Provider[]> {
  try {
    const list = ((await res.json()) as { providers?: unknown }).providers;
    if (!Array.isArray(list)) return [];
    return list.flatMap((p: { id?: unknown; name?: unknown }) =>
      p && typeof p.id === "string" && typeof p.name === "string" ? [{ id: p.id, name: p.name }] : [],
    );
  } catch {
    return [];
  }
}

export type Screen = "app" | "login" | "finishSignIn";

/**
 * Pending sessions finish sign-in (no sync: it would only 401). Signed-out visitors go to
 * the login unless there is a cached library to read; an invite link always signs in.
 */
export function decideScreen(me: MeState, ctx: { hasCache: boolean; onInvite: boolean }): Screen {
  if (me.kind === "pending") return "finishSignIn";
  if (me.kind === "signedOut") return ctx.hasCache && !ctx.onInvite ? "app" : "login";
  return "app";
}

export type ClaimError =
  | { error: "invalid_token" | "already_claimed" | "invalid_invite" | "already_registered" | "unauthorized" | "offline" | "error" }
  | { error: "rate_limited"; retryAfterSec: number };
export type ClaimResult = { ok: true } | ({ ok: false } & ClaimError);

async function post(url: string, body: unknown, f: typeof fetch): Promise<Response | null> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
  try {
    return await f(url, {
      method: "POST",
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return null;
  }
}

async function errorMessage(res: Response): Promise<string> {
  try {
    return String(((await res.json()) as { error?: unknown }).error ?? "");
  } catch {
    return "";
  }
}

async function common(res: Response | null): Promise<ClaimResult | null> {
  if (!res) return { ok: false, error: "offline" };
  if (res.ok) return { ok: true };
  if (res.status === 401) return { ok: false, error: "unauthorized" };
  if (res.status === 429) {
    return { ok: false, error: "rate_limited", retryAfterSec: Math.max(1, Number(res.headers.get("retry-after")) || 60) };
  }
  return null;
}

/** POST /api/setup. The token goes in the JSON body only, never in a URL. */
export async function claimAdmin(token: string, f: typeof fetch = fetch): Promise<ClaimResult> {
  const res = await post("/api/setup", { token }, f);
  const r = await common(res);
  if (r) return r;
  if (res!.status === 403) return { ok: false, error: "invalid_token" };
  if (res!.status === 409) {
    return { ok: false, error: (await errorMessage(res!)) === "already registered" ? "already_registered" : "already_claimed" };
  }
  return { ok: false, error: "error" };
}

export async function acceptInvite(code: string, f: typeof fetch = fetch): Promise<ClaimResult> {
  const res = await post(`/api/invites/${encodeURIComponent(code)}/accept`, undefined, f);
  const r = await common(res);
  if (r) return r;
  if (res!.status === 404) return { ok: false, error: "invalid_invite" };
  if (res!.status === 409) return { ok: false, error: "already_registered" };
  return { ok: false, error: "error" };
}

export function claimErrorText(e: ClaimError): string {
  switch (e.error) {
    case "invalid_token":
      return "That setup token is not correct.";
    case "already_claimed":
      return "This songbook already has an admin. Ask them for an invite link.";
    case "invalid_invite":
      return "This invite link is invalid, already used or expired. Ask for a new one.";
    case "already_registered":
      return "You are already a member.";
    case "unauthorized":
      return "Your sign-in has expired. Sign in again.";
    case "offline":
      return "Needs a connection.";
    case "rate_limited": {
      const min = Math.ceil(e.retryAfterSec / 60);
      return `Too many attempts. Try again in ${min} minute${min === 1 ? "" : "s"}.`;
    }
    default:
      return "Something went wrong.";
  }
}

// The invite code is kept in sessionStorage across the OIDC round trip (the callback
// always lands on /), and used once the session is pending.
export type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const INVITE_KEY = "songbook.invite";

export function inviteCodeFromPath(pathname: string): string | null {
  const m = /^\/invite\/([^/]+)\/?$/.exec(pathname);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

export const rememberInviteCode = (s: KeyValueStore, code: string) => s.setItem(INVITE_KEY, code);
export const peekInviteCode = (s: KeyValueStore): string | null => s.getItem(INVITE_KEY);
export const forgetInviteCode = (s: KeyValueStore) => s.removeItem(INVITE_KEY);

export type LinkedIdentity = { id: string; provider: string; name: string };
export type Account = { identities: LinkedIdentity[]; providers: Provider[] };

/** The signed-in user's sign-in methods, or null when they cannot be loaded. */
export async function fetchAccount(f: typeof fetch = fetch): Promise<Account | null> {
  try {
    const res = await f("/api/me", { credentials: "same-origin" });
    if (!res.ok) return null;
    const body = (await res.json()) as { identities?: unknown; providers?: unknown };
    if (!Array.isArray(body.identities) || !Array.isArray(body.providers)) return null;
    return { identities: body.identities as LinkedIdentity[], providers: body.providers as Provider[] };
  } catch {
    return null;
  }
}

export async function unlinkIdentity(id: string, f: typeof fetch = fetch): Promise<"ok" | "last" | "error"> {
  try {
    const res = await f(`/api/me/identities/${encodeURIComponent(id)}`, { method: "DELETE", credentials: "same-origin" });
    if (res.ok) return "ok";
    return res.status === 409 ? "last" : "error";
  } catch {
    return "error";
  }
}

/** Starts linking `providerId`: a same-origin POST that answers the provider URL to navigate to. */
export async function startLink(providerId: string, f: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await f(`/auth/link/${encodeURIComponent(providerId)}`, { method: "POST", credentials: "same-origin" });
    if (!res.ok) return null;
    const url = ((await res.json()) as { url?: unknown }).url;
    return typeof url === "string" ? url : null;
  } catch {
    return null;
  }
}

/** Outcome of a link attempt, from the `?link=` code the callback redirects with. */
export function linkMessage(code: string | null): { ok: boolean; text: string } | null {
  switch (code) {
    case "ok":
      return { ok: true, text: "Sign-in method linked." };
    case "taken":
      return { ok: false, text: "That account is already linked to a different account." };
    case "session":
      return { ok: false, text: "Your session changed while linking. Try again." };
    case "failed":
      return { ok: false, text: "Linking failed. Try again." };
    default:
      return null;
  }
}

/** Ends the session (the cookie is cleared server-side). */
export async function signOut(f: typeof fetch = fetch): Promise<void> {
  try {
    await f("/auth/logout", { method: "POST", credentials: "same-origin" });
  } catch {
    // offline: the caller reloads anyway
  }
}
