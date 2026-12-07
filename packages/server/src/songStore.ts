import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseSong, type ParseError, type Song } from "@songbook/format";
import { bumpRevision, type Db } from "./db";
import { assertSafeId, UnsafeIdError } from "./ids";

export type SongSummary = {
  id: string;
  version: number;
  title: string;
  artist?: string;
  tuning: string;
  tags: string[];
  archived: boolean;
  duration?: number;
};

export class VersionConflictError extends Error {
  constructor(
    public id: string,
    public currentVersion: number,
  ) {
    super(`Version conflict on ${id}: current version is ${currentVersion}`);
    this.name = "VersionConflictError";
  }
}

export class SongNotFoundError extends Error {
  constructor(public id: string) {
    super(`Song not found: ${id}`);
    this.name = "SongNotFoundError";
  }
}

export class InvalidSongError extends Error {
  constructor(public errors: ParseError[]) {
    super(`Invalid song: ${errors.map((e) => `line ${e.line}: ${e.message}`).join("; ")}`);
    this.name = "InvalidSongError";
  }
}

function parseOrThrow(source: string): Song {
  const r = parseSong(source);
  if (!r.ok) throw new InvalidSongError(r.errors);
  return r.song;
}

function writeAtomic(file: string, content: string) {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export class SongStore {
  constructor(
    private dir: string,
    private db: Db,
    private onSaved?: (id: string, song: Song, version: number) => void,
  ) {
    fs.mkdirSync(dir, { recursive: true });
  }

  private file(id: string) {
    return path.join(this.dir, `${assertSafeId(id)}.song`);
  }

  private upsertIndex(id: string, version: number, song: Song) {
    const m = song.meta;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO songs_index (id, version, title, artist, tuning, tags, archived, duration)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, version, m.title, m.artist ?? null, m.tuning.name, JSON.stringify(m.tags), m.archived ? 1 : 0, m.duration ?? null);
  }

  private currentVersion(id: string): number | undefined {
    const row = this.db.prepare("SELECT version FROM songs_index WHERE id = ?").get(id) as
      | { version: number }
      | undefined;
    return row?.version;
  }

  private notifySaved(id: string, song: Song, version: number) {
    try {
      this.onSaved?.(id, song, version);
    } catch {
      // a failing hook must never affect the save
    }
  }

  create(source: string, author: string): { id: string; version: number } {
    const song = parseOrThrow(source);
    const id = crypto.randomUUID();
    this.db.transaction(() => {
      writeAtomic(this.file(id), source);
      this.db
        .prepare("INSERT INTO revisions (id, version, author, at, source) VALUES (?, 1, ?, ?, ?)")
        .run(id, author, new Date().toISOString(), source);
      this.upsertIndex(id, 1, song);
      bumpRevision(this.db);
    })();
    this.notifySaved(id, song, 1);
    return { id, version: 1 };
  }

  save(id: string, source: string, baseVersion: number, author: string): { version: number } {
    assertSafeId(id);
    const song = parseOrThrow(source);
    const result = this.db.transaction(() => {
      const current = this.currentVersion(id);
      if (current === undefined) throw new SongNotFoundError(id);
      if (current !== baseVersion) throw new VersionConflictError(id, current);
      const version = current + 1;
      this.db
        .prepare("INSERT INTO revisions (id, version, author, at, source) VALUES (?, ?, ?, ?, ?)")
        .run(id, version, author, new Date().toISOString(), source);
      this.upsertIndex(id, version, song);
      writeAtomic(this.file(id), source);
      bumpRevision(this.db);
      return { version };
    })();
    this.notifySaved(id, song, result.version);
    return result;
  }

  get(id: string): { id: string; version: number; source: string } {
    assertSafeId(id);
    const version = this.currentVersion(id);
    if (version === undefined) throw new SongNotFoundError(id);
    return { id, version, source: fs.readFileSync(this.file(id), "utf8") };
  }

  /** Every indexed song with its current source, sorted by id. Unreadable files are skipped. */
  all(): { id: string; version: number; source: string }[] {
    const rows = this.db.prepare("SELECT id, version FROM songs_index ORDER BY id").all() as {
      id: string;
      version: number;
    }[];
    const out: { id: string; version: number; source: string }[] = [];
    for (const { id, version } of rows) {
      try {
        out.push({ id, version, source: fs.readFileSync(this.file(id), "utf8") });
      } catch (e) {
        console.warn(`all: skipping ${id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return out;
  }

  list(): SongSummary[] {
    const rows = this.db.prepare("SELECT * FROM songs_index ORDER BY title COLLATE NOCASE").all() as {
      id: string;
      version: number;
      title: string;
      artist: string | null;
      tuning: string;
      tags: string;
      archived: number;
      duration: number | null;
    }[];
    return rows.map((r) => ({
      id: r.id,
      version: r.version,
      title: r.title,
      ...(r.artist !== null && { artist: r.artist }),
      tuning: r.tuning,
      tags: JSON.parse(r.tags) as string[],
      archived: r.archived === 1,
      ...(r.duration !== null && { duration: r.duration }),
    }));
  }

  revisions(id: string): { version: number; author: string; at: string }[] {
    return this.db
      .prepare("SELECT version, author, at FROM revisions WHERE id = ? ORDER BY version")
      .all(id) as { version: number; author: string; at: string }[];
  }

  reindex(): void {
    const latest = this.db.prepare(
      "SELECT version, source FROM revisions WHERE id = ? ORDER BY version DESC LIMIT 1",
    );
    const addRevision = this.db.prepare(
      "INSERT INTO revisions (id, version, author, at, source) VALUES (?, ?, 'reindex', ?, ?)",
    );
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM songs_index").run();
      for (const name of fs.readdirSync(this.dir)) {
        if (!name.endsWith(".song")) continue;
        let source: string;
        try {
          source = fs.readFileSync(path.join(this.dir, name), "utf8");
        } catch (e) {
          console.warn(`reindex: skipping ${JSON.stringify(name)}: ${e instanceof Error ? e.message : String(e)}`);
          continue;
        }
        const r = parseSong(source);
        if (!r.ok) {
          const why = r.errors.map((e) => `line ${e.line}: ${e.message}`).join("; ");
          console.warn(`reindex: skipping ${JSON.stringify(name)}: ${why}`);
          continue;
        }
        const id = name.slice(0, -".song".length);
        try {
          assertSafeId(id);
        } catch (e) {
          if (!(e instanceof UnsafeIdError)) throw e;
          console.warn(`reindex: skipping ${JSON.stringify(name)}: file name is not a safe song id`);
          continue;
        }
        const row = latest.get(id) as { version: number; source: string } | undefined;
        let version = row?.version ?? 0;
        if (!row || row.source !== source) {
          version += 1;
          addRevision.run(id, version, new Date().toISOString(), source);
          bumpRevision(this.db);
        }
        this.upsertIndex(id, version, r.song);
      }
    })();
  }
}
