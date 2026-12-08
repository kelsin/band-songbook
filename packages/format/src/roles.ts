import type { Section, Song } from "./types";

export function visibleSections(song: Song, viewAs: string[] | "all"): Section[] {
  if (viewAs === "all") return song.sections;
  return song.sections.filter(
    (s) => s.roles.length === 0 || s.roles.some((r) => viewAs.includes(r)),
  );
}
