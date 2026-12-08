import type { SmartFilter } from "@songbook/format";
import { parseTuning } from "@songbook/format";
import { type SongSummary, tuningLabel } from "./library";

export type SmartView = { name: string; filter: SmartFilter };

const KEY = "songbook.smartViews";

function store(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

const FIELDS = ["tuning", "tag", "archived", "title", "artist"];

function isPredicate(p: unknown): boolean {
  if (typeof p !== "object" || p === null) return false;
  const { field, op, value } = p as Record<string, unknown>;
  if (typeof field !== "string" || !FIELDS.includes(field)) return false;
  if (op !== "is" && op !== "not") return false;
  return field === "archived" ? typeof value === "boolean" : typeof value === "string";
}

const isView = (v: unknown): v is SmartView => {
  if (typeof v !== "object" || v === null) return false;
  const { name, filter } = v as Record<string, unknown>;
  const all = (filter as { all?: unknown } | null | undefined)?.all;
  return typeof name === "string" && Array.isArray(all) && all.every(isPredicate);
};

export function listSavedViews(): SmartView[] {
  try {
    const raw = store()?.getItem(KEY);
    if (!raw) return [];
    const data: unknown = JSON.parse(raw);
    return Array.isArray(data) ? data.filter(isView) : [];
  } catch {
    return [];
  }
}

function write(views: SmartView[]): void {
  try {
    store()?.setItem(KEY, JSON.stringify(views));
  } catch {
    // storage full or unavailable: the view just isn't saved
  }
}

/** Adds a view, replacing any saved view with the same name. */
export function addView(view: SmartView): void {
  write([...listSavedViews().filter((v) => v.name !== view.name), view]);
}

export function removeView(name: string): void {
  write(listSavedViews().filter((v) => v.name !== name));
}

/** Built-ins are computed from the library and cannot be deleted. */
export function builtInViews(songs: SongSummary[]): SmartView[] {
  // one entry per distinct set of pitches, whatever the tuning is called
  const byPitches = new Map<string, string>();
  for (const s of songs) byPitches.set(parseTuning(s.tuning).strings.join(" "), s.tuning);
  const tunings = [...byPitches.values()].sort((a, b) => tuningLabel(a).localeCompare(tuningLabel(b)));
  return [
    ...tunings.map((t) => ({
      name: `Tuning: ${tuningLabel(t)}`,
      filter: { all: [{ field: "tuning" as const, op: "is" as const, value: t }] },
    })),
    { name: "Learning", filter: { all: [{ field: "tag", op: "is", value: "learning" }] } },
    { name: "Currently practising", filter: { all: [{ field: "tag", op: "is", value: "current" }] } },
  ];
}
