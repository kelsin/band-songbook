import * as client from "openid-client";
import type { OidcProvider } from "./auth";

export type OidcClientConfig = { issuerUrl: string; clientId: string; clientSecret: string };

/**
 * `OidcProvider` backed by `openid-client` (authorization code flow, PKCE S256,
 * state and nonce checked, ID token required). Discovery runs lazily on first
 * use and is retried after a failure.
 */
export function openIdProvider(cfg: OidcClientConfig): OidcProvider {
  let config: Promise<client.Configuration> | undefined;
  const discover = () =>
    (config ??= client.discovery(new URL(cfg.issuerUrl), cfg.clientId, cfg.clientSecret).catch((err) => {
      config = undefined;
      throw err;
    }));

  return {
    async authorizationUrl({ redirectUri, state, nonce, codeChallenge }) {
      return client
        .buildAuthorizationUrl(await discover(), {
          redirect_uri: redirectUri,
          scope: "openid profile email",
          state,
          nonce,
          code_challenge: codeChallenge,
          code_challenge_method: "S256",
        })
        .toString();
    },

    async exchange({ callbackUrl, redirectUri, state, nonce, codeVerifier }) {
      const tokens = await client.authorizationCodeGrant(
        await discover(),
        callbackUrl,
        { pkceCodeVerifier: codeVerifier, expectedState: state, expectedNonce: nonce, idTokenExpected: true },
        { redirect_uri: redirectUri },
      );
      const claims = tokens.claims();
      if (!claims) throw new Error("no ID token claims");
      const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
      const name = str(claims.name) ?? str(claims.preferred_username) ?? str(claims.email) ?? claims.sub;
      return { issuer: claims.iss, subject: claims.sub, name };
    },
  };
}
