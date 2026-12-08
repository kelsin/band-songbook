import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseSong, type Song } from "@songbook/format";
import { beforeEach, expect, test, vi } from "vitest";
import { openDb } from "../src/db";
import { SongStore, VersionConflictError } from "../src/songStore";

vi.mock("../src/lilypond", () => ({
  renderBlock: vi.fn(),
  renderChordDiagram: vi.fn(),
}));
import { renderBlock, renderChordDiagram } from "../src/lilypond";
import { createRenderPipeline, RenderStore, renderSong, type SongRenders } from "../src/renderPipeline";

const rb = vi.mocked(renderBlock);
const rc = vi.mocked(renderChordDiagram);

const source = (ly = "c'4") => `---
title: T
tuning: Standard
---

## Intro
text

## Verse
[Am]Hello [G]there

\`\`\`ly guitar
${ly}
\`\`\`
`;

function song(src = source()): Song {
  const r = parseSong(src);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.song;
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "rp-"));
  rb.mockReset();
  rc.mockReset();
  rb.mockImplementation(async () => ({ ok: true, staff: "<svg/>" }));
  rc.mockImplementation(async (c) => ({ ok: true, svg: `<svg>${c}</svg>` }));
});

test("renders ly blocks and chords", async () => {
  const s = song();
  const idx = s.sections.findIndex((x) => x.blocks.some((b) => b.type === "ly"));
  const r = await renderSong(s);
  const key = `${idx}:${s.sections[idx]!.blocks.findIndex((b) => b.type === "ly")}`;
  expect(r.blocks[key]!.ok).toBe(true);
  expect(Object.keys(r.blocks)).toEqual([key]);
  expect(Object.keys(r.chords).sort()).toEqual(["Am", "G"]);
});

test("failing block and failing chord are recorded without failing the render", async () => {
  rb.mockRejectedValueOnce(new Error("boom"));
  rc.mockImplementation(async (c) => (c === "G" ? { ok: false, error: "no voicing" } : { ok: true, svg: "x" }));
  const r = await renderSong(song());
  expect(Object.values(r.blocks)).toEqual([{ ok: false, error: "boom" }]);
  expect(Object.keys(r.chords)).toEqual(["Am"]);
  expect(r.chordErrors).toEqual({ G: "no voicing" });
});

test("RenderStore.get treats a malformed or wrongly shaped file as missing", () => {
  const rs = new RenderStore(dir);
  const file = path.join(dir, "renders", "x.json");
  for (const bad of ["{not json", "[]", "null", '"x"', '{"blocks":{},"chords":{}}', '{"blocks":[],"chords":{},"chordErrors":{}}', '{"blocks":{},"chords":{},"chordErrors":{},"forVersion":"1"}']) {
    fs.writeFileSync(file, bad);
    expect(rs.get("x"), bad).toBeUndefined();
  }
  // renders stored before versions were recorded are still readable (and treated as stale by callers)
  fs.writeFileSync(file, '{"blocks":{},"chords":{},"chordErrors":{}}');
  expect(rs.get("x")).toEqual({ blocks: {}, chords: {}, chordErrors: {} });
});

test("renderAndStore records the song version it rendered", async () => {
  const rs = new RenderStore(dir);
  const pipe = createRenderPipeline(rs);
  await pipe.renderAndStore("id", song(), 7);
  expect(rs.get("id")!.forVersion).toBe(7);
});

test("RenderStore round-trips and returns undefined when missing", () => {
  const rs = new RenderStore(dir);
  expect(rs.get("x")).toBeUndefined();
  const v: SongRenders = { blocks: {}, chords: { Am: "s" }, chordErrors: {} };
  rs.write("x", v);
  expect(rs.get("x")).toEqual(v);
  expect(fs.existsSync(path.join(dir, "renders", "x.json"))).toBe(true);
});

test("saving through SongStore with onSaved writes the renders file", async () => {
  const rs = new RenderStore(dir);
  const pipe = createRenderPipeline(rs);
  const store = new SongStore(path.join(dir, "songs"), openDb(":memory:"), pipe.onSaved);
  const { id, version } = store.create(source(), "a");
  await pipe.idle();
  expect(Object.keys(rs.get(id)!.chords).sort()).toEqual(["Am", "G"]);
  expect(rs.get(id)!.forVersion).toBe(1);
  rc.mockClear();
  store.save(id, source("d'4"), version, "a");
  await pipe.idle();
  expect(rs.get(id)!.forVersion).toBe(2);
  expect(rc).toHaveBeenCalled();
  expect(rb).toHaveBeenLastCalledWith("guitar", "d'4", expect.anything());
});

test("hook is not called for conflicts and its errors do not reach the caller", () => {
  const hook = vi.fn(() => {
    throw new Error("hook");
  });
  const store = new SongStore(path.join(dir, "songs"), openDb(":memory:"), hook);
  const { id } = store.create(source(), "a");
  expect(hook).toHaveBeenCalledTimes(1);
  expect(() => store.save(id, source(), 99, "a")).toThrow(VersionConflictError);
  expect(hook).toHaveBeenCalledTimes(1);
});

test("an older in-flight render never overwrites a newer one", async () => {
  const rs = new RenderStore(dir);
  const gates: Array<() => void> = [];
  const fake = (tag: string) => (): Promise<SongRenders> =>
    new Promise((res) => gates.push(() => res({ blocks: {}, chords: { [tag]: tag }, chordErrors: {} })));
  let n = 0;
  const pipe = createRenderPipeline(rs, { renderSong: (() => fake(n++ === 0 ? "old" : "new")()) as never });
  const s = song();
  const a = pipe.renderAndStore("id", s, 1);
  const b = pipe.renderAndStore("id", s, 2);
  gates[1]!(); // newer finishes first
  await b;
  gates[0]!(); // older finishes later
  await a;
  await pipe.idle();
  expect(rs.get("id")).toMatchObject({ chords: { new: "new" }, forVersion: 2 });
});

test("a renderer outage is not stored as a fresh render", async () => {
  const rs = new RenderStore(dir);
  const pipe = createRenderPipeline(rs);
  rb.mockResolvedValueOnce({ ok: false, error: "Renderer unavailable" });
  rc.mockResolvedValue({ ok: true, svg: "x" });
  await pipe.renderAndStore("id", song(), 3);
  expect(rs.get("id")).toBeUndefined(); // so the boot backfill picks it up again

  // an older render stays in place (the web shows it as pending for the new version)
  rb.mockResolvedValueOnce({ ok: true, staff: "s" });
  await pipe.renderAndStore("id", song(), 3);
  rb.mockResolvedValueOnce({ ok: false, error: "Renderer unavailable" });
  await pipe.renderAndStore("id", song(), 4);
  expect(rs.get("id")!.forVersion).toBe(3);

  // a chord outage counts too
  rb.mockResolvedValue({ ok: true, staff: "s" });
  rc.mockResolvedValueOnce({ ok: false, error: "Renderer unavailable" });
  await pipe.renderAndStore("id", song(), 5);
  expect(rs.get("id")!.forVersion).toBe(3);
});

test("a real render error is still stored", async () => {
  const rs = new RenderStore(dir);
  rb.mockResolvedValueOnce({ ok: false, error: "bad note" });
  rc.mockResolvedValue({ ok: true, svg: "x" });
  await createRenderPipeline(rs).renderAndStore("id", song(), 1);
  expect(rs.get("id")!.forVersion).toBe(1);
});
