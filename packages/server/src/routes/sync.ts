import { type ParseError, parseSong } from "@songbook/format";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth";
import type { AppDeps } from "../app";
import { getRevision } from "../db";
import type { SongRenders } from "../renderPipeline";
import { listPlaylists } from "./playlists";
import { listSetlists } from "./setlists";

export function registerSyncRoutes(app: FastifyInstance, deps: AppDeps): void {
  const opts = { onRequest: requireUser };

  app.get("/api/sync/revision", opts, async () => ({ revision: getRevision(deps.db) }));

  app.get("/api/sync", opts, async (request) => {
    // Read the revision first: a change landing mid-response then leaves the
    // client's revision stale, so it re-syncs rather than missing the change.
    const revision = getRevision(deps.db);
    const songs: { id: string; version: number; source: string; renders: SongRenders | null }[] = [];
    const errors: { id: string; errors: ParseError[] }[] = [];
    for (const s of deps.store.all()) {
      const parsed = parseSong(s.source);
      if (!parsed.ok) {
        errors.push({ id: s.id, errors: parsed.errors });
        continue;
      }
      let renders: SongRenders | null = null;
      try {
        renders = deps.renders.get(s.id) ?? null;
      } catch {
        // a corrupt render file must not fail the sync
      }
      songs.push({ ...s, renders });
    }
    return {
      revision,
      songs,
      playlists: listPlaylists(deps.db),
      setlists: listSetlists(deps.db),
      roles: deps.users.listRoles(),
      me: request.user!,
      errors,
    };
  });
}
