import { matchesFilter, parseSong, type SmartFilter, type SongMeta } from "@songbook/format";
import type { SongRecord } from "./db";

export type SongSummary = {
  id: string;
  title: string;
  artist: string | undefined;
  tuning: string;
  tags: string[];
  archived: boolean;
  duration: number | undefined;
};

export type ListOptions = {
  query?: string;
  showArchived?: boolean;
  view?: SmartFilter;
  /** restrict to these song ids (playlist membership) */
  playlist?: string[];
};

type Parsed = { summary: SongSummary; meta: SongMeta };

function parseRecord(r: SongRecord): Parsed | null {
  const parsed = parseSong(r.source);
  if (!parsed.ok) return null;
  const m = parsed.song.meta;
  return {
    meta: m,
    summary: {
      id: r.id,
      title: m.title,
      artist: m.artist,
      tuning: m.tuning.name,
      tags: m.tags,
      archived: m.archived,
      duration: m.duration,
    },
  };
}

/** A malformed filter matches nothing rather than throwing. */
function safeMatch(meta: SongMeta, view: SmartFilter): boolean {
  try {
    return matchesFilter(meta, view);
  } catch {
    return false;
  }
}

export function listSongs(records: SongRecord[], opts: ListOptions = {}): SongSummary[] {
  const q = (opts.query ?? "").trim().toLowerCase();
  const ids = opts.playlist ? new Set(opts.playlist) : null;
  const out: SongSummary[] = [];
  for (const r of records) {
    if (ids && !ids.has(r.id)) continue;
    const p = parseRecord(r);
    if (!p) continue;
    const s = p.summary;
    if (!opts.showArchived && s.archived) continue;
    if (opts.view && !safeMatch(p.meta, opts.view)) continue;
    if (q && ![s.title, s.artist ?? "", ...s.tags].some((f) => f.toLowerCase().includes(q))) continue;
    out.push(s);
  }
  return out.sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()));
}

/** Display label for a normalised tuning name ("drop-d" -> "Drop D"). */
export function tuningLabel(name: string): string {
  if (name === "dadgad") return "DADGAD";
  return name.replace(/-/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase());
}
