# Band Songbook: Design

Date: 2026-12-05. Working title; name TBD.

## Intent and why

A self-hostable, open-source songbook for a band. Songs are plain-text files in a custom format. A song can mix chord/lyric sheets, free-form notes, song structure, and engraved notation (staff and guitar tab). Musicians read the library on phones and tablets, fully offline after a sync, and write and edit songs in the web app.

The author's reasons: one place for everything a player needs per song (chords, riffs, tabbed licks, keyboard parts, structure, reference recordings); organise by what the band is doing now (practising, learning, tuning, a specific show); keep old songs without clutter; and stop being tied to a desktop to edit.

## Goals

- Custom text song format with free-form, typed sections in any order.
- Embedded LilyPond blocks rendered to SVG on the server when a song is saved. Guitar blocks render both staff and tab, and the reader toggles between them. Keyboard blocks render staff only.
- Per-song tuning, applied automatically to the tab output.
- Chord diagrams (fretboard charts) for the chords a song uses, rendered by LilyPond.
- Multiple YouTube links per song.
- Role-based views: sections are tagged with roles and each reader picks "view as".
- Multi-user from the start, with OIDC single sign-on.
- Offline-first reading: after one sync, everything works with no network.
- Archive songs (hide, don't delete), manual playlists, saved smart views (filters), and show set lists.
- Self-hostable as one Docker image, with the app pointed at a server address.
- Open source.

## Non-goals (v1)

- Offline editing. Editing requires a connection.
- Native iOS/Android apps. The PWA covers phones.
- Real access control per section. Roles are a view filter only.
- Audio playback, transposition and auto-scroll (not asked for).
- Personal (per-user) playlists. Playlists and set lists are shared by the library.
- A desktop CLI or local-editor sync. The web editor is the authoring tool.

## Anti-goals

- A design where phone use requires internet at the gig.
- Locking the author's data into a format only this app reads. Song files must stay readable, exportable text.
- Dependence on a single hosted service run by the author.

## Constraints

- LilyPond runs server-side on user-supplied text, and LilyPond can execute embedded Scheme. Rendering must be sandboxed: safe mode, no network, a timeout and resource limits.
- Roles are a convenience filter. Every client downloads every song for offline use, so hidden sections are not secret.

## Approaches considered

- **A. TypeScript everywhere (chosen).** Node server, SQLite index, song text as files on disk, and a PWA client (for example SvelteKit) with a service worker and IndexedDB. One shared parser runs on server and client, so the editor previews text, chords and role filtering instantly and only LilyPond blocks wait on a server render. Trade-off: Node is heavier than a Go binary, but it ships as one container.
- B. Go or Rust server plus a TypeScript client. Smaller server binary, but the format parser would be written twice or compiled to WASM. Rejected for maintenance cost.
- C. alphaTab in the browser instead of LilyPond. No server render or sandbox, and the staff/tab toggle is built in. Rejected because the author prefers LilyPond and two-handed keyboard support in alphaTab is unconfirmed.

## Design

### Song file format

Plain text with a metadata header and a sequence of sections. Illustrative shape (the builder owns the exact syntax):

````
---
title: Some Song
artist: Someone
tuning: Drop D
tags: [learning, current]
duration: 3:42
youtube: [https://..., https://...]
---

## Structure
Verse / Chorus / Verse / Bridge / Chorus

## Verse
[Am]Lyrics with [G]chords inline

## Intro riff {roles: guitar1, guitar2}
```ly guitar
\relative c' { d4 e f g }
```

## Synth line {roles: keys}
```ly piano
...
```

## Notes
Chorus progression: Am G C F
````

- Section types: plain text or notes, chords-over-lyrics, and LilyPond blocks (`ly guitar` renders staff and tab, `ly piano` renders staff only).
- A section without a `roles` tag is visible to everyone.
- Header fields: title, artist, tuning, tags, duration, youtube (multiple). Key, tempo and capo are optional extras.
- Tuning feeds LilyPond's tab staff tuning automatically. Authors give string hints in the notes where a specific fingering is needed.

### Rendering

On save, the server parses the song, renders each LilyPond block (sandboxed) to SVG, and stores the output beside the source. The editor shows a live preview: text sections update client-side, and LilyPond blocks update after the server renders. Render errors are shown inline, on the block that caused them.

### Library organisation

- **Archive:** a flag. Archived songs are hidden from default lists and search and are restorable. Nothing is deleted.
- **Playlists:** named, manually ordered lists. A song can be in several (for example "Currently practising", "Learning").
- **Smart views:** saved filters over metadata (for example tuning = Drop D, tag = learning, not archived). They update automatically.
- **Set lists:** an ordered, dated list for one show. See below.

### Set list screen

Shows the ordered songs with duration, the running total, a play timer (time since the set started) next to the wall-clock time, and a warning between consecutive songs whose tunings differ. Tapping a song opens it. Per-entry notes (for example "capo 2 tonight") are optional.

### Roles and users

- A library defines free-form role names (for example drums, vocals, bass, guitar1, guitar2).
- Each user has one or more default roles. A "view as" switcher chooses the role being viewed, and "show all" is always available.
- The first user to set up an instance is the admin. Admins invite members and assign roles. Single-user use is the default, and multi-user needs no redesign.
- Sign-in is generic OIDC, configured by the instance admin (Google, GitHub, Discord or others).

### Offline and sync

- The server is the source of truth. The client syncs the whole library (song text, rendered SVGs, playlists, set lists, archive state) into IndexedDB and works with no network afterwards.
- Reading is fully offline. Editing, creating and archiving require a connection.
- Sync detail (full or incremental, conflict handling, when it runs) is for the builder.

### Deployment

One Docker image containing the Node server, the built PWA and LilyPond. Data (song files, SQLite) lives in a mounted volume. The client is pointed at a server address.

### Chord diagrams

The server renders a fretboard diagram for each chord named in a song's chord sections (`[Am]`, `[G]`), using LilyPond's fret diagram support and the song's tuning. Diagrams are stored as SVG with the song. The reader can show or hide them, and each song can override a chord's fingering. Diagram voicings for common chords come from a built-in table. Bass and other string counts follow the song's tuning.

## Decisions made with the author

Confirmed by the author: one library per instance; scale of up to a few hundred songs, so a full sync is acceptable; any member can edit songs, playlists and set lists, and only the admin manages members and roles.

## Builder-check calls (author approved)

- Song files are the source of truth. Tags and the `archived` flag live in the file header. SQLite holds users, playlists and set lists, and the song index is rebuildable from the files.
- Saves use optimistic concurrency: a stale save is rejected with a conflict message. Each song keeps a revision history.
- The PWA is served by the same server (same origin).
- Tuning is a pitch spec (string notes) with named presets (Drop D, DADGAD and others), six strings by default, other counts allowed. Tunings compare by pitches, not names.
- Block types: `ly guitar`, `ly bass`, `ly piano`, and generic `ly`.
- The play timer is local to each device. Set lists reference live songs, and a song may appear twice.
- Smart views are client-side filters with AND and NOT, run over the offline cache.
- The first admin is created with a setup token from an environment variable. Invites are by link.

## Left to the builder

- Exact file-format syntax and parser design.
- Sandboxing mechanism for LilyPond.
- Sync protocol and storage layout.
- Front-end framework and UI design (decided only as a PWA).
- Schema, API shape, OIDC library, and the editor component.
- Whether the format could be exported to or imported from ChordPro.
