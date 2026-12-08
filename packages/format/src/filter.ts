import { parseTuning, sameTuning } from "./tuning";
import type { SongMeta } from "./types";

export type Predicate = {
  field: "tuning" | "tag" | "archived" | "title" | "artist";
  op: "is" | "not";
  value: string | boolean;
};

export type SmartFilter = { all: Predicate[] };

function contains(haystack: string | undefined, needle: string | boolean): boolean {
  if (haystack === undefined) return false;
  return haystack.toLowerCase().includes(String(needle).toLowerCase());
}

function isMatch(meta: SongMeta, p: Predicate): boolean {
  switch (p.field) {
    case "tuning":
      try {
        return sameTuning(meta.tuning, parseTuning(String(p.value)));
      } catch {
        return false;
      }
    case "tag":
      return meta.tags.includes(String(p.value));
    case "archived":
      return meta.archived === p.value;
    case "title":
      return contains(meta.title, p.value);
    case "artist":
      return contains(meta.artist, p.value);
  }
}

export function matchesFilter(meta: SongMeta, filter: SmartFilter): boolean {
  return filter.all.every((p) => {
    // unparseable tuning: `is` matches nothing, `not` matches everything
    const m = isMatch(meta, p);
    return p.op === "is" ? m : !m;
  });
}
