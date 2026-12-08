# Band Songbook

A self-hostable songbook for bands. Songs are written in a plain text format with embedded LilyPond for notation, and the app is an offline-first PWA.

Packages: `@songbook/format` (parser), `@songbook/server`, `@songbook/web`.

Contributing: see [CONTRIBUTING.md](CONTRIBUTING.md) (Conventional Commits are required).

## Self-hosting

One Docker image holds the Node server, the built PWA (served from the same origin) and LilyPond 2.24. It runs as two containers from that image (the app and an isolated renderer, see Isolation). The app listens on port 3000 and keeps all data (song files, renders, SQLite database) in the `/data` volume.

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
| `SONGBOOK_BASE_URL` | yes | Public URL of this instance, e.g. `https://songs.example.com`. The redirect URIs to register are listed under "Sign-in". |
| `SONGBOOK_SESSION_SECRET` | yes | At least 32 characters. Signs the session cookies; changing it signs everyone out. |
| `SONGBOOK_SETUP_TOKEN` | first run | At least 32 characters. The first person to sign in and enter it on the "Finish signing in" screen becomes the admin. Others join through invite links (Admin page). **Unset it once the admin exists**: any GitHub, Discord or Google user can reach the claim screen, and the token is the only thing stopping them (unset disables the claim). |
| `SONGBOOK_GITHUB_CLIENT_ID`, `SONGBOOK_GITHUB_CLIENT_SECRET` | one provider | Enables "Sign in with GitHub". Set both or neither. |
| `SONGBOOK_DISCORD_CLIENT_ID`, `SONGBOOK_DISCORD_CLIENT_SECRET` | one provider | Enables "Sign in with Discord". Set both or neither. |
| `SONGBOOK_GOOGLE_CLIENT_ID`, `SONGBOOK_GOOGLE_CLIENT_SECRET` | one provider | Enables "Sign in with Google". Set both or neither. |
| `SONGBOOK_OIDC_ISSUER`, `SONGBOOK_OIDC_CLIENT_ID`, `SONGBOOK_OIDC_CLIENT_SECRET` | one provider | Optional generic OpenID Connect provider (Keycloak, Authentik, Authelia, Dex, ...). Issuer must be https (enforced by openid-client); discovery is read from `<issuer>/.well-known/openid-configuration`. Set all three or none. |
| `SONGBOOK_RENDERER_URL` | production | URL of the renderer service, e.g. `http://renderer:8081`. Set: renders go there and accept full LilyPond. Unset: renders run in-process in strict mode (development only). |
| `SONGBOOK_RENDERER_TOKEN` | no | If set on the renderer, requests need `Authorization: Bearer <token>`; set the same value on the app. A convenience check only, not a security control: the network isolation is what protects the renderer. |
| `LILYPOND_CONCURRENCY` | no | LilyPond renders run at once in strict mode (default 2). The renderer service always renders one at a time. |
| `LILYPOND_REQUIRE_LIMITS` | set in image | `1` (exactly) makes LilyPond refuse to run without `prlimit` memory limits, and the process that renders (the renderer, or the app in strict mode) refuses to start if `prlimit` is missing. Keep it. |
| `SONGBOOK_DATA_DIR` | set in image | `/data`. |
| `SONGBOOK_WEB_DIR` | set in image | Built PWA, `/app/web`. |

Generate secrets with e.g. `openssl rand -hex 32`.

### Sign-in

Every provider is optional, but at least one must be configured: the server refuses to start otherwise, or if a provider has only some of its settings. With one provider, visitors go straight to it; with several, they see one "Sign in with ..." button each. Identities are the provider's stable account id (GitHub and Discord numeric ids, the OIDC `sub`), never a username or email, and no email scope is requested.

| Provider | Redirect URI to register |
| --- | --- |
| GitHub | `<SONGBOOK_BASE_URL>/auth/callback/github` |
| Discord | `<SONGBOOK_BASE_URL>/auth/callback/discord` |
| Google | `<SONGBOOK_BASE_URL>/auth/callback/google` |
| Generic OIDC | `<SONGBOOK_BASE_URL>/auth/callback` while it is the only provider configured (this is the URI existing deployments registered, so they keep working unchanged); `<SONGBOOK_BASE_URL>/auth/callback/oidc` as soon as another provider is added, so register that one before adding it. |

Creating the apps:

