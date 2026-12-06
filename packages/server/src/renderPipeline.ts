import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { extractChords, type Song } from "@songbook/format";
import { assertSafeId } from "./ids";
import { renderBlock, renderChordDiagram, type RenderResult } from "./lilypond";

export type SongRenders = {
  /** keyed "<sectionIndex>:<blockIndex>", `ly` blocks only */
  blocks: Record<string, RenderResult>;
  /** chord name -> SVG */
  chords: Record<string, string>;
  /** chord name -> error, for chords that could not be drawn */
  chordErrors: Record<string, string>;
};

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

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

  get(id: string): SongRenders | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.file(id), "utf8")) as SongRenders;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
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

  /** Renders and stores; an older render never overwrites a newer one's file. */
  function renderAndStore(id: string, song: Song): Promise<void> {
    const mine = ++counter;
    seq.set(id, mine);
    const p = (async () => {
      const result = await render(song);
      if (seq.get(id) === mine) {
        renders.write(id, result);
        seq.delete(id);
      }
    })();
    pending.add(p);
    const done = () => void pending.delete(p);
    p.then(done, done);
    return p;
  }

  /** Safe for use as SongStore's onSaved hook: never throws or rejects. */
  function onSaved(id: string, song: Song): void {
    renderAndStore(id, song).catch(() => {});
  }

  async function idle(): Promise<void> {
    while (pending.size) await Promise.allSettled([...pending]);
  }

  return { renderAndStore, onSaved, idle };
}
