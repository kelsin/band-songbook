import path from "node:path";
import { fileURLToPath } from "node:url";

export type ServerEnv = {
  baseUrl: string;
  dataDir: string;
  webDir: string;
  providers: ProvidersEnv;
  /** Set when renders go to the isolated renderer service; null renders in-process (strict mode). */
  renderer: RendererEnv | null;
};

export type ClientCreds = { clientId: string; clientSecret: string };
/** Each sign-in provider is optional; at least one is configured. */
export type ProvidersEnv = {
  github?: ClientCreds;
  discord?: ClientCreds;
  google?: ClientCreds;
  oidc?: ClientCreds & { issuerUrl: string };
};

/** Reads SONGBOOK_{GITHUB,DISCORD,GOOGLE}_CLIENT_{ID,SECRET} and SONGBOOK_OIDC_{ISSUER,CLIENT_ID,CLIENT_SECRET}. */
export function providersFromEnv(env: NodeJS.ProcessEnv = process.env): ProvidersEnv {
  const group = (names: string[]): string[] | undefined => {
    const values = names.map((n) => env[n]?.trim() ?? "");
    if (values.every((v) => !v)) return undefined;
    const unset = names.filter((_, i) => !values[i]);
    if (unset.length) throw new Error(`incomplete sign-in provider settings: also set ${unset.join(", ")}`);
    return values;
  };
  const pair = (prefix: string): ClientCreds | undefined => {
    const v = group([`${prefix}_CLIENT_ID`, `${prefix}_CLIENT_SECRET`]);
    return v && { clientId: v[0]!, clientSecret: v[1]! };
  };
  const providers: ProvidersEnv = {};
  const github = pair("SONGBOOK_GITHUB");
  if (github) providers.github = github;
  const discord = pair("SONGBOOK_DISCORD");
  if (discord) providers.discord = discord;
  const google = pair("SONGBOOK_GOOGLE");
  if (google) providers.google = google;
  const o = group(["SONGBOOK_OIDC_ISSUER", "SONGBOOK_OIDC_CLIENT_ID", "SONGBOOK_OIDC_CLIENT_SECRET"]);
  if (o) providers.oidc = { issuerUrl: o[0]!, clientId: o[1]!, clientSecret: o[2]! };
  if (Object.keys(providers).length === 0) {
    throw new Error(
      "no sign-in provider configured: set the CLIENT_ID and CLIENT_SECRET of at least one of SONGBOOK_GITHUB_*, SONGBOOK_DISCORD_*, SONGBOOK_GOOGLE_*, or SONGBOOK_OIDC_ISSUER/_CLIENT_ID/_CLIENT_SECRET",
    );
  }
  return providers;
}

export type RendererEnv = { url: string; token: string | null };

/** SONGBOOK_RENDERER_URL (+ optional SONGBOOK_RENDERER_TOKEN), or null when unset. */
export function rendererFromEnv(env: NodeJS.ProcessEnv = process.env): RendererEnv | null {
  const raw = env.SONGBOOK_RENDERER_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("SONGBOOK_RENDERER_URL must be an http(s) URL");
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error("SONGBOOK_RENDERER_URL must be an http(s) URL");
  return { url: url.href.replace(/\/$/, ""), token: env.SONGBOOK_RENDERER_TOKEN?.trim() || null };
}

/** Built PWA when running from the repository (the Docker image sets SONGBOOK_WEB_DIR). */
const DEFAULT_WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/build");

/**
 * Reads the server settings from the environment. SONGBOOK_SESSION_SECRET and
 * SONGBOOK_SETUP_TOKEN are read and checked by the auth module; LILYPOND_* by lilypond.ts.
 */
export function loadEnv(env: NodeJS.ProcessEnv = process.env): ServerEnv {
  const missing: string[] = [];
  const req = (name: string) => {
    const v = env[name]?.trim();
    if (!v) missing.push(name);
    return v ?? "";
  };
  const baseUrl = req("SONGBOOK_BASE_URL");
  if (missing.length) throw new Error(`missing required environment variables: ${missing.join(", ")}`);
  const url = new URL(baseUrl);
  if (!/^https?:$/.test(url.protocol)) throw new Error("SONGBOOK_BASE_URL must be an http(s) URL");
  // The PWA (service worker, absolute /api and /auth paths) only works at the root of a host.
  if (url.pathname !== "/") throw new Error("SONGBOOK_BASE_URL must not contain a path (serve the app at the root of a host)");
  return {
    baseUrl,
    dataDir: env.SONGBOOK_DATA_DIR?.trim() || "/data",
    webDir: env.SONGBOOK_WEB_DIR?.trim() || DEFAULT_WEB_DIR,
    providers: providersFromEnv(env),
    renderer: rendererFromEnv(env),
  };
}
