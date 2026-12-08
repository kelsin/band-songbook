import path from "node:path";
import { parseSong, type Song } from "@songbook/format";
import Fastify, { type FastifyInstance } from "fastify";
import { type AuthConfig, registerAuthRoutes } from "./auth";
import { bumpRevision, type Db, openDb } from "./db";
import { UnsafeIdError } from "./ids";
import { createRenderPipeline, RenderStore, type SongRenders } from "./renderPipeline";
import { registerPlaylistRoutes } from "./routes/playlists";
import { registerSetlistRoutes } from "./routes/setlists";
import { registerSongRoutes } from "./routes/songs";
import { registerSyncRoutes } from "./routes/sync";
import { SongStore } from "./songStore";
import { UserStore } from "./users";

export type Pipeline = ReturnType<typeof createRenderPipeline>;

export type AppDeps = {
  store: SongStore;
  renders: RenderStore;
  pipeline: Pipeline;
  users: UserStore;
  db: Db;
  auth: AuthConfig;
};

export function buildApp(deps: AppDeps, options: { logLevel?: string } = {}): FastifyInstance {
  const app = Fastify({
    ajv: { customOptions: { coerceTypes: false } },
    logger: options.logLevel ? { level: options.logLevel } : false,
  });

  app.setErrorHandler((err: Error, request, reply) => {
    if (err instanceof UnsafeIdError) return reply.code(400).send({ error: "invalid id" });
    const status = (err as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      // validation / parse / payload-size errors: short message only
      return reply.code(status).send({ error: (err as { validation?: unknown }).validation ? "invalid request" : err.message });
    }
    request.log.error({ err }, "unhandled error");
    return reply.code(500).send({ error: "internal error" });
  });

  registerAuthRoutes(app, deps.users, deps.auth);
  registerSongRoutes(app, deps.store, deps.renders);
  registerPlaylistRoutes(app, deps.db);
  registerSetlistRoutes(app, deps.db);
  registerSyncRoutes(app, deps);
  return app;
}

export type Config = {
  /** Holds songs/, renders/ and the database (unless dbPath is given). */
  dataDir: string;
  dbPath?: string;
  auth: AuthConfig;
  /** Override the render function (tests). */
  renderSong?: (song: Song) => Promise<SongRenders>;
};

/**
 * Opens the database and stores, reindexes songs from disk, and starts a
 * background backfill rendering every song whose stored render is missing,
 * unreadable, or not for its current version (e.g. the file changed on disk,
 * or the render predates version tracking). `backfilled` resolves once those
 * renders have settled.
 */
export function createDeps(config: Config): AppDeps & { backfilled: Promise<void> } {
  const db = openDb(config.dbPath ?? path.join(config.dataDir, "songbook.db"));
  const renders = new RenderStore(config.dataDir, () => bumpRevision(db));
  const pipeline = createRenderPipeline(renders, config.renderSong ? { renderSong: config.renderSong } : {});
  const store = new SongStore(path.join(config.dataDir, "songs"), db, pipeline.onSaved);
  const users = new UserStore(db);
  store.reindex();

  for (const { id } of store.list()) {
    try {
      const current = store.get(id);
      if (renders.get(id)?.forVersion === current.version) continue;
      const parsed = parseSong(current.source);
      if (parsed.ok) pipeline.onSaved(id, parsed.song, current.version);
    } catch (err) {
      console.warn(`render backfill skipped ${id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { store, renders, pipeline, users, db, auth: config.auth, backfilled: pipeline.idle() };
}
