# Band Songbook Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a self-hostable, open-source songbook: a text song format with embedded LilyPond, a Node server that renders and syncs, and an offline-first PWA for reading and editing.

**Architecture:** A pnpm TypeScript monorepo. `packages/format` is the shared parser and pure logic (runs in server and browser). `packages/server` is a Fastify + SQLite server that stores song files, renders LilyPond in a sandbox on save, handles OIDC auth and roles, and serves a sync API plus the built PWA. `packages/web` is a SvelteKit static-SPA PWA with a service worker and IndexedDB cache.

**Tech Stack:** Node 22, TypeScript, pnpm workspaces, Vitest, Fastify, better-sqlite3, openid-client, LilyPond (system binary), SvelteKit (adapter-static), idb, Playwright (one smoke test), Docker.

**Spec:** `docs/superpowers/specs/2026-12-05-band-songbook-design.md`

## Global Constraints

- Song text lives as plain files on disk and is the source of truth. Tags and the `archived` flag live in the file header. SQLite holds users, roles, playlists, set lists and a rebuildable song index.
- One library per instance. Any member may edit songs, playlists and set lists. Only the admin manages members and roles.
- Roles are a view filter only. No per-section access control.
- Editing, creating and archiving require a connection. Reading works fully offline after a sync. A full sync of up to a few hundred songs is acceptable.
- LilyPond runs on user text: safe mode, no network, timeout, resource limits.
- Block types: `ly guitar` (staff and tab), `ly bass` (staff and tab), `ly piano` (staff only), generic `ly` (staff only). Chord diagrams rendered from `[Chord]` markers.
- Tuning is a pitch spec (string notes), compared by pitches; presets include Drop D and DADGAD; six strings by default, other counts allowed.
- Saves use optimistic concurrency (stale save rejected with HTTP 409). Every song keeps a revision history.
- Auth is generic OIDC. The first admin is created with a setup token from the env var `SONGBOOK_SETUP_TOKEN`. Invites are by link.
- PWA is served by the same server (same origin). Distributed as one Docker image containing Node, the built PWA and LilyPond.
- Smart views are client-side filters (AND, NOT) over the offline cache. The play timer is local to each device. A set list references live songs, and a song may appear twice.

## Review Focus

1. Malicious LilyPond (`#(system "...")`, `\include "/etc/passwd"`, infinite loop) must fail the render with an error on that block and never execute or leak anything (Task 7).
2. A song file with a missing or invalid header, an unknown tuning, or a fence that never closes must produce a parse error, not an exception, and must not break syncing other songs (Task 2).
3. A section tagged only with roles the viewer lacks is hidden, "show all" reveals it, and a viewer with several roles sees the union (Task 3).
4. Two people saving the same song from the same base version: the second gets 409 and no data is lost (Task 6).
5. A sync interrupted halfway must leave the previous offline cache fully usable (Task 12).

---

