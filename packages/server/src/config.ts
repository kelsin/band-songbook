import path from "node:path";
import { fileURLToPath } from "node:url";

export type ServerEnv = {
  baseUrl: string;
  dataDir: string;
  webDir: string;
  oidc: { issuerUrl: string; clientId: string; clientSecret: string };
};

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
  const oidc = {
    issuerUrl: req("SONGBOOK_OIDC_ISSUER"),
    clientId: req("SONGBOOK_OIDC_CLIENT_ID"),
    clientSecret: req("SONGBOOK_OIDC_CLIENT_SECRET"),
  };
  if (missing.length) throw new Error(`missing required environment variables: ${missing.join(", ")}`);
  if (!/^https?:$/.test(new URL(baseUrl).protocol)) throw new Error("SONGBOOK_BASE_URL must be an http(s) URL");
  return {
    baseUrl,
    dataDir: env.SONGBOOK_DATA_DIR?.trim() || "/data",
    webDir: env.SONGBOOK_WEB_DIR?.trim() || DEFAULT_WEB_DIR,
    oidc,
  };
}
