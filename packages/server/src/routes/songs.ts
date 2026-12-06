import { parseSong, setArchived } from "@songbook/format";
import type { FastifyInstance, FastifyReply } from "fastify";
import { requireUser } from "../auth";
import type { RenderStore } from "../renderPipeline";
import { idParams } from "./lists";
import { InvalidSongError, SongNotFoundError, type SongStore, VersionConflictError } from "../songStore";

const source = { type: "string", minLength: 1, maxLength: 200_000 };

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof InvalidSongError) return reply.code(422).send({ errors: err.errors });
  if (err instanceof VersionConflictError)
    return reply.code(409).send({ error: "conflict", currentVersion: err.currentVersion });
  if (err instanceof SongNotFoundError) return reply.code(404).send({ error: "not found" });
  throw err;
}

export function registerSongRoutes(app: FastifyInstance, store: SongStore, renders: RenderStore): void {
  const opts = (extra: object = {}) => ({ onRequest: requireUser, ...extra });

  app.get("/api/songs", opts(), async () => ({ songs: store.list() }));

  app.post<{ Body: { source: string } }>(
    "/api/songs",
    opts({ schema: { body: { type: "object", required: ["source"], properties: { source } } } }),
    async (request, reply) => {
      try {
        return reply.code(201).send(store.create(request.body.source, request.user!.id));
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  app.get<{ Params: { id: string } }>("/api/songs/:id", opts({ schema: { params: idParams } }), async (request, reply) => {
    try {
      const song = store.get(request.params.id);
      return { ...song, renders: renders.get(song.id) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string }; Body: { source: string; baseVersion: number } }>(
    "/api/songs/:id",
    opts({
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["source", "baseVersion"],
          properties: { source, baseVersion: { type: "integer", minimum: 0 } },
        },
      },
    }),
    async (request, reply) => {
      try {
        return store.save(request.params.id, request.body.source, request.body.baseVersion, request.user!.id);
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/songs/:id/revisions",
    opts({ schema: { params: idParams } }),
    async (request) => ({ revisions: store.revisions(request.params.id) }),
  );

  app.put<{ Params: { id: string }; Body: { archived: boolean } }>(
    "/api/songs/:id/archived",
    opts({
      schema: {
        params: idParams,
        body: { type: "object", required: ["archived"], properties: { archived: { type: "boolean" } } },
      },
    }),
    async (request, reply) => {
      try {
        const current = store.get(request.params.id);
        let next: string;
        try {
          next = setArchived(current.source, request.body.archived);
        } catch (e) {
          throw new InvalidSongError([{ line: 1, message: (e as Error).message }]);
        }
        const parsed = parseSong(next);
        if (!parsed.ok) throw new InvalidSongError(parsed.errors);
        return store.save(current.id, next, current.version, request.user!.id);
      } catch (err) {
        return fail(reply, err);
      }
    },
  );
}
