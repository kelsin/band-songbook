import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { extractChords, type Song } from "@songbook/format";
import { assertSafeId } from "./ids";
import { renderBlock, renderChordDiagram, type RenderResult } from "./lilypond";
import { RENDERER_UNAVAILABLE } from "./rendererClient";

export type SongRenders = {
  /** keyed "<sectionIndex>:<blockIndex>", `ly` blocks only */
  blocks: Record<string, RenderResult>;
  /** chord name -> SVG */
  chords: Record<string, string>;
  /** chord name -> error, for chords that could not be drawn */
  chordErrors: Record<string, string>;
  /** Song version these renders were made from; absent in renders stored before it was recorded. */
  forVersion?: number;
};

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

function isSongRenders(x: unknown): x is SongRenders {
  return (
    isRecord(x) &&
    isRecord(x.blocks) &&
    isRecord(x.chords) &&
    isRecord(x.chordErrors) &&
    (x.forVersion === undefined || typeof x.forVersion === "number")
  );
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** True when any block or chord failed only because the renderer could not be reached. */
const hasOutage = (r: SongRenders) =>
  Object.values(r.blocks).some((b) => !b.ok && b.error === RENDERER_UNAVAILABLE) ||
  Object.values(r.chordErrors).includes(RENDERER_UNAVAILABLE);

export async function renderSong(song: Song): Promise<SongRenders> {
  const out: SongRenders = { blocks: {}, chords: {}, chordErrors: {} };
  const jobs: Promise<void>[] = [];
  song.sections.forEach((section, si) =>
    section.blocks.forEach((block, bi) => {
      if (block.type !== "ly") return;
      jobs.push(
        renderBlock(block.instrument, block.source, song.meta.tuning).then(
          (r) => void (out.blocks[`${si}:${bi}`] = r),
          (e) => void (out.blocks[`${si}:${bi}`] = { ok: false, error: msg(e) }),
        ),
      );
    }),
  );
  for (const chord of extractChords(song)) {
    jobs.push(
      renderChordDiagram(chord, song.meta.tuning).then(
        (r) => {
          if (r.ok) out.chords[chord] = r.svg;
          else out.chordErrors[chord] = r.error;
        },
        (e) => void (out.chordErrors[chord] = msg(e)),
      ),
    );
  }
  await Promise.all(jobs);
  return out;
}

export class RenderStore {
  constructor(
    private dir: string,
    private onWritten?: (id: string) => void,
  ) {
    fs.mkdirSync(path.join(dir, "renders"), { recursive: true });
  }

  private file(id: string) {
    return path.join(this.dir, "renders", `${assertSafeId(id)}.json`);
  }

  write(id: string, renders: SongRenders): void {
    const file = this.file(id);
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(renders));
      fs.renameSync(tmp, file);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    this.onWritten?.(id);
  }

  /** undefined when there is no stored render, or the file is not valid renders JSON. */
  get(id: string): SongRenders | undefined {
    let text: string;
    try {
      text = fs.readFileSync(this.file(id), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      return isSongRenders(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
}

export function createRenderPipeline(
  renders: RenderStore,
  deps: { renderSong?: (song: Song) => Promise<SongRenders> } = {},
) {
  const render = deps.renderSong ?? renderSong;
  const seq = new Map<string, number>();
  const pending = new Set<Promise<void>>();
  let counter = 0;

  /** Renders version `version` of a song and stores it; an older render never overwrites a newer one's file. */
  function renderAndStore(id: string, song: Song, version: number): Promise<void> {
    const mine = ++counter;
    seq.set(id, mine);
    const p = (async () => {
      const result = await render(song);
      if (seq.get(id) === mine) {
        seq.delete(id);
        // Keep whatever is stored: without forVersion for this version, the next boot re-renders it.
        if (hasOutage(result)) console.warn(`render of ${id} skipped: ${RENDERER_UNAVAILABLE}; it will be retried at the next start`);
        else renders.write(id, { ...result, forVersion: version });
      }
    })();
    pending.add(p);
    const done = () => void pending.delete(p);
    p.then(done, done);
    return p;
  }

  /** Safe for use as SongStore's onSaved hook: never throws or rejects. */
  function onSaved(id: string, song: Song, version: number): void {
    renderAndStore(id, song, version).catch(() => {});
  }

  async function idle(): Promise<void> {
    while (pending.size) await Promise.allSettled([...pending]);
  }

  return { renderAndStore, onSaved, idle };
}
