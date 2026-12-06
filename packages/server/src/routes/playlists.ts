import type { FastifyInstance } from "fastify";
import type { Db } from "../db";
import { guard, idParams, MAX_SONGS, name, newId, requireKnownSongs, songId } from "./lists";

type Row = { id: string; name: string; song_ids: string };
const view = (r: Row) => ({ id: r.id, name: r.name, songIds: JSON.parse(r.song_ids) as string[] });
const body = {
  type: "object",
  required: ["name", "songIds"],
  properties: { name, songIds: { type: "array", maxItems: MAX_SONGS, items: songId } },
};

export function registerPlaylistRoutes(app: FastifyInstance, db: Db): void {
  app.get("/api/playlists", guard, async () => ({
    playlists: (db.prepare("SELECT * FROM playlists ORDER BY name COLLATE NOCASE, id").all() as Row[]).map(view),
  }));

  app.post<{ Body: { name: string; songIds: string[] } }>(
    "/api/playlists",
    { ...guard, schema: { body } },
    async (request, reply) => {
      const { name, songIds } = request.body;
      if (!requireKnownSongs(db, songIds, reply)) return reply;
      const id = newId();
      db.prepare("INSERT INTO playlists (id, name, song_ids) VALUES (?, ?, ?)").run(id, name, JSON.stringify(songIds));
      return reply.code(201).send({ id, name, songIds });
    },
  );

  app.put<{ Params: { id: string }; Body: { name: string; songIds: string[] } }>(
    "/api/playlists/:id",
    { ...guard, schema: { params: idParams, body } },
    async (request, reply) => {
      const { name, songIds } = request.body;
      if (!requireKnownSongs(db, songIds, reply)) return reply;
      const r = db
        .prepare("UPDATE playlists SET name = ?, song_ids = ? WHERE id = ?")
        .run(name, JSON.stringify(songIds), request.params.id);
      if (r.changes !== 1) return reply.code(404).send({ error: "not found" });
      return { id: request.params.id, name, songIds };
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/playlists/:id",
    { ...guard, schema: { params: idParams } },
    async (request, reply) => {
      const r = db.prepare("DELETE FROM playlists WHERE id = ?").run(request.params.id);
      return r.changes === 1 ? reply.code(204).send() : reply.code(404).send({ error: "not found" });
    },
  );
}
