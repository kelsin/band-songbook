import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openLibrary, readStatus } from "../src/lib/db";
import { syncIfStale, syncNow } from "../src/lib/sync";
import { pollWhilePending } from "../src/lib/syncState";

const song = (id: string, version = 1) => ({
  id,
  version,
  source: `title: ${id}\n`,
  renders: { blocks: {}, chords: {}, chordErrors: {} },
});

const payload = (revision: number, ids: string[]) => ({
  revision,
  songs: ids.map((id) => song(id)),
  playlists: [{ id: "p1", name: "Practice", songIds: ids }],
  setlists: [{ id: "s1", name: "Gig", entries: ids.map((songId) => ({ songId })) }],
  roles: ["guitar"],
  me: { id: "u1", name: "Alice", isAdmin: true, roles: ["guitar"] },
  errors: [{ id: "broken", errors: [{ message: "bad" }] }],
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fetchReturning = (...responses: (() => Response | Promise<Response>)[]) => {
  const fn = vi.fn<typeof fetch>();
  for (const r of responses) fn.mockImplementationOnce(async () => r());
  return fn;
};

async function songIds(): Promise<string[]> {
  const db = await openLibrary();
  try {
    return (await db.getAll("songs")).map((s) => s.id).sort();
  } finally {
    db.close();
  }
}

async function seed(): Promise<void> {
  const result = await syncNow(fetchReturning(() => json(payload(5, ["a", "b"]))));
  expect(result).toEqual({ ok: true, revision: 5 });
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe("syncNow", () => {
  test("a successful sync fills every store and records the revision", async () => {
    const fetchImpl = fetchReturning(() => json(payload(5, ["a", "b"])));
    expect(await syncNow(fetchImpl)).toEqual({ ok: true, revision: 5 });
    expect(fetchImpl).toHaveBeenCalledWith("/api/sync", expect.anything());

    const db = await openLibrary();
    expect(await db.get("songs", "a")).toEqual(song("a"));
    expect(await db.count("songs")).toBe(2);
    expect(await db.get("playlists", "p1")).toEqual({ id: "p1", name: "Practice", songIds: ["a", "b"] });
    expect(await db.count("setlists")).toBe(1);
    expect(await db.get("meta", "revision")).toBe(5);
    expect(await db.get("meta", "roles")).toEqual(["guitar"]);
    expect(await db.get("meta", "me")).toMatchObject({ name: "Alice" });
    expect(await db.get("meta", "errors")).toHaveLength(1);
    expect(typeof (await db.get("meta", "syncedAt"))).toBe("number");
    const status = await readStatus(db);
    expect(status).toMatchObject({ revision: 5, songCount: 2 });
    db.close();
  });

  test("a body that fails midway leaves the previous cache intact", async () => {
    await seed();
    const truncated = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"revision":6,"songs":[{"id":"c"'));
            controller.error(new TypeError("connection reset"));
          },
        }),
        { status: 200 },
      );
    expect(await syncNow(fetchReturning(truncated))).toEqual({ ok: false, reason: "error" });
    expect(await songIds()).toEqual(["a", "b"]);
    const db = await openLibrary();
    expect(await db.get("songs", "a")).toEqual(song("a"));
    expect(await db.get("meta", "revision")).toBe(5);
    db.close();
  });

  test("a non-JSON body leaves the cache intact", async () => {
    await seed();
    const html = () => new Response("<html>oops</html>", { status: 200 });
    expect(await syncNow(fetchReturning(html))).toEqual({ ok: false, reason: "error" });
    expect(await songIds()).toEqual(["a", "b"]);
  });

  test("a response missing songs leaves the cache intact", async () => {
    await seed();
    const { songs: _songs, ...missing } = payload(6, ["c"]);
    expect(await syncNow(fetchReturning(() => json(missing)))).toEqual({ ok: false, reason: "error" });
    expect(await songIds()).toEqual(["a", "b"]);
  });

  test("a song without an id is rejected before anything is written", async () => {
    await seed();
    const bad = payload(6, ["c"]);
    bad.songs.push({ version: 1, source: "", renders: null } as unknown as ReturnType<typeof song>);
    expect(await syncNow(fetchReturning(() => json(bad)))).toEqual({ ok: false, reason: "error" });
    expect(await songIds()).toEqual(["a", "b"]);
  });

  test("a put that throws midway aborts the whole write, leaving every store intact", async () => {
    await seed();
    const realPut = IDBObjectStore.prototype.put;
    let songPuts = 0;
    const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["put"]>
    ) {
      if (this.name === "songs" && ++songPuts === 2) throw new DOMException("boom", "DataError");
      return realPut.apply(this, args);
    });
    try {
      expect(await syncNow(fetchReturning(() => json(payload(6, ["c", "d", "e"]))))).toEqual({
        ok: false,
        reason: "error",
      });
    } finally {
      spy.mockRestore();
    }
    expect(await songIds()).toEqual(["a", "b"]);
    const db = await openLibrary();
    expect(await db.get("playlists", "p1")).toEqual({ id: "p1", name: "Practice", songIds: ["a", "b"] });
    expect(await db.count("setlists")).toBe(1);
    expect(await db.get("meta", "revision")).toBe(5);
    db.close();
  });

  const malformed: [string, (p: ReturnType<typeof payload>) => unknown][] = [
    ["a song missing source", (p) => ({ ...p, songs: [{ ...p.songs[0], source: undefined }] })],
    ["a song whose renders lack blocks", (p) => ({ ...p, songs: [{ ...p.songs[0], renders: {} }] })],
    [
      "a song whose renders have a non-numeric forVersion",
      (p) => ({ ...p, songs: [{ ...p.songs[0], renders: { ...p.songs[0]!.renders, forVersion: "1" } }] }),
    ],
    ["a me missing isAdmin", (p) => ({ ...p, me: { id: "u1", name: "Alice", roles: [] } })],
    ["non-string roles", (p) => ({ ...p, roles: [1] })],
    ["errors entries without an errors array", (p) => ({ ...p, errors: [{ id: "x" }] })],
  ];
  test.each(malformed)("%s is rejected and leaves the cache intact", async (_name, mutate) => {
    await seed();
    const body = mutate(payload(6, ["c"]));
    expect(await syncNow(fetchReturning(() => json(body)))).toEqual({ ok: false, reason: "error" });
    expect(await songIds()).toEqual(["a", "b"]);
  });

  test("renders keep their forVersion; renders without one are still accepted", async () => {
    const body = payload(7, ["a", "b"]);
    body.songs[0] = { ...body.songs[0]!, renders: { ...body.songs[0]!.renders, forVersion: 1 } as never };
    expect(await syncNow(fetchReturning(() => json(body)))).toEqual({ ok: true, revision: 7 });
    const db = await openLibrary();
    expect((await db.get("songs", "a"))?.renders?.forVersion).toBe(1);
    expect((await db.get("songs", "b"))?.renders).toEqual({ blocks: {}, chords: {}, chordErrors: {} });
    db.close();
  });

  test("a 500 returns error and leaves the cache intact", async () => {
    await seed();
    expect(await syncNow(fetchReturning(() => json({ error: "boom" }, 500)))).toEqual({
      ok: false,
      reason: "error",
    });
    expect(await songIds()).toEqual(["a", "b"]);
  });

  test("a 401 returns unauthorized and leaves the cache intact", async () => {
    await seed();
    expect(await syncNow(fetchReturning(() => json({ error: "unauthorized" }, 401)))).toEqual({
      ok: false,
      reason: "unauthorized",
    });
    expect(await songIds()).toEqual(["a", "b"]);
  });

  test("a fetch that throws returns offline and leaves the cache intact", async () => {
    await seed();
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await syncNow(fetchImpl)).toEqual({ ok: false, reason: "offline" });
    expect(await songIds()).toEqual(["a", "b"]);
  });

  test("a second sync fully replaces the cache, removing songs gone from the server", async () => {
    await seed();
    const next = payload(7, ["b", "c"]);
    next.playlists = [];
    expect(await syncNow(fetchReturning(() => json(next)))).toEqual({ ok: true, revision: 7 });
    expect(await songIds()).toEqual(["b", "c"]);
    const db = await openLibrary();
    expect(await db.count("playlists")).toBe(0);
    expect(await db.get("meta", "revision")).toBe(7);
    db.close();
  });
});

