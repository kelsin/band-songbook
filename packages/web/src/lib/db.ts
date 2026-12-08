import { type DBSchema, type IDBPDatabase, openDB } from "idb";

/** Mirrors `SongRenders` from the server's render pipeline. */
export type RenderResult = { ok: true; staff: string; tab?: string } | { ok: false; error: string };
export type SongRenders = {
  /** keyed "<sectionIndex>:<blockIndex>" */
  blocks: Record<string, RenderResult>;
  chords: Record<string, string>;
  chordErrors: Record<string, string>;
  /** Song version these were rendered from; absent in renders stored before it was recorded. */
  forVersion?: number;
};

export type SongRecord = { id: string; version: number; source: string; renders: SongRenders | null };
export type Playlist = { id: string; name: string; songIds: string[] };
export type Setlist = {
  id: string;
  name: string;
  date?: string;
  venue?: string;
  entries: { songId: string; note?: string }[];
};
export type Me = { id: string; name: string; isAdmin: boolean; roles: string[] };
export type SongErrors = { id: string; errors: unknown[] };

export type Meta = {
  revision: number;
  roles: string[];
  me: Me;
  errors: SongErrors[];
  /** epoch milliseconds of the last successful sync */
  syncedAt: number;
};
export type MetaKey = keyof Meta;

interface LibrarySchema extends DBSchema {
  songs: { key: string; value: SongRecord };
  playlists: { key: string; value: Playlist };
  setlists: { key: string; value: Setlist };
  meta: { key: MetaKey; value: Meta[MetaKey] };
}

export type LibraryDb = IDBPDatabase<LibrarySchema>;
export const STORES = ["songs", "playlists", "setlists", "meta"] as const;

export function openLibrary(name = "songbook"): Promise<LibraryDb> {
  return openDB<LibrarySchema>(name, 1, {
    upgrade(db) {
      db.createObjectStore("songs", { keyPath: "id" });
      db.createObjectStore("playlists", { keyPath: "id" });
      db.createObjectStore("setlists", { keyPath: "id" });
      db.createObjectStore("meta");
    },
  });
}

export async function getMeta<K extends MetaKey>(db: LibraryDb, key: K): Promise<Meta[K] | undefined> {
  return (await db.get("meta", key)) as Meta[K] | undefined;
}

export type LibraryStatus = {
  revision: number | undefined;
  syncedAt: number | undefined;
  songCount: number;
  me: Me | undefined;
};

export async function readStatus(db: LibraryDb): Promise<LibraryStatus> {
  const tx = db.transaction(["songs", "meta"]);
  const [revision, syncedAt, me, songCount] = await Promise.all([
    tx.objectStore("meta").get("revision") as Promise<number | undefined>,
    tx.objectStore("meta").get("syncedAt") as Promise<number | undefined>,
    tx.objectStore("meta").get("me") as Promise<Me | undefined>,
    tx.objectStore("songs").count(),
  ]);
  return { revision, syncedAt, me, songCount };
}