### Task 1: Monorepo scaffold

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore`, `README.md`
- Create: `packages/format/{package.json,tsconfig.json,src/index.ts}`, `packages/server/{package.json,tsconfig.json,src/index.ts}`, `packages/web/` (created in Task 12)
- Test: `packages/format/test/smoke.test.ts`

**Interfaces:**
- Produces: workspace names `@songbook/format`, `@songbook/server`, `@songbook/web`; root script `pnpm test` runs Vitest across packages.

- [ ] **Step 1: `git init`, create workspace files, and write `smoke.test.ts` asserting `import { version } from "../src/index"` equals `"0.1.0"`.**
- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL (`version` not exported).
- [ ] **Step 3: Export `version = "0.1.0"` from `packages/format/src/index.ts`.**
- [ ] **Step 4: Run `pnpm test`.** Expected: PASS.
- [ ] **Step 5: Commit** `chore: scaffold monorepo`.

### Task 2: Song parser (header and sections)

**Files:**
- Create: `packages/format/src/types.ts`, `packages/format/src/parse.ts`
- Modify: `packages/format/src/index.ts` (re-export)
- Test: `packages/format/test/parse.test.ts`

**Interfaces:**
- Consumes: `parseTuning` from Task 4 (stub it as returning the input until Task 4 lands; Task 4 replaces the stub).
- Produces:
  - `type Block = {type:"text"; text:string} | {type:"chords"; text:string} | {type:"ly"; instrument:"guitar"|"bass"|"piano"|"generic"; source:string}`
  - `type Section = {title:string; roles:string[]; blocks:Block[]}`
  - `type SongMeta = {title:string; artist?:string; tuning:Tuning; tags:string[]; archived:boolean; duration?:number; youtube:string[]}` (duration in seconds, parsed from `m:ss`)
  - `type Song = {meta:SongMeta; sections:Section[]}`
  - `type ParseError = {line:number; message:string}`
  - `parseSong(source:string): {ok:true; song:Song} | {ok:false; errors:ParseError[]}`
  - `serializeSong(song:Song): string` (round-trips `parseSong`)

Format: a `---` YAML header, then sections beginning `## Title` or `## Title {roles: a, b}`. A fenced block ```` ```ly <instrument> ```` is an `ly` block. A text run containing `[X]` chord markers is a `chords` block; otherwise `text`.

- [ ] **Step 1: Write failing tests** in `parse.test.ts`: (a) the spec's example song parses to title "Some Song", tags `["learning","current"]`, duration `222`, two youtube links, and a section "Intro riff" with `roles:["guitar1","guitar2"]` holding one `ly` block with instrument `guitar`; (b) untagged section has `roles:[]`; (c) `[Am]Lyrics with [G]chords` yields a `chords` block; (d) `serializeSong(parseSong(x).song)` re-parses to an equal song; (e) missing `title` returns `ok:false` with an error whose `line` is 1; (f) an unclosed ```` ```ly ```` fence returns `ok:false` naming the fence's start line; (g) an unknown `tuning:` value returns `ok:false`.
- [ ] **Step 2: Run `pnpm --filter @songbook/format test`.** Expected: FAIL.
- [ ] **Step 3: Implement `parseSong` and `serializeSong` in `parse.ts`** using a small line scanner. Use the `yaml` package for the header only.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(format): song parser`.

### Task 3: Role filtering and chord extraction

**Files:**
- Create: `packages/format/src/roles.ts`, `packages/format/src/chords.ts`
- Test: `packages/format/test/roles.test.ts`, `packages/format/test/chords.test.ts`

**Interfaces:**
- Consumes: `Song`, `Section` (Task 2).
- Produces:
  - `visibleSections(song:Song, viewAs:string[]|"all"): Section[]`
  - `extractChords(song:Song): string[]` (unique chord names in first-appearance order, from `chords` blocks only)

- [ ] **Step 1: Write failing tests:** untagged sections always visible; `viewAs:["guitar2"]` shows untagged plus sections tagged `guitar2`, and hides a `drums`-only section; `viewAs:["guitar2","vocals"]` shows the union; `"all"` shows everything; `extractChords` on `[Am]x [G]y [Am]z` returns `["Am","G"]`.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement both functions.**
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(format): role views and chord extraction`.

### Task 4: Tunings

**Files:**
- Create: `packages/format/src/tuning.ts`
- Modify: `packages/format/src/parse.ts` (replace the stub)
- Test: `packages/format/test/tuning.test.ts`

**Interfaces:**
- Produces:
  - `type Tuning = {name:string; strings:string[]}` (strings low to high, scientific pitch such as `"D2"`)
  - `parseTuning(input:string): Tuning` (accepts a preset name case-insensitively, or a space-separated pitch list; throws `Error` on invalid input)
  - `sameTuning(a:Tuning, b:Tuning): boolean` (pitch comparison, name ignored)
  - `toLilyPondTuning(t:Tuning): string` (an `\set stringTunings = \stringTuning <...>` expression)
  - presets: `standard`, `drop-d`, `dadgad`, `open-g`, `half-step-down`

