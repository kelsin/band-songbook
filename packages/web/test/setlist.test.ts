import { parseSong, type SongMeta } from "@songbook/format";
import { describe, expect, test } from "vitest";
import {
  addEntry,
  elapsedMs,
  formatClock,
  moveEntry,
  newTimer,
  pauseTimer,
  removeEntry,
  setlistBody,
  setNote,
  startTimer,
  summarizeSetlist,
} from "../src/lib/setlist";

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

describe("unsynced songs", () => {
  test("a missing song flags incomplete and tuning changes use original indices across the gap", () => {
    const r = summarizeSetlist([{ song: meta({ tuning: "Drop D", duration: 60 }) }, { song: undefined }, { song: meta({ duration: 60 }) }]);
    expect(r.missing).toBe(1);
    expect(r.incomplete).toBe(true);
    expect(r.totalSeconds).toBe(120);
    expect(r.tuningChanges).toEqual([2]);
  });
  test("no missing songs and all durations is complete", () => {
    const r = summarizeSetlist([{ song: meta({ duration: 1 }) }]);
    expect(r.missing).toBe(0);
    expect(r.incomplete).toBe(false);
  });
});

describe("play timer", () => {
  test("start, pause, resume, reset", () => {
    let t = startTimer(newTimer(), 1000);
    expect(elapsedMs(t, 1000)).toBe(0);
    t = pauseTimer(t, 4000);
    expect(elapsedMs(t, 99999)).toBe(3000);
    t = startTimer(t, 10000);
    expect(elapsedMs(t, 12000)).toBe(5000);
    expect(elapsedMs(newTimer(), 12000)).toBe(0);
  });
  test("no drift when ticks are skipped", () => {
    const t = startTimer(newTimer(), 0);
    expect(elapsedMs(t, 600000)).toBe(600000);
  });
});

describe("formatClock", () => {
  test("pads seconds, and minutes only past an hour", () => {
    expect(formatClock(5)).toBe("0:05");
    expect(formatClock(65)).toBe("1:05");
    expect(formatClock(3599)).toBe("59:59");
    expect(formatClock(3600)).toBe("1:00:00");
    expect(formatClock(3725)).toBe("1:02:05");
  });
});

describe("editing entries", () => {
  const e = [{ songId: "a" }, { songId: "b", note: "capo 2" }, { songId: "c" }];
  test("addEntry appends, and the same song may appear twice", () => {
    expect(addEntry(e, "a")).toEqual([...e, { songId: "a" }]);
    expect(e).toHaveLength(3);
  });
  test("moveEntry swaps with a neighbour and keeps notes with their entry", () => {
    expect(moveEntry(e, 1, -1)).toEqual([{ songId: "b", note: "capo 2" }, { songId: "a" }, { songId: "c" }]);
    expect(moveEntry(e, 1, 1)).toEqual([{ songId: "a" }, { songId: "c" }, { songId: "b", note: "capo 2" }]);
  });
  test("moveEntry past either end changes nothing", () => {
    expect(moveEntry(e, 0, -1)).toEqual(e);
    expect(moveEntry(e, 2, 1)).toEqual(e);
  });
  test("removeEntry removes only that position", () => {
    expect(removeEntry([...e, { songId: "a" }], 0)).toEqual([{ songId: "b", note: "capo 2" }, { songId: "c" }, { songId: "a" }]);
  });
  test("setNote trims, and a blank note removes it", () => {
    expect(setNote(e, 0, "  segue  ")[0]).toEqual({ songId: "a", note: "segue" });
    expect(setNote(e, 1, "   ")[1]).toEqual({ songId: "b" });
    expect(e[1]).toEqual({ songId: "b", note: "capo 2" });
  });
});

describe("setlistBody", () => {
  test("matches the server's shape: trimmed, blanks left out, no id or extra entry fields", () => {
    const cached = {
      id: "x",
      name: " Gig ",
      date: " ",
      venue: " Pub ",
      entries: [{ songId: "a", note: "" }, { songId: "b", note: " n ", extra: 1 } as never],
    };
    const body = setlistBody(cached);
    expect(body).toEqual({ name: "Gig", venue: "Pub", entries: [{ songId: "a" }, { songId: "b", note: "n" }] });
  });
});
