// The renderer service: runs LilyPond on full, unrestricted source for the songbook
// server. It must run in its own container with no secrets, no data volume and no network
// egress (see docker-compose.example.yml): Scheme and \include in the source can read any
// file this process can, so file and network isolation comes from the container, not from
// the process. Per-render limits (scrubbed env, temp dir, 20 s kill, prlimit, caps) still apply.
import crypto from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { renderBlockLocal, renderChordLocal, type Instrument } from "./lilypond";

export const MAX_BODY_BYTES = 64 * 1024;
const INSTRUMENTS = new Set<Instrument>(["guitar", "bass", "piano", "generic"]);

type Tuning = { name: string; strings: string[] };
const isTuning = (x: unknown): x is Tuning => {
  const t = x as Partial<Tuning> | null;
  return (
    typeof t === "object" && t !== null && typeof t.name === "string" &&
    Array.isArray(t.strings) && t.strings.length <= 16 && t.strings.every((s) => typeof s === "string")
  );
};

function tokenOk(header: string | undefined, token: string): boolean {
  const a = crypto.createHash("sha256").update(header ?? "").digest();
  const b = crypto.createHash("sha256").update(`Bearer ${token}`).digest();
  return crypto.timingSafeEqual(a, b);
}

export function buildRendererApp(opts: { token?: string | null; logLevel?: string } = {}): FastifyInstance {
  const app = Fastify({ bodyLimit: MAX_BODY_BYTES, logger: { level: opts.logLevel ?? "warn" } });
  const bad = (error: string) => ({ ok: false, error });

  app.get("/health", async () => ({ ok: true }));

  app.addHook("preHandler", async (req, reply) => {
    if (req.method !== "POST" || !opts.token) return;
    if (!tokenOk(req.headers.authorization, opts.token)) return reply.code(401).send(bad("Unauthorized"));
  });

  app.post("/render", async (req, reply) => {
    const b = req.body as Record<string, unknown> | null;
    if (
      typeof b !== "object" || b === null || typeof b.source !== "string" ||
      !INSTRUMENTS.has(b.instrument as Instrument) || !isTuning(b.tuning)
    ) {
      return reply.code(400).send(bad("Invalid request"));
    }
    return renderBlockLocal(b.instrument as Instrument, b.source, b.tuning, false);
  });

  app.post("/chord", async (req, reply) => {
    const b = req.body as Record<string, unknown> | null;
    if (typeof b !== "object" || b === null || typeof b.chord !== "string" || !isTuning(b.tuning)) {
      return reply.code(400).send(bad("Invalid request"));
    }
    return renderChordLocal(b.chord, b.tuning);
  });

  // Fastify's own errors (413 body too large, 415 not JSON, malformed JSON) in the same shape.
  app.setErrorHandler((err: { statusCode?: number }, _req, reply) => {
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    void reply.code(status).send(bad(status === 413 ? "Request too large" : status < 500 ? "Invalid request" : "Renderer error"));
  });
  return app;
}