- [ ] **Step 1: Write failing tests:** `parseTuning("Drop D").strings` equals `["D2","A2","D3","G3","B3","E4"]`; `parseTuning("D2 A2 D3 G3 B3 E4")` is `sameTuning` as `"drop d"`; `parseTuning("standard")` is not the same as drop-d; a 4-string bass pitch list parses; `"nonsense"` throws; `toLilyPondTuning(drop-d)` contains `d,` and `\stringTuning`.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.** Convert pitches to LilyPond notation (`D2` → `d,`).
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(format): tuning model`.

### Task 5: Smart-view filter engine

**Files:**
- Create: `packages/format/src/filter.ts`
- Test: `packages/format/test/filter.test.ts`

**Interfaces:**
- Produces:
  - `type Predicate = {field:"tuning"|"tag"|"archived"|"title"|"artist"; op:"is"|"not"; value:string|boolean}`
  - `type SmartFilter = {all: Predicate[]}`
  - `matchesFilter(meta:SongMeta, filter:SmartFilter): boolean` (AND of predicates; `tuning` compares by `sameTuning`; `title` and `artist` use case-insensitive contains)

- [ ] **Step 1: Write failing tests:** `{tuning is "drop d"}` matches a song whose tuning is the same pitches under another name; `{tag is learning} AND {archived is false}` excludes an archived learning song; `{tag not current}` excludes a song tagged current; an empty `all` matches everything.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(format): smart view filters`.

### Task 6: Song store, index and revisions

**Files:**
- Create: `packages/server/src/db.ts`, `packages/server/src/songStore.ts`
- Test: `packages/server/test/songStore.test.ts`

**Interfaces:**
- Consumes: `parseSong` (Task 2).
- Produces:
  - `openDb(path:string): Database` (better-sqlite3; creates tables `songs_index`, `revisions`, `users`, `roles`, `playlists`, `setlists`, `meta` if absent)
  - `class SongStore { constructor(dir:string, db:Database); create(source:string, author:string): {id:string; version:number}; save(id:string, source:string, baseVersion:number, author:string): {version:number}; get(id:string): {id:string; version:number; source:string}; list(): SongSummary[]; revisions(id:string): {version:number; author:string; at:string}[]; reindex(): void }`
  - `class VersionConflictError extends Error`
  - `save` rejects unparseable source with `InvalidSongError` carrying `ParseError[]`; files are written to `<dir>/<id>.song`; `reindex` rebuilds `songs_index` purely from files.

- [ ] **Step 1: Write failing tests:** create then get returns the source at version 1; `save` with `baseVersion:1` yields version 2 and both revisions are listed; a second `save` with `baseVersion:1` throws `VersionConflictError` and the file still holds the first save (Review Focus 4); invalid source throws `InvalidSongError`; deleting the index rows and calling `reindex()` restores `list()` from the files; the `archived` flag read from the header appears in `list()`.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.** Wrap save in a SQLite transaction; write the file atomically (temp file then rename).
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): song store with revisions`.

### Task 7: Sandboxed LilyPond renderer

**Files:**
- Create: `packages/server/src/lilypond.ts`
- Test: `packages/server/test/lilypond.test.ts` (skipped with a clear message if `lilypond` is not installed)

**Interfaces:**
- Consumes: `Tuning`, `toLilyPondTuning` (Task 4).
- Produces:
  - `type RenderResult = {ok:true; staff:string; tab?:string} | {ok:false; error:string}` (SVG strings)
  - `renderBlock(instrument:"guitar"|"bass"|"piano"|"generic", source:string, tuning:Tuning): Promise<RenderResult>` (guitar and bass produce staff and tab; piano and generic staff only)
  - `renderChordDiagram(chord:string, tuning:Tuning): Promise<{ok:true; svg:string}|{ok:false; error:string}>`
  - Each call runs `lilypond -dsafe --svg` in a fresh temp directory, with a 20 s timeout, an output size cap, and a scrubbed environment. The temp directory is deleted afterwards.

- [ ] **Step 1: Write failing tests:** a `\relative c' { d4 e f g }` guitar block returns `staff` and `tab` both containing `<svg`; a piano block returns no `tab`; a drop-D tuning produces a tab whose SVG differs from standard; `renderChordDiagram("Am", standard)` returns an SVG; `#(system "touch /tmp/pwned")` returns `ok:false` and `/tmp/pwned` does not exist; `\include "/etc/passwd"` returns `ok:false` with no passwd content in the error; a block that never terminates returns `ok:false` mentioning a timeout within about 25 s (Review Focus 1).
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement** with `child_process.spawn`, a kill-on-timeout, and LilyPond's `-dsafe`.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): sandboxed lilypond renderer`.

