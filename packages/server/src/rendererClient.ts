// HTTP client for the isolated renderer service (rendererServer.ts).
import type { Tuning } from "@songbook/format";
import type { RendererEnv } from "./config";
import type { ChordResult, Instrument, RenderResult } from "./lilypond";

/** What renderPipeline needs from a renderer; lilypond.ts picks the implementation. */
export type Renderer = {
  block(instrument: Instrument, source: string, tuning: Tuning): Promise<RenderResult>;
  chord(chord: string, tuning: Tuning): Promise<ChordResult>;
};

/** A bit above the renderer's own 20 s LilyPond kill. */
export const RENDERER_TIMEOUT_MS = 25_000;
/** Two SVGs of at most 5 MiB each, plus JSON overhead. */
export const MAX_RESPONSE_BYTES = 11 * 1024 * 1024;
/** Error text of a result that says nothing about the source: the render should be retried later. */
export const RENDERER_UNAVAILABLE = "Renderer unavailable";

const UNAVAILABLE = { ok: false, error: RENDERER_UNAVAILABLE } as const;

// The renderer renders one thing at a time, so more requests in flight would only queue
// there and spend their timeout waiting (a boot backfill sends hundreds at once).
const MAX_IN_FLIGHT = 1;
let inFlight = 0;
const queue: (() => void)[] = [];

async function inSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight < MAX_IN_FLIGHT) inFlight++;
  else await new Promise<void>((resolve) => queue.push(resolve)); // slot handed over
  try {
    return await fn();
  } finally {
    const next = queue.shift();
    if (next) next();
    else inFlight--;
  }
}

async function readCapped(res: Response): Promise<string> {
  const declared = Number(res.headers.get("content-length"));
  if (declared > MAX_RESPONSE_BYTES || !res.body) throw new Error("response too large");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.length;
    if (total > MAX_RESPONSE_BYTES) throw new Error("response too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const isStr = (x: unknown) => typeof x === "string";
type Json = Record<string, unknown>;

export function httpRenderer(cfg: RendererEnv, timeoutMs = RENDERER_TIMEOUT_MS): Renderer {
  function post<T extends { ok: boolean }>(route: string, body: unknown, okShape: (j: Json) => boolean): Promise<T> {
    return inSlot(async () => {
      try {
        const res = await fetch(`${cfg.url}${route}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}),
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const json = JSON.parse(await readCapped(res)) as Json | null;
        // Render failures and rejected requests both come back as {ok:false,error}.
        if (json && json.ok === false && isStr(json.error)) return { ok: false, error: json.error } as unknown as T;
        if (json && json.ok === true && okShape(json)) return json as unknown as T;
      } catch {
        // network error, timeout, oversized or unparsable body
      }
      return UNAVAILABLE as unknown as T;
    });
  }
  return {
    block: (instrument, source, tuning) =>
      post<RenderResult>("/render", { instrument, source, tuning }, (j) => isStr(j.staff) && (j.tab === undefined || isStr(j.tab))),
    chord: (chord, tuning) => post<ChordResult>("/chord", { chord, tuning }, (j) => isStr(j.svg)),
  };
}
