import Database from "better-sqlite3";

export type Db = Database.Database;

const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS songs_index (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  artist TEXT,
  tuning TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  archived INTEGER NOT NULL DEFAULT 0,
  duration INTEGER
);
CREATE TABLE IF NOT EXISTS revisions (
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  author TEXT NOT NULL,
  at TEXT NOT NULL,
  source TEXT NOT NULL,
  PRIMARY KEY (id, version)
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS playlists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  song_ids TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS setlists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  date TEXT,
  venue TEXT,
  entries TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  provider TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (issuer, subject)
);
CREATE INDEX IF NOT EXISTS identities_user ON identities (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS roles_name ON roles (name);
CREATE TABLE IF NOT EXISTS user_roles (
  user_id TEXT NOT NULL REFERENCES users(id),
  role_id TEXT NOT NULL REFERENCES roles(id),
  PRIMARY KEY (user_id, role_id)
);
CREATE TABLE IF NOT EXISTS invites (
  code_hash TEXT PRIMARY KEY,
  created_by TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  used_by TEXT REFERENCES users(id)
);
`;

/** Additive migrations for databases created before these columns existed. */
function addMissingColumns(db: Db, table: string, columns: Record<string, string>) {
  const have = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
  for (const [name, def] of Object.entries(columns)) {
    if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
  }
}

/**
 * Forward-only: databases from before account linking keep one (issuer, subject) per user in
 * `user_identities`. Every such identity came from the generic OIDC provider.
 */
function migrateIdentities(db: Db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user_identities'").get()) return;
  db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO identities (id, user_id, issuer, subject, provider, name, created_at)
       SELECT lower(hex(randomblob(16))), i.user_id, i.issuer, i.subject, CASE WHEN i.issuer = 'https://accounts.google.com' THEN 'google' ELSE 'oidc' END, u.name, ?
       FROM user_identities i JOIN users u ON u.id = i.user_id`,
    ).run(Date.now());
    db.exec("DROP TABLE user_identities");
  })();
}

/** Monotonic counter of changes to anything `/api/sync` returns. */
export function bumpRevision(db: Db): void {
  db.prepare(
    "INSERT INTO meta (key, value) VALUES ('revision', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1",
  ).run();
}

export function getRevision(db: Db): number {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'revision'").get() as { value: string } | undefined;
  return row ? Number(row.value) : 0;
}

export function openDb(path: string): Db {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  migrateIdentities(db);
  // playlists.song_ids: JSON array of song ids (order = play order).
  // setlists.entries: JSON array of {songId, note?} (a song may repeat).
  addMissingColumns(db, "playlists", { song_ids: "TEXT NOT NULL DEFAULT '[]'" });
  addMissingColumns(db, "setlists", { date: "TEXT", venue: "TEXT", entries: "TEXT NOT NULL DEFAULT '[]'" });
  db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', ?)").run(
    String(SCHEMA_VERSION),
  );
  return db;
}