### Task 8: Render pipeline on save

**Files:**
- Create: `packages/server/src/renderPipeline.ts`
- Modify: `packages/server/src/songStore.ts` (call the pipeline after a successful save)
- Test: `packages/server/test/renderPipeline.test.ts`

**Interfaces:**
- Consumes: `renderBlock`, `renderChordDiagram` (Task 7), `extractChords` (Task 3), `SongStore` (Task 6).
- Produces:
  - `type SongRenders = {blocks: Record<string, RenderResult>; chords: Record<string, string>}` (blocks keyed `"<sectionIndex>:<blockIndex>"`, chords keyed by chord name)
  - `renderSong(song:Song): Promise<SongRenders>`
  - `getRenders(id:string): SongRenders` (stored as `<dir>/renders/<id>.json`)
  - A block that fails to render is stored as `{ok:false, error}` and does not fail the save.

- [ ] **Step 1: Write failing tests** with `renderBlock` mocked: a song with one guitar block and chords `Am`, `G` yields `blocks["1:0"].ok` true and chord keys `Am`, `G`; one failing block yields an error entry while the others still render; saving through `SongStore` writes the renders file.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.** Skip chords the built-in table cannot voice by storing an error entry.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): render pipeline`.

### Task 9: Auth, setup token, roles and invites

**Files:**
- Create: `packages/server/src/auth.ts`, `packages/server/src/users.ts`
- Test: `packages/server/test/auth.test.ts`

**Interfaces:**
- Produces:
  - `class UserStore { constructor(db:Database); claimAdmin(token:string, expected:string, identity:OidcIdentity): User; createInvite(by:User): string; acceptInvite(code:string, identity:OidcIdentity): User; setRoles(admin:User, userId:string, roles:string[]): void; defineRole(admin:User, name:string): void; byIdentity(issuer:string, subject:string): User|undefined }`
  - `type User = {id:string; name:string; isAdmin:boolean; roles:string[]}`
  - `registerAuthRoutes(app:FastifyInstance, users:UserStore, cfg:{issuerUrl:string; clientId:string; clientSecret:string; baseUrl:string}): void` (OIDC code flow via `openid-client`; session cookie; `requireUser` and `requireAdmin` Fastify preHandlers exported)

- [ ] **Step 1: Write failing tests** for `UserStore` and for routes using a stub identity provider: `claimAdmin` with a wrong token throws; with the right token it makes an admin, and a second claim throws; a non-admin calling `setRoles` throws; an invite code works once; an unauthenticated request to `/api/songs` returns 401.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.** Store `(issuer, subject)` as the identity key.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): oidc auth, admin claim, invites, roles`.

### Task 10: Songs, playlists and set list API

**Files:**
- Create: `packages/server/src/routes/{songs,playlists,setlists}.ts`, `packages/server/src/app.ts`
- Test: `packages/server/test/api.test.ts`

