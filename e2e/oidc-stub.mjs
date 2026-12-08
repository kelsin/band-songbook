// Minimal OIDC provider for the e2e smoke test only: discovery, authorize (approves at once
// as the current identity), token (authorization code + PKCE S256), and JWKS. Never use
// elsewhere. POST /e2e/identity {"sub","name"} switches the identity for later logins.
//
// The server in the container reaches the stub at ISSUER (back channel: discovery, token,
// JWKS); the browser on the host reaches the authorize endpoint at BROWSER_BASE.
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";

const env = (name) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
};
const PORT = Number(env("STUB_PORT"));
const ISSUER = env("STUB_ISSUER");
const BROWSER_BASE = env("STUB_BROWSER_BASE");
const CLIENT_ID = env("STUB_CLIENT_ID");
const CLIENT_SECRET = env("STUB_CLIENT_SECRET");

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "e2e";
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, use: "sig", alg: "RS256" };
const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

/** code -> { redirectUri, nonce, challenge, identity } */
const codes = new Map();
let identity = { sub: "e2e-admin", name: "E2E Admin" };

function idToken(nonce, who) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "RS256", typ: "JWT", kid: KID });
  const body = b64({ iss: ISSUER, sub: who.sub, aud: CLIENT_ID, iat: now, exp: now + 300, nonce, name: who.name });
  const sig = crypto.sign("sha256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url");
  return `${head}.${body}.${sig}`;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

async function readBody(req) {
  let data = "";
  for await (const chunk of req) data += chunk;
  return new URLSearchParams(data);
}

function clientAuth(req, form) {
  const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? "");
  if (basic) {
    const [id, secret] = Buffer.from(basic[1], "base64").toString().split(":").map(decodeURIComponent);
    return id === CLIENT_ID && secret === CLIENT_SECRET;
  }
  return form.get("client_id") === CLIENT_ID && form.get("client_secret") === CLIENT_SECRET;
}

const server = https.createServer(
  { key: fs.readFileSync(env("STUB_TLS_KEY")), cert: fs.readFileSync(env("STUB_TLS_CERT")) },
  async (req, res) => {
    const url = new URL(req.url, "https://stub");
    console.log(req.method, url.pathname);
    if (req.method === "GET" && url.pathname === "/.well-known/openid-configuration") {
      return send(res, 200, {
        issuer: ISSUER,
        authorization_endpoint: `${BROWSER_BASE}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      });
    }
    if (req.method === "GET" && url.pathname === "/jwks") return send(res, 200, { keys: [jwk] });
    if (req.method === "GET" && url.pathname === "/authorize") {
      const q = url.searchParams;
      if (q.get("client_id") !== CLIENT_ID || q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256") {
        return send(res, 400, { error: "invalid_request" });
      }
      const code = crypto.randomBytes(16).toString("base64url");
      codes.set(code, {
        redirectUri: q.get("redirect_uri"),
        nonce: q.get("nonce"),
        challenge: q.get("code_challenge"),
        identity,
      });
      const back = new URL(q.get("redirect_uri"));
      back.searchParams.set("code", code);
      back.searchParams.set("state", q.get("state") ?? "");
      return send(res, 302, undefined, { location: back.toString() });
    }
    if (req.method === "POST" && url.pathname === "/token") {
      const form = await readBody(req);
      if (!clientAuth(req, form)) return send(res, 401, { error: "invalid_client" });
      const grant = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      const verifier = form.get("code_verifier") ?? "";
      const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
      if (
        form.get("grant_type") !== "authorization_code" ||
        !grant ||
        grant.redirectUri !== form.get("redirect_uri") ||
        grant.challenge !== challenge
      ) {
        return send(res, 400, { error: "invalid_grant" });
      }
      return send(res, 200, {
        access_token: crypto.randomBytes(16).toString("base64url"),
        token_type: "Bearer",
        expires_in: 300,
        id_token: idToken(grant.nonce, grant.identity),
      });
    }
    if (req.method === "POST" && url.pathname === "/e2e/identity") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { sub, name } = JSON.parse(body);
      identity = { sub: String(sub), name: String(name) };
      return send(res, 204);
    }
    send(res, 404, { error: "not_found" });
  },
);
server.listen(PORT, () => console.log(`oidc stub listening on ${PORT}, issuer ${ISSUER}`));
