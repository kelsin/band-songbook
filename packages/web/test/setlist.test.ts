import { parseSong, type SongMeta } from "@songbook/format";
import { describe, expect, test } from "vitest";
import { summarizeSetlist } from "../src/lib/setlist";

const meta = (extra: { tuning?: string; duration?: number } = {}): SongMeta => {
  const r = parseSong(
    `---\ntitle: T\n${extra.tuning ? `tuning: ${extra.tuning}\n` : ""}${extra.duration !== undefined ? `duration: ${extra.duration}\n` : ""}---\n\n## Intro\nhello\n`,
  );
  if (!r.ok) throw new Error("bad fixture");
  return r.song.meta;
};

describe("summarizeSetlist", () => {
  test("totals durations; a song without one counts as 0 and flags incomplete", () => {
    const r = summarizeSetlist([{ song: meta({ duration: 180 }) }, { song: meta({ duration: 200 }) }, { song: meta() }]);
    expect(r.totalSeconds).toBe(380);
    expect(r.incomplete).toBe(true);
  });
  test("complete when every song has a duration", () => {
    expect(summarizeSetlist([{ song: meta({ duration: 60 }) }]).incomplete).toBe(false);
  });
  test("reports a tuning change at the entry that differs from the previous", () => {
    expect(summarizeSetlist([{ song: meta({ tuning: "Drop D" }) }, { song: meta() }]).tuningChanges).toEqual([1]);
  });
  test("same pitches under different names report no change", () => {
    const r = summarizeSetlist([{ song: meta({ tuning: "Drop D" }) }, { song: meta({ tuning: "D2 A2 D3 G3 B3 E4" }) }]);
    expect(r.tuningChanges).toEqual([]);
  });
  test("the same song twice is allowed", () => {
    const m = meta({ duration: 100 });
    const r = summarizeSetlist([{ song: m }, { song: m, note: "reprise" }]);
    expect(r.totalSeconds).toBe(200);
    expect(r.tuningChanges).toEqual([]);
  });
});