**Interfaces:**
- Consumes: `SongStore`, `UserStore`, pipeline.
- Produces (all behind `requireUser`):
  - `POST /api/songs {source}` → `{id, version}`; `PUT /api/songs/:id {source, baseVersion}` → `{version}` or 409 `{error:"conflict"}`; 422 `{errors:ParseError[]}` for invalid source; `GET /api/songs/:id`; `GET /api/songs/:id/revisions`
  - `PUT /api/songs/:id/archived {archived:boolean}` (rewrites the header via `serializeSong`, bumping the version)
  - Playlists: `GET/POST /api/playlists`, `PUT /api/playlists/:id {name, songIds}`, `DELETE`
  - Set lists: `GET/POST /api/setlists`, `PUT /api/setlists/:id {name, date?, venue?, entries:{songId:string; note?:string}[]}`, `DELETE`
  - `buildApp(deps): FastifyInstance`

- [ ] **Step 1: Write failing tests** with an authenticated test client: create, update and conflict (409); invalid source gives 422; archive then restore changes the header flag; a playlist round-trips with order preserved; a set list may contain the same `songId` twice.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement routes.**
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): library api`.

### Task 11: Sync endpoint

**Files:**
- Create: `packages/server/src/routes/sync.ts`
- Test: `packages/server/test/sync.test.ts`

**Interfaces:**
- Produces: `GET /api/sync` → `{revision:number; songs:{id:string; version:number; source:string; renders:SongRenders}[]; playlists; setlists; roles:string[]; me:User}`. `revision` increases on any change. `GET /api/sync/revision` → `{revision}` for cheap staleness checks. A song that fails to parse is omitted from `songs` and listed in `errors:{id:string; errors:ParseError[]}[]`; it never fails the whole response (Review Focus 2).

- [ ] **Step 1: Write failing tests:** the response includes renders for a saved song; the revision rises after a save and after a playlist edit; a hand-corrupted song file appears under `errors` while the other songs still return.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): sync endpoint`.

### Task 12: PWA scaffold and offline sync client

**Files:**
- Create: `packages/web/` (SvelteKit with `adapter-static`, SPA fallback), `src/lib/db.ts`, `src/lib/sync.ts`, `src/service-worker.ts`, `static/manifest.webmanifest`
- Test: `packages/web/test/sync.test.ts` (Vitest with `fake-indexeddb`)

**Interfaces:**
- Consumes: `GET /api/sync` (Task 11).
- Produces:
  - `openLibrary(): Promise<LibraryDb>` (IndexedDB via `idb`; stores `songs`, `playlists`, `setlists`, `meta`)
  - `syncNow(fetchImpl?:typeof fetch): Promise<{ok:true; revision:number}|{ok:false; reason:"offline"|"unauthorized"|"error"}>`
  - A sync writes into a staging area and swaps in one IndexedDB transaction. A failure or interruption leaves the previous cache untouched (Review Focus 5). The service worker precaches the app shell.

- [ ] **Step 1: Write failing tests:** a successful sync fills the stores; a fetch that throws partway through the body leaves the previously cached songs readable and unchanged; a 401 returns `reason:"unauthorized"`.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement** the scaffold, `syncNow` and the service worker.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): pwa scaffold and offline sync`.

### Task 13: Song reader

**Files:**
- Create: `packages/web/src/routes/songs/[id]/+page.svelte`, `src/lib/components/{Section,StaffTabToggle,ChordDiagrams,ViewAs}.svelte`, `src/lib/viewAs.ts`
- Test: `packages/web/test/reader.test.ts` (component tests with Testing Library)

**Interfaces:**
- Consumes: `visibleSections` (Task 3), cached songs and renders (Task 12).
- Produces: `viewAs` store persisted in `localStorage` (defaults to the user's roles, with `"all"` available). A guitar or bass block shows a Staff/Tab toggle, and piano and generic blocks show staff only. A block with `ok:false` renders its error text. The page shows tuning and all YouTube links (open in a new tab).

- [ ] **Step 1: Write failing tests:** with `viewAs=["guitar2"]` a drums-only section is absent and "Show all" reveals it; the toggle switches a guitar block between its staff and tab SVG; a piano block has no toggle; both YouTube links render.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.** Make the layout phone-first with large readable text.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): song reader`.

### Task 14: Library lists, archive, playlists and smart views

