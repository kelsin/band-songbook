# Band Songbook

A self-hostable songbook for bands. Songs are written in a plain text format with embedded LilyPond for notation, and the app is an offline-first PWA.

Packages: `@songbook/format` (parser), `@songbook/server`, `@songbook/web`.

## Self-hosting

One Docker image holds the Node server, the built PWA (served from the same origin) and LilyPond 2.24. It listens on port 3000 and keeps all data (song files, renders, SQLite database) in the `/data` volume.

```sh
cp docker-compose.example.yml docker-compose.yml
# create .env with the variables below, then:
docker compose up -d --build
```

The image's `HEALTHCHECK` uses `--start-interval`, which needs Docker Engine 25 or later.

Put a TLS-terminating reverse proxy in front of it and set `SONGBOOK_BASE_URL` to the public https URL. Session cookies are marked `Secure` when that URL is https.

Serve the app at the root of a host (e.g. `https://songs.example.com`), not under a sub-path such as `https://example.com/songs`: the PWA and its service worker use absolute paths. The server refuses to start if `SONGBOOK_BASE_URL` contains a path.

On startup the server reindexes the song files in `/data/songs` and renders, in the background, every song that has no stored render.

### Environment variables

| Variable | Required | Meaning |
| --- | --- | --- |
| `SONGBOOK_BASE_URL` | yes | Public URL of this instance, e.g. `https://songs.example.com`. The OIDC redirect URI is `<base>/auth/callback`. |
| `SONGBOOK_SESSION_SECRET` | yes | At least 32 characters. Signs the session cookies; changing it signs everyone out. |
| `SONGBOOK_SETUP_TOKEN` | first run | At least 32 characters. The first person to sign in and enter it on the "Finish signing in" screen becomes the admin. Others join through invite links (Admin page). Remove it once the admin exists (unset disables the claim). |
| `SONGBOOK_OIDC_ISSUER` | yes | OIDC issuer URL (discovery is read from `<issuer>/.well-known/openid-configuration`). Must be https. |
| `SONGBOOK_OIDC_CLIENT_ID` | yes | OIDC client id. |
| `SONGBOOK_OIDC_CLIENT_SECRET` | yes | OIDC client secret. |
| `LILYPOND_CONCURRENCY` | no | LilyPond renders run at once (default 2). |
| `LILYPOND_REQUIRE_LIMITS` | set in image | `1` (exactly) makes LilyPond refuse to run without `prlimit` memory limits, and the server refuses to start if `prlimit` is missing. Keep it. |
| `SONGBOOK_DATA_DIR` | set in image | `/data`. |
| `SONGBOOK_WEB_DIR` | set in image | Built PWA, `/app/web`. |

Generate secrets with e.g. `openssl rand -hex 32`.

### Sign-in

Sign-in is generic OpenID Connect (authorization code flow with PKCE, scopes `openid profile email`). Any OIDC provider works: Google, Microsoft, Keycloak, Authentik, Authelia, Dex and so on. Register `<SONGBOOK_BASE_URL>/auth/callback` as the redirect URI.

GitHub and Discord are OAuth 2 only (no OIDC ID tokens), so they do not work directly. Put an OIDC-capable broker in front of them (for example Dex or Keycloak with a GitHub/Discord connector), or wait for a future adapter.

### Isolation

LilyPond runs on text that any member can write. Besides the source allowlist, timeouts and `prlimit` memory/file-size limits in the server, run the container locked down, as `docker-compose.example.yml` does:

- non-root user (`node`, uid 1000; the image already runs as it),
- `read_only: true` root filesystem, with `/data` as the only writable volume and a `noexec,nosuid,nodev` tmpfs on `/tmp` for LilyPond's scratch files,
- `cap_drop: [ALL]` and `security_opt: [no-new-privileges:true]`,
- `mem_limit` and `pids_limit`.

The container needs no network access beyond serving HTTP and reaching the OIDC provider (discovery, token and key endpoints). If your platform lets you restrict egress, allow only the provider.

The server sends `Content-Security-Policy: default-src 'self'; script-src 'self' 'sha256-…'; style-src 'self'; style-src-attr 'unsafe-inline'; frame-src 'none'; frame-ancestors 'none'; img-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'` (the hash is SvelteKit's inline bootstrap script, computed at startup; style attributes are allowed because SvelteKit's route announcer uses one), plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`.

### Backups

Back up the `/data` volume. Song files under `/data/songs` are the source of truth; `/data/songbook.db` holds users, roles, playlists and set lists; renders can be regenerated.

### Limits to know about

- **Roles are a view filter, not access control.** Every member can read every section of every song; roles only choose what is shown by default.
- **Every client downloads every song** (text and renders) for offline use. The design targets a few hundred songs.
- **One library per instance.** Run another instance for another band.
- **Offline editing is not supported.** Reading works offline after a sync; editing, creating and archiving need a connection.

## Development

```sh
pnpm install
pnpm test                                   # unit tests (LilyPond tests skip without LilyPond)
packages/server/scripts/test-in-docker.sh   # LilyPond renderer tests in a Linux container
pnpm e2e                                    # build the image, run it, Playwright smoke test
```

`pnpm e2e` needs Docker and `openssl`; it starts a throwaway OIDC stub (`e2e/oidc-stub.mjs`) on port 9443 and the container on port 3000, and downloads Playwright's Chromium on first run.