describe("syncIfStale", () => {
  test("skips the full sync when the server revision matches the cache", async () => {
    await seed();
    const fetchImpl = fetchReturning(() => json({ revision: 5 }));
    expect(await syncIfStale(fetchImpl)).toEqual({ ok: true, revision: 5 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith("/api/sync/revision", expect.anything());
  });

  test("runs a full sync when the server revision differs", async () => {
    await seed();
    const fetchImpl = fetchReturning(
      () => json({ revision: 6 }),
      () => json(payload(6, ["z"])),
    );
    expect(await syncIfStale(fetchImpl)).toEqual({ ok: true, revision: 6 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(await songIds()).toEqual(["z"]);
  });

  test("reports unauthorized and offline from the revision check", async () => {
    expect(await syncIfStale(fetchReturning(() => json({}, 401)))).toEqual({
      ok: false,
      reason: "unauthorized",
    });
    const offline = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await syncIfStale(offline)).toEqual({ ok: false, reason: "offline" });
  });
});

describe("pollWhilePending", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("syncs every interval while pending, and not while nothing is pending", async () => {
    let pending = true;
    const sync = vi.fn(async () => {});
    const stop = pollWhilePending(async () => pending, sync, { ms: 5000, max: 10 });
    expect(sync).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sync).toHaveBeenCalledTimes(2);
    pending = false;
    await vi.advanceTimersByTimeAsync(20000);
    expect(sync).toHaveBeenCalledTimes(2);
    pending = true; // e.g. someone else saved the song meanwhile
    await vi.advanceTimersByTimeAsync(5000);
    expect(sync).toHaveBeenCalledTimes(3);
    stop();
  });

  test("is bounded, keeps going after a failed sync, and stops when told", async () => {
    const sync = vi.fn(async () => {
      throw new Error("offline");
    });
    pollWhilePending(async () => true, sync, { ms: 1000, max: 3 });
    await vi.advanceTimersByTimeAsync(10000);
    expect(sync).toHaveBeenCalledTimes(3);

    const sync2 = vi.fn(async () => {});
    const stop = pollWhilePending(async () => true, sync2, { ms: 1000, max: 3 });
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    await vi.advanceTimersByTimeAsync(10000);
    expect(sync2).toHaveBeenCalledTimes(1);
  });
});