**Files:**
- Create: `packages/web/src/routes/+page.svelte`, `src/routes/playlists/+page.svelte`, `src/lib/smartViews.ts`
- Test: `packages/web/test/library.test.ts`

**Interfaces:**
- Consumes: `matchesFilter` (Task 5), the offline cache.
- Produces: a library list with search that hides archived songs by default (toggle "Show archived"); archive and restore buttons (disabled with a "needs connection" note when offline); playlist pages; saved smart views stored in `localStorage` (`{name:string; filter:SmartFilter}[]`).

- Also produces an admin page `src/routes/admin/+page.svelte` (visible only to admins) for defining roles, assigning roles to members, and creating invite links, using the Task 9 endpoints.

- [ ] **Step 1: Write failing tests:** the default list excludes archived songs; a "Drop D" smart view lists only matching songs; an offline archive attempt is blocked and nothing changes; the admin page is not reachable for a non-admin user.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): library, playlists, smart views`.

### Task 15: Set list screen

**Files:**
- Create: `packages/web/src/routes/setlists/[id]/+page.svelte`, `src/lib/setlist.ts`
- Test: `packages/web/test/setlist.test.ts`

**Interfaces:**
- Consumes: `sameTuning` (Task 4), cached set lists and songs.
- Produces:
  - `summarizeSetlist(entries:{song:SongMeta; note?:string}[]): {totalSeconds:number; tuningChanges:number[]}` (`tuningChanges` holds the entry indices whose tuning differs from the previous entry; a song with no `duration` counts as 0 and the total is flagged `incomplete`)
  - The page shows a running total, a play timer (start, pause, reset) beside a wall clock, tap-to-open songs, and a tuning-change warning between entries.

- [ ] **Step 1: Write failing tests:** a three-song set with durations 180, 200, 0 totals 380 and is `incomplete`; entries with Drop D then standard report a change at index 1; two entries with the same pitches under different names report none; the same song twice is allowed.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): set list screen`.

### Task 16: Editor with live preview

**Files:**
- Create: `packages/web/src/routes/songs/[id]/edit/+page.svelte`, `src/routes/songs/new/+page.svelte`, `src/lib/editor.ts`
- Test: `packages/web/test/editor.test.ts`

**Interfaces:**
- Consumes: `parseSong` (Task 2), the library API (Task 10).
- Produces: `saveSong(id:string|null, source:string, baseVersion:number): Promise<{ok:true;version:number}|{ok:false;reason:"conflict"|"invalid"|"offline"; errors?:ParseError[]}>`. The editor shows parse errors inline by line, previews text and chord sections instantly client-side, and shows LilyPond blocks from the last server render, refreshing after each save. On conflict it keeps the user's text and offers "reload theirs" or "overwrite". Editing is disabled with a message when offline.

- [ ] **Step 1: Write failing tests:** `saveSong` maps 409 to `conflict`, 422 to `invalid` with errors, and a network failure to `offline`; the editor keeps the typed text after a conflict.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): song editor`.

### Task 17: Docker image and end-to-end smoke

**Files:**
- Create: `Dockerfile`, `docker-compose.example.yml`, `e2e/smoke.spec.ts`; extend `README.md` (self-hosting, env vars `SONGBOOK_SETUP_TOKEN`, OIDC settings, data volume)
- Modify: `packages/server/src/index.ts` (serve the built PWA with SPA fallback)

**Interfaces:**
- Consumes: everything above.
- Produces: an image `songbook` that listens on port 3000 with data in `/data`, containing Node, the built PWA and LilyPond.

- [ ] **Step 1: Write the Playwright smoke test:** with the container running and a test OIDC stub, claim admin, create a song with a guitar block, see the staff and then the tab, sync, go offline (`context.setOffline(true)`), reload, and still read the song.
- [ ] **Step 2: Run it.** Expected: FAIL (no image yet).
- [ ] **Step 3: Write the Dockerfile** (multi-stage; install `lilypond` in the runtime stage) and static serving.
- [ ] **Step 4: Run the smoke test.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: docker image and e2e smoke test`.
