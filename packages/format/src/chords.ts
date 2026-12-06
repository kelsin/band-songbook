import type { Song } from "./types";

export function extractChords(song: Song): string[] {
  const seen = new Set<string>();
  for (const section of song.sections) {
    for (const block of section.blocks) {
      if (block.type !== "chords") continue;
      for (const m of block.text.matchAll(/\[([^\]]+)\]/g)) seen.add(m[1]!);
    }
  }
  return [...seen];
}
