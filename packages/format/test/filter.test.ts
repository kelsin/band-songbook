import { expect, test } from "vitest";
import { matchesFilter, type SmartFilter } from "../src/filter";
import { parseTuning } from "../src/tuning";
import type { SongMeta } from "../src/types";

const meta = (o: Partial<SongMeta> = {}): SongMeta => ({
  title: "Song",
  tuning: parseTuning("standard"),
  tags: [],
  archived: false,
  youtube: [],
  ...o,
});

test("tuning is matches same pitches under another name", () => {
  const m = meta({ tuning: parseTuning("D2 A2 D3 G3 B3 E4") });
  expect(matchesFilter(m, { all: [{ field: "tuning", op: "is", value: "drop d" }] })).toBe(true);
  expect(matchesFilter(meta(), { all: [{ field: "tuning", op: "is", value: "drop d" }] })).toBe(false);
});

test("unparseable tuning: is matches nothing, not matches everything", () => {
  expect(matchesFilter(meta(), { all: [{ field: "tuning", op: "is", value: "zzz" }] })).toBe(false);
  expect(matchesFilter(meta(), { all: [{ field: "tuning", op: "not", value: "zzz" }] })).toBe(true);
});

test("tag AND archived excludes archived", () => {
  const f: SmartFilter = {
    all: [
      { field: "tag", op: "is", value: "learning" },
      { field: "archived", op: "is", value: false },
    ],
  };
  expect(matchesFilter(meta({ tags: ["learning"] }), f)).toBe(true);
  expect(matchesFilter(meta({ tags: ["learning"], archived: true }), f)).toBe(false);
});

test("tag not excludes tagged", () => {
  const f: SmartFilter = { all: [{ field: "tag", op: "not", value: "current" }] };
  expect(matchesFilter(meta({ tags: ["current"] }), f)).toBe(false);
  expect(matchesFilter(meta(), f)).toBe(true);
});

test("title/artist case-insensitive contains", () => {
  const m = meta({ title: "Hotel California", artist: "Eagles" });
  expect(matchesFilter(m, { all: [{ field: "title", op: "is", value: "CALIF" }] })).toBe(true);
  expect(matchesFilter(m, { all: [{ field: "artist", op: "not", value: "eag" }] })).toBe(false);
  expect(matchesFilter(meta(), { all: [{ field: "artist", op: "is", value: "x" }] })).toBe(false);
  expect(matchesFilter(meta(), { all: [{ field: "artist", op: "not", value: "x" }] })).toBe(true);
});

test("empty all matches everything", () => {
  expect(matchesFilter(meta(), { all: [] })).toBe(true);
});
