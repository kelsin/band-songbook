import {
  getMeta,
  type LibraryDb,
  type Me,
  openLibrary,
  type Playlist,
  type Setlist,
  type SongErrors,
  type SongRecord,
  STORES,
} from "./db";

export type SyncResult =
  | { ok: true; revision: number }
  | { ok: false; reason: "offline" | "unauthorized" | "error" };

type SyncPayload = {
  revision: number;
  songs: SongRecord[];
  playlists: Playlist[];
  setlists: Setlist[];
  roles: string[];
  me: Me;
  errors: SongErrors[];
};

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
const isRevision = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isStrings = (x: unknown): boolean => Array.isArray(x) && x.every((s) => typeof s === "string");
const arrayOf = (x: unknown, ok: (r: Record<string, unknown>) => boolean): boolean =>
  Array.isArray(x) && x.every((r) => isObject(r) && ok(r));
/** Every record we key by `id` must have a string id, or the put would fail mid-transaction. */
const hasId = (r: Record<string, unknown>) => typeof r.id === "string";

const isSong = (s: Record<string, unknown>) =>
  hasId(s) &&
  typeof s.version === "number" &&
  typeof s.source === "string" &&
  (s.renders === null ||
    (isObject(s.renders) &&
      isObject(s.renders.blocks) &&
      isObject(s.renders.chords) &&
      // absent in renders stored before versions were recorded: treated as stale
      (s.renders.forVersion === undefined || typeof s.renders.forVersion === "number")));

const isMe = (m: unknown) =>
  isObject(m) &&
  typeof m.id === "string" &&
  typeof m.name === "string" &&
  typeof m.isAdmin === "boolean" &&
  isStrings(m.roles);

function isPayload(x: unknown): x is SyncPayload {
  return (
    isObject(x) &&
    isRevision(x.revision) &&
    arrayOf(x.songs, isSong) &&
    arrayOf(x.playlists, hasId) &&
    arrayOf(x.setlists, hasId) &&
    isStrings(x.roles) &&
    isMe(x.me) &&
    arrayOf(x.errors, (e) => hasId(e) && Array.isArray(e.errors))
  );
}

type Fetched = { ok: true; body: unknown } | { ok: false; reason: "offline" | "unauthorized" | "error" };

/** GET a JSON body in full. Nothing here touches the cache. */
async function getJson(fetchImpl: typeof fetch, url: string): Promise<Fetched> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { ok: false, reason: "offline" };
  let res: Response;
  try {
    res = await fetchImpl(url, { credentials: "same-origin", cache: "no-store" });
  } catch {
    return { ok: false, reason: "offline" };
  }
  if (res.status === 401) return { ok: false, reason: "unauthorized" };
  if (!res.ok) return { ok: false, reason: "error" };
  try {
    return { ok: true, body: await res.json() };
  } catch {
    return { ok: false, reason: "error" };
  }
}

/**
 * Replace every store in one transaction: either all of it lands or none of it
 * does. A failed request (or a put that throws synchronously) does not abort an
 * IndexedDB transaction by itself, so any error aborts it explicitly; otherwise
 * it would auto-commit with the stores cleared and only some records written.
 */
async function replaceAll(db: LibraryDb, data: SyncPayload): Promise<void> {
  const tx = db.transaction(STORES, "readwrite");
  // tx.done rejects once aborted; that rejection is expected, not unhandled.
  tx.done.catch(() => {});
  // Requests already issued when a later put throws reject on abort too.
  const pending: Promise<unknown>[] = [];
  const track = (p: Promise<unknown>) => {
    p.catch(() => {});
    pending.push(p);
  };
  try {
    const songs = tx.objectStore("songs");
    const playlists = tx.objectStore("playlists");
    const setlists = tx.objectStore("setlists");
    const meta = tx.objectStore("meta");
    for (const store of [songs, playlists, setlists, meta]) track(store.clear());
    for (const s of data.songs) track(songs.put(s));
    for (const p of data.playlists) track(playlists.put(p));
    for (const s of data.setlists) track(setlists.put(s));
    track(meta.put(data.revision, "revision"));
    track(meta.put(data.roles, "roles"));
    track(meta.put(data.me, "me"));
    track(meta.put(data.errors, "errors"));
    track(meta.put(Date.now(), "syncedAt"));
    await Promise.all(pending);
  } catch (err) {
    try {
      tx.abort();
    } catch {
      // already finished or aborted
    }
    throw err;
  }
  await tx.done;
}

async function withLibrary<T>(fn: (db: LibraryDb) => Promise<T>): Promise<T> {
  const db = await openLibrary();
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

/**
 * Download the whole library and swap it into IndexedDB. The response is
 * fetched, parsed and validated before anything is written, and the write is a
 * single transaction, so any failure leaves the previous cache as it was.
 */
export async function syncNow(fetchImpl: typeof fetch = fetch): Promise<SyncResult> {
  const fetched = await getJson(fetchImpl, "/api/sync");
  if (!fetched.ok) return fetched;
  const data = fetched.body;
  if (!isPayload(data)) return { ok: false, reason: "error" };
  try {
    await withLibrary((db) => replaceAll(db, data));
  } catch {
    return { ok: false, reason: "error" };
  }
  return { ok: true, revision: data.revision };
}

/** Run a full sync only when the server's revision differs from the cached one. */
export async function syncIfStale(fetchImpl: typeof fetch = fetch): Promise<SyncResult> {
  const fetched = await getJson(fetchImpl, "/api/sync/revision");
  if (!fetched.ok) return fetched;
  const body = fetched.body;
  if (!isObject(body) || !isRevision(body.revision)) return { ok: false, reason: "error" };
  let cached: number | undefined;
  try {
    cached = await withLibrary((db) => getMeta(db, "revision"));
  } catch {
    return { ok: false, reason: "error" };
  }
  if (cached === body.revision) return { ok: true, revision: cached };
  return syncNow(fetchImpl);
}
