import { sameTuning, type SongMeta } from "@songbook/format";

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
