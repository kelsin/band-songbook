import crypto from "node:crypto";
import type { FastifyReply } from "fastify";
import { requireUser } from "../auth";
import { SAFE_ID_PATTERN } from "../ids";
import type { Db } from "../db";

export const idParams = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", pattern: SAFE_ID_PATTERN, maxLength: 200 } },
};
export const name = { type: "string", minLength: 1, maxLength: 200 };
export const songId = { type: "string", minLength: 1, maxLength: 200 };
export const MAX_SONGS = 500;

/** Replies 422 and returns false when any id is not an existing song. */
export function requireKnownSongs(db: Db, ids: string[], reply: FastifyReply): boolean {
  const exists = db.prepare("SELECT 1 FROM songs_index WHERE id = ?");
  const unknown = [...new Set(ids)].filter((id) => !exists.get(id));
  if (unknown.length) {
    reply.code(422).send({ error: "unknown songIds", songIds: unknown });
    return false;
  }
  return true;
}

export const newId = () => crypto.randomUUID();
export const guard = { onRequest: requireUser };
