import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { parseTuning } from "./tuning";
import type {
  Block,
  ParseError,
  ParseResult,
  Section,
  Song,
  SongMeta,
} from "./types";

const INSTRUMENTS = ["guitar", "bass", "piano", "generic"] as const;
const CHORD = /\[[^\]\s]+\]/;
const SECTION = /^##\s+(.+?)\s*$/;
const ROLES = /^(.*?)\s*\{roles:\s*([^}]*)\}\s*$/;
const FENCE = /^```ly(?:\s+(\S+))?\s*$/;

function parseDuration(v: unknown): number | undefined | null {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "number") return v;
  const m = /^(\d+):([0-5]\d)$/.exec(String(v).trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** A text field: numbers count as text; null when present but not text. */
function text(v: unknown): string | undefined | null {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  return null;
}

function strList(v: unknown): string[] | null {
  if (v === undefined || v === null) return [];
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.map(String);
  return null;
}

function parseHeader(
  lines: string[],
  errors: ParseError[],
): { meta?: SongMeta; end: number } {
  if (lines[0]?.trim() !== "---") {
    errors.push({ line: 1, message: "Song must start with a --- header" });
    return { end: 0 };
  }
  const close = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (close < 0) {
    errors.push({ line: 1, message: "Header is missing its closing ---" });
    return { end: 0 };
  }
  let raw: unknown;
  try {
    raw = parseYaml(lines.slice(1, close).join("\n")) ?? {};
  } catch (e) {
    errors.push({ line: 1, message: `Invalid header YAML: ${(e as Error).message}` });
    return { end: close + 1 };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    errors.push({ line: 1, message: "Header must be a YAML mapping" });
    return { end: close + 1 };
  }
  const h = raw as Record<string, unknown>;
  const before = errors.length;
  const title = text(h.title);
  if (title === null) errors.push({ line: 1, message: "title must be text" });
  else if (!title) errors.push({ line: 1, message: "Header is missing a title" });
  const artist = text(h.artist);
  if (artist === null) errors.push({ line: 1, message: "artist must be text" });
  const tags = strList(h.tags);
  if (!tags) errors.push({ line: 1, message: "tags must be a list" });
  const youtube = strList(h.youtube);
  if (!youtube) errors.push({ line: 1, message: "youtube must be a list" });
  const duration = parseDuration(h.duration);
  if (duration === null)
    errors.push({ line: 1, message: "duration must be m:ss" });
  let tuning;
  try {
    tuning = parseTuning(h.tuning === undefined ? "standard" : String(h.tuning));
  } catch (e) {
    errors.push({ line: 1, message: (e as Error).message });
  }
  if (errors.length > before) return { end: close + 1 };
  const meta: SongMeta = {
    title: title!,
    tuning: tuning!,
    tags: tags!,
    archived: h.archived === true,
    youtube: youtube!,
  };
  if (artist !== undefined && artist !== null) meta.artist = artist;
  if (duration !== undefined && duration !== null) meta.duration = duration;
  return { meta, end: close + 1 };
}

function textBlock(buf: string[], blocks: Block[]) {
  const text = buf.join("\n").trim();
  buf.length = 0;
  if (!text) return;
  blocks.push({ type: CHORD.test(text) ? "chords" : "text", text });
}

export function parseSong(source: string): ParseResult {
  const lines = source.split(/\r?\n/);
  const errors: ParseError[] = [];
  const { meta, end } = parseHeader(lines, errors);
  const sections: Section[] = [];
  let section: Section | undefined;
  let buf: string[] = [];

  for (let i = end; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    if (fence) {
      if (!section) {
        errors.push({ line: i + 1, message: "Block outside of a section" });
        continue;
      }
      textBlock(buf, section.blocks);
      const instrument = fence[1] ?? "generic";
      if (!(INSTRUMENTS as readonly string[]).includes(instrument))
        errors.push({ line: i + 1, message: `Unknown instrument: ${instrument}` });
      const start = i;
      const body: string[] = [];
      i++;
      while (i < lines.length && lines[i]!.trim() !== "```") body.push(lines[i++]!);
      if (i >= lines.length) {
        errors.push({ line: start + 1, message: "Unclosed ```ly fence" });
        break;
      }
      section.blocks.push({
        type: "ly",
        instrument: instrument as (typeof INSTRUMENTS)[number],
        source: body.join("\n"),
      });
      continue;
    }
    const head = SECTION.exec(line);
    if (head) {
      if (section) textBlock(buf, section.blocks);
      const roleMatch = ROLES.exec(head[1]!);
      section = {
        title: roleMatch ? roleMatch[1]! : head[1]!,
        roles: roleMatch
          ? roleMatch[2]!.split(",").map((s) => s.trim()).filter(Boolean)
          : [],
        blocks: [],
      };
      sections.push(section);
      continue;
    }
    if (!section) {
      if (line.trim())
        errors.push({ line: i + 1, message: "Content before the first section" });
      continue;
    }
    buf.push(line);
  }
  if (section) textBlock(buf, section.blocks);

  if (errors.length || !meta) return { ok: false, errors };
  return { ok: true, song: { meta, sections } };
}

function formatDuration(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function serializeSong(song: Song): string {
  const { meta } = song;
  const header: Record<string, unknown> = { title: meta.title };
  if (meta.artist !== undefined) header.artist = meta.artist;
  header.tuning = meta.tuning.name;
  if (meta.tags.length) header.tags = meta.tags;
  if (meta.archived) header.archived = true;
  if (meta.duration !== undefined) header.duration = formatDuration(meta.duration);
  if (meta.youtube.length) header.youtube = meta.youtube;
  const out = [`---\n${stringifyYaml(header).trimEnd()}\n---`];
  for (const s of song.sections) {
    const roles = s.roles.length ? ` {roles: ${s.roles.join(", ")}}` : "";
    const parts = [`## ${s.title}${roles}`];
    for (const b of s.blocks) {
      parts.push(
        b.type === "ly"
          ? `\`\`\`ly ${b.instrument}\n${b.source}\n\`\`\``
          : b.text,
      );
    }
    out.push(parts.join("\n"));
  }
  return out.join("\n\n") + "\n";
}
