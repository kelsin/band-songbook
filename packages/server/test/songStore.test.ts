import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openDb } from "../src/db";
import { InvalidSongError, SongStore, VersionConflictError } from "../src/songStore";

const src = (title: string, extra = "") => `---
title: ${title}
artist: Someone
tuning: Drop D
tags: [a]
${extra}---

## Verse
[Am]Hello
`;

let dir: string;
let db: ReturnType<typeof openDb>;
let store: SongStore;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "songs-"));
  db = openDb(":memory:");
  store = new SongStore(dir, db);
});

test("create then get returns source at version 1", () => {
  const { id, version } = store.create(src("One"), "kelsin");
  expect(version).toBe(1);
  expect(store.get(id)).toEqual({ id, version: 1, source: src("One") });
  expect(fs.existsSync(path.join(dir, `${id}.song`))).toBe(true);
});

test("save bumps version and lists both revisions", () => {
  const { id } = store.create(src("One"), "a");
  expect(store.save(id, src("Two"), 1, "b")).toEqual({ version: 2 });
  expect(store.get(id).version).toBe(2);
  const revs = store.revisions(id);
  expect(revs.map((r) => [r.version, r.author])).toEqual([[1, "a"], [2, "b"]]);
  expect(typeof revs[0]!.at).toBe("string");
});

test("stale save throws VersionConflictError and leaves the file untouched", () => {
  const { id } = store.create(src("One"), "a");
  store.save(id, src("Two"), 1, "a");
  expect(() => store.save(id, src("Three"), 1, "b")).toThrow(VersionConflictError);
  expect(fs.readFileSync(path.join(dir, `${id}.song`), "utf8")).toBe(src("Two"));
  expect(store.revisions(id)).toHaveLength(2);
});

test("invalid source throws InvalidSongError with errors", () => {
  const { id } = store.create(src("One"), "a");
  try {
    store.save(id, "no header", 1, "a");
    expect.unreachable();
  } catch (e) {
    expect(e).toBeInstanceOf(InvalidSongError);
    expect((e as InvalidSongError).errors.length).toBeGreaterThan(0);
  }
  expect(() => store.create("garbage", "a")).toThrow(InvalidSongError);
  expect(store.get(id).source).toBe(src("One"));
});

test("reindex restores list from files, skipping unparseable ones", () => {
  const { id } = store.create(src("One"), "a");
  store.save(id, src("Two"), 1, "a");
  fs.writeFileSync(path.join(dir, "bad.song"), "nope");
  db.prepare("DELETE FROM songs_index").run();
  expect(store.list()).toEqual([]);
  store.reindex();
  const list = store.list();
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ id, version: 2, title: "Two", artist: "Someone", tuning: "drop-d", tags: ["a"], archived: false });
});

test("archived flag appears in list", () => {
  store.create(src("Old", "archived: true\n"), "a");
  expect(store.list()[0]!.archived).toBe(true);
});

test("get unknown id throws", () => {
  expect(() => store.get("nope")).toThrow();
});

test("reindex records hand-edited file content as a new revision", () => {
  const { id } = store.create(src("One"), "a");
  fs.writeFileSync(path.join(dir, `${id}.song`), src("Edited"));
  store.reindex();
  expect(store.get(id).version).toBe(2);
  expect(store.list()[0]!.title).toBe("Edited");
  expect(store.revisions(id).map((r) => [r.version, r.author])).toEqual([[1, "a"], [2, "reindex"]]);
  const row = db.prepare("SELECT source FROM revisions WHERE id = ? AND version = 2").get(id) as { source: string };
  expect(row.source).toBe(src("Edited"));
  expect(() => store.save(id, src("Next"), 1, "b")).toThrow(VersionConflictError);
});

test("reindex gives a file with no revisions a version 1 revision", () => {
  fs.writeFileSync(path.join(dir, "orphan.song"), src("Orphan"));
  store.reindex();
  expect(store.get("orphan").version).toBe(1);
  expect(store.revisions("orphan").map((r) => [r.version, r.author])).toEqual([[1, "reindex"]]);
});

test("reindex is idempotent when file matches latest revision", () => {
  const { id } = store.create(src("One"), "a");
  store.reindex();
  store.reindex();
  expect(store.revisions(id)).toHaveLength(1);
  expect(store.get(id).version).toBe(1);
});

afterEach(() => vi.restoreAllMocks());

const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

test("reindex skips a directory named x.song and warns", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  fs.mkdirSync(path.join(dir, "x.song"));
  fs.writeFileSync(path.join(dir, "ok.song"), src("Ok"));
  store.reindex();
  expect(store.list().map((s) => s.id)).toEqual(["ok"]);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('"x.song"'));
});

test.skipIf(isRoot)("reindex skips an unreadable file and warns", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const locked = path.join(dir, "locked.song");
  fs.writeFileSync(locked, src("Locked"));
  fs.chmodSync(locked, 0o000);
  fs.writeFileSync(path.join(dir, "ok.song"), src("Ok"));
  try {
    store.reindex();
  } finally {
    fs.chmodSync(locked, 0o600);
  }
  expect(store.list().map((s) => s.id)).toEqual(["ok"]);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('"locked.song"'));
});

test("reindex warns about a file that does not parse", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  fs.writeFileSync(path.join(dir, "bad.song"), "nope");
  store.reindex();
  expect(warn).toHaveBeenCalledWith(expect.stringMatching(/"bad\.song".*header/));
});
