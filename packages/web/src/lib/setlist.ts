import { sameTuning, type SongMeta } from "@songbook/format";
import type { Setlist } from "./db";

/** `song` is undefined when the entry's song is not in the cache. */
export type SetlistEntry = { song: SongMeta | undefined; note?: string };

/**
 * A song without a duration counts as 0 and marks the total incomplete; so does
 * an entry whose song is not synced. `tuningChanges` holds original entry indices
 * whose tuning differs (by pitch) from the previous synced entry.
 */
export function summarizeSetlist(entries: SetlistEntry[]): {
  totalSeconds: number;
  incomplete: boolean;
  missing: number;
  tuningChanges: number[];
} {
  let totalSeconds = 0;
  let incomplete = false;
  let missing = 0;
  const tuningChanges: number[] = [];
  let prev: SongMeta | undefined;
  entries.forEach((e, i) => {
    if (!e.song) {
      missing++;
      incomplete = true;
      return;
    }
    if (e.song.duration === undefined) incomplete = true;
    else totalSeconds += e.song.duration;
    if (prev && !sameTuning(prev.tuning, e.song.tuning)) tuningChanges.push(i);
    prev = e.song;
  });
  return { totalSeconds, incomplete, missing, tuningChanges };
}

export type PlayTimer = { startedAt: number | null; accumulatedMs: number };
export const newTimer = (): PlayTimer => ({ startedAt: null, accumulatedMs: 0 });
export const startTimer = (t: PlayTimer, now: number): PlayTimer => (t.startedAt === null ? { ...t, startedAt: now } : t);
export const pauseTimer = (t: PlayTimer, now: number): PlayTimer =>
  t.startedAt === null ? t : { startedAt: null, accumulatedMs: t.accumulatedMs + (now - t.startedAt) };
/** Derived from timestamps, so skipped or throttled ticks lose nothing. */
export const elapsedMs = (t: PlayTimer, now: number): number =>
  t.accumulatedMs + (t.startedAt === null ? 0 : Math.max(0, now - t.startedAt));

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h > 0 ? 2 : 1, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

// ---- editing (each returns a new array; the caller saves the whole set list) ----

export type Entry = Setlist["entries"][number];
/** Request body of POST and PUT /api/setlists. */
export type SetlistBody = { name: string; date?: string; venue?: string; entries: Entry[] };

export const addEntry = (entries: Entry[], songId: string): Entry[] => [...entries, { songId }];

/** Swap entry `i` with its neighbour `i + d`; out of range changes nothing. */
export function moveEntry(entries: Entry[], i: number, d: -1 | 1): Entry[] {
  const out = [...entries];
  const j = i + d;
  if (i < 0 || i >= out.length || j < 0 || j >= out.length) return out;
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

export const removeEntry = (entries: Entry[], i: number): Entry[] => entries.filter((_, j) => j !== i);

const entry = (songId: string, note: string | undefined): Entry => {
  const n = note?.trim();
  return n ? { songId, note: n } : { songId };
};

/** A blank note removes it. */
export const setNote = (entries: Entry[], i: number, note: string): Entry[] =>
  entries.map((e, j) => (j === i ? entry(e.songId, note) : e));

/** Trimmed, with blank date/venue/notes left out and nothing the server would reject. */
export function setlistBody(s: { name: string; date?: string; venue?: string; entries: Entry[] }): SetlistBody {
  const date = s.date?.trim();
  const venue = s.venue?.trim();
  return {
    name: s.name.trim(),
    ...(date && { date }),
    ...(venue && { venue }),
    entries: s.entries.map((e) => entry(e.songId, e.note)),
  };
}
