import type { Tuning } from "./tuning";

export type Block =
  | { type: "text"; text: string }
  | { type: "chords"; text: string }
  | {
      type: "ly";
      instrument: "guitar" | "bass" | "piano" | "generic";
      source: string;
    };

export type Section = { title: string; roles: string[]; blocks: Block[] };

export type SongMeta = {
  title: string;
  artist?: string;
  tuning: Tuning;
  tags: string[];
  archived: boolean;
  /** seconds */
  duration?: number;
  youtube: string[];
};

export type Song = { meta: SongMeta; sections: Section[] };

export type ParseError = { line: number; message: string };

export type ParseResult =
  | { ok: true; song: Song }
  | { ok: false; errors: ParseError[] };
