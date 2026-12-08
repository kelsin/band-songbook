import type { FastifyInstance } from "fastify";
import { bumpRevision, type Db } from "../db";
import { guard, idParams, MAX_SONGS, name, newId, requireKnownSongs, songId } from "./lists";

type Entry = { songId: string; note?: string };
type Body = { name: string; date?: string; venue?: string; entries: Entry[] };
type Row = { id: string; name: string; date: string | null; venue: string | null; entries: string };
const view = (r: Row) => ({
  id: r.id,
  name: r.name,
  ...(r.date !== null && { date: r.date }),
  ...(r.venue !== null && { venue: r.venue }),
  entries: JSON.parse(r.entries) as Entry[],
});
const body = {
  type: "object",
  required: ["name", "entries"],
  properties: {
    name,
    date: { type: "string", maxLength: 200 },
    venue: { type: "string", maxLength: 200 },
    entries: {
      type: "array",
      maxItems: MAX_SONGS,
      items: {
        type: "object",
        required: ["songId"],
        additionalProperties: false,
        properties: { songId, note: { type: "string", maxLength: 1000 } },
      },
    },
  },
};

export const listSetlists = (db: Db) =>
  (db.prepare("SELECT * FROM setlists ORDER BY name COLLATE NOCASE, id").all() as Row[]).map(view);

export function registerSetlistRoutes(app: FastifyInstance, db: Db): void {
  app.get("/api/setlists", guard, async () => ({
    setlists: listSetlists(db),
  }));

  app.post<{ Body: Body }>("/api/setlists", { ...guard, schema: { body } }, async (request, reply) => {
    const { name, date, venue, entries } = request.body;
    if (!requireKnownSongs(db, entries.map((e) => e.songId), reply)) return reply;
    const id = newId();
    db.prepare("INSERT INTO setlists (id, name, date, venue, entries) VALUES (?, ?, ?, ?, ?)").run(
      id,
      name,
      date ?? null,
      venue ?? null,
      JSON.stringify(entries),
    );
    bumpRevision(db);
    return reply.code(201).send(view({ id, name, date: date ?? null, venue: venue ?? null, entries: JSON.stringify(entries) }));
  });

  app.put<{ Params: { id: string }; Body: Body }>(
    "/api/setlists/:id",
    { ...guard, schema: { params: idParams, body } },
    async (request, reply) => {
      const { name, date, venue, entries } = request.body;
      if (!requireKnownSongs(db, entries.map((e) => e.songId), reply)) return reply;
      const r = db
        .prepare("UPDATE setlists SET name = ?, date = ?, venue = ?, entries = ? WHERE id = ?")
        .run(name, date ?? null, venue ?? null, JSON.stringify(entries), request.params.id);
      if (r.changes !== 1) return reply.code(404).send({ error: "not found" });
      bumpRevision(db);
      return view({ id: request.params.id, name, date: date ?? null, venue: venue ?? null, entries: JSON.stringify(entries) });
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/setlists/:id",
    { ...guard, schema: { params: idParams } },
    async (request, reply) => {
      const r = db.prepare("DELETE FROM setlists WHERE id = ?").run(request.params.id);
      if (r.changes !== 1) return reply.code(404).send({ error: "not found" });
      bumpRevision(db);
      return reply.code(204).send();
    },
  );
}
