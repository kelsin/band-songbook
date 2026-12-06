import { sameTuning, type SongMeta } from "@songbook/format";

export type SetlistEntry = { song: SongMeta; note?: string };

/** A song without a duration counts as 0 and marks the total incomplete. */
export function summarizeSetlist(entries: SetlistEntry[]): {
  totalSeconds: number;
  incomplete: boolean;
  /** indices of entries whose tuning differs (by pitch) from the previous entry */
  tuningChanges: number[];
} {
  let totalSeconds = 0;
  let incomplete = false;
  const tuningChanges: number[] = [];
  entries.forEach((e, i) => {
    if (e.song.duration === undefined) incomplete = true;
    else totalSeconds += e.song.duration;
    if (i > 0 && !sameTuning(entries[i - 1]!.song.tuning, e.song.tuning)) tuningChanges.push(i);
  });
  return { totalSeconds, incomplete, tuningChanges };
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h > 0 ? 2 : 1, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