- **GitHub**: Settings, Developer settings, OAuth Apps, New OAuth App. Set the authorization callback URL to the GitHub URI above. Generate a client secret. (A GitHub App also works; an OAuth App is simplest.)
- **Discord**: Developer Portal, New Application, OAuth2. Add the Discord URI above under Redirects and copy the client id and secret. Only the `identify` scope is used.
- **Google**: Google Cloud console, APIs and Services, OAuth consent screen (configure it; External with the app in testing is fine for a small band, add the members as test users), then Credentials, Create credentials, OAuth client ID, type Web application, with the Google URI above as an authorized redirect URI.

The sign-in flows are plain top-level redirects (GET), so they need no change to the Content-Security-Policy.

One account can have several sign-in methods. Signed in, open Account (Sign-in methods) to link another configured provider or unlink one (the last one cannot be removed). Unlinking ends the sessions that were signed in with that method. Linking is always explicit: nothing is ever matched by email or username. Signing in with a provider that is not linked to any account looks like a new person (the "Finish signing in" screen, which needs the setup token or an invite). Existing deployments' single sign-in is kept as a method of its generic OIDC provider.

There is no account recovery tooling: a member who loses access to all their linked providers has to be re-invited as a new user (their old account and roles stay behind).

### Isolation

LilyPond runs on text that any member can write, and full LilyPond can run Scheme and read files. There are two modes:

- **Renderer mode (production).** Set `SONGBOOK_RENDERER_URL`. Renders go to a separate `renderer` container (same image, `node dist/renderer.mjs`, port 8081) that accepts full LilyPond: `\new`, `PianoStaff`, `<< >>`, `\set`, `\override`, `\markup`, lyrics, Scheme and `\include`. The renderer holds no secrets and none of the app's data (the image's `/data` volume is covered by an empty, non-executable tmpfs), and it sits on an `internal` Docker network with no route out; its only peer is the app. So a render cannot read the app's SQLite database, song files or session secret, or reach the internet. `docker-compose.example.yml` sets this up.
- **Strict mode (development only).** With `SONGBOOK_RENDERER_URL` unset, the server renders in-process and only accepts plain music syntax (no Scheme, `\new`, `\set` or `\override`; allowlisted commands; size and repeat budgets). This is not a security boundary for a deployment: in one container, anything that got past it could read `/data` and the app's environment.

Inside the renderer each render gets a scrubbed environment, a fresh temp directory, no shell, a 20 s process-group kill, `prlimit` memory and file-size limits and capped output. Renders run one at a time, and after each one the renderer kills every other process of its user, so a render cannot leave anything running that would affect the next one. The app sends one request at a time too. If the renderer is down or times out, the song keeps its previous render and is re-rendered at the next start. Run both containers locked down, as the compose file does:

- non-root user (`node`, uid 1000; the image already runs as it),
- `read_only: true` root filesystem, with `noexec,nosuid,nodev` tmpfs mounts for `/tmp` (LilyPond's scratch files) and, on the renderer, `/data` (the app keeps `/data` as its only writable volume),
- `cap_drop: [ALL]` and `security_opt: [no-new-privileges:true]`,
- `mem_limit`, `cpus` and `pids_limit`.

Residual risk: Scheme in a render can burn CPU and memory up to those limits for its 20 s, and can read the renderer container's own filesystem (LilyPond, the OS), but none of the app's data or secrets. A render can also slow other members' renders while it runs, because they queue behind it. Members are authenticated, which is why this is accepted. The end-to-end test checks the renderer's lack of secrets, executable volumes, outbound IP route and DNS, and that escaped processes are killed; it does not probe other egress paths, so keep the internal network as the control. The app container needs no network access beyond serving HTTP, reaching the renderer and reaching the sign-in providers; if your platform lets you restrict egress, allow only those.

Source that declares its own staves (`\new` or `\context` with `Staff`, `PianoStaff`, `GrandStaff`, `StaffGroup`, `TabStaff`, `ChoirStaff`, `Lyrics` or `ChordNames`) is rendered as written, so it renders the staff only, with no tab, even for guitar and bass. Other contexts such as `\new Voice` inside ordinary music keep the usual staff and tab.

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
packages/server/scripts/test-in-docker.sh   # LilyPond renderer tests (strict and renderer mode) in a Linux container
pnpm e2e                                    # build the image, run it, Playwright smoke test
```

`pnpm e2e` needs Docker and `openssl`; it starts a renderer container on an internal network, then a throwaway OIDC stub (`e2e/oidc-stub.mjs`) on port 9443 and the container on port 3000, and downloads Playwright's Chromium on first run.
