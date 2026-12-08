import { type Block, extractChords, parseSong, visibleSections } from "@songbook/format";
import type { RenderResult, SongRecord, SongRenders } from "./db";
import type { ViewAs } from "./viewAs";

export type ReaderBlock = {
  /** "<sectionIndex>:<blockIndex>" into the ORIGINAL parsed sections */
  key: string;
  block: Block;
  /** undefined while the server has not rendered this block yet */
  render: RenderResult | undefined;
};
export type ReaderSection = { title: string; roles: string[]; blocks: ReaderBlock[] };

export type ReaderModel =
  | { parseError: string }
  | {
      parseError?: undefined;
      title: string;
      artist: string | undefined;
      tuning: string;
      tags: string[];
      youtube: string[];
      chords: string[];
      chordSvgs: Record<string, string>;
      chordErrors: Record<string, string>;
      sections: ReaderSection[];
    };

function isHttp(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * The record's renders if they were made from its current version, else null:
 * renders for an older version (or of unknown version) would show old notation.
 */
export function currentRenders(record: Pick<SongRecord, "version" | "renders">): SongRenders | null {
  return record.renders?.forVersion === record.version ? record.renders : null;
}

/** Whether the server still owes renders for this version of the song. */
export function hasPendingRenders(record: SongRecord): boolean {
  const parsed = parseSong(record.source);
  if (!parsed.ok) return false;
  const renders = currentRenders(record);
  if (!renders) return true;
  return parsed.song.sections.some((section, si) =>
    section.blocks.some((block, bi) => block.type === "ly" && !renders.blocks[`${si}:${bi}`]),
  );
}

export function buildReaderModel(record: SongRecord, viewAs: ViewAs): ReaderModel {
  const parsed = parseSong(record.source);
  if (!parsed.ok) {
    return { parseError: parsed.errors.map((e) => `Line ${e.line}: ${e.message}`).join("\n") };
  }
  const { song } = parsed;
  const renders = currentRenders(record);
  const sections = visibleSections(song, viewAs).map((section) => {
    // Render keys index the ORIGINAL sections; never use the filtered position.
    const si = song.sections.indexOf(section);
    return {
      title: section.title,
      roles: section.roles,
      blocks: section.blocks.map((block, bi) => ({
        key: `${si}:${bi}`,
        block,
        render: renders?.blocks[`${si}:${bi}`],
      })),
    };
  });
  return {
    title: song.meta.title,
    artist: song.meta.artist,
    tuning: song.meta.tuning.name,
    tags: song.meta.tags,
    youtube: song.meta.youtube.filter(isHttp),
    chords: extractChords(song),
    chordSvgs: renders?.chords ?? {},
    chordErrors: renders?.chordErrors ?? {},
    sections,
  };
}

export type ChordSegment = { chord: string; text: string };

/** Split "[Am]Hello [G]world" into chord/lyric pairs (leading lyric has chord ""). */
export function parseChordLine(line: string): ChordSegment[] {
  const out: ChordSegment[] = [];
  const re = /\[([^\]\s]+)\]/g;
  let last = 0;
  let chord = "";
  for (let m = re.exec(line); m; m = re.exec(line)) {
    const text = line.slice(last, m.index);
    if (text || chord) out.push({ chord, text });
    chord = m[1]!;
    last = m.index + m[0].length;
  }
  const tail = line.slice(last);
  if (tail || chord) out.push({ chord, text: tail });
  return out;
}
