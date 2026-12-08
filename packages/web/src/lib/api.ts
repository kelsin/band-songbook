import type { SetlistBody } from "./setlist";

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: "offline" | "unauthorized" | "conflict" | "forbidden" | "error" };

async function call<T>(method: string, url: string, body?: unknown, fetchImpl: typeof fetch = fetch): Promise<ApiResult<T>> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { ok: false, reason: "offline" };
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, reason: "offline" };
  }
  if (res.status === 401) return { ok: false, reason: "unauthorized" };
  if (res.status === 403) return { ok: false, reason: "forbidden" };
  if (res.status === 409) return { ok: false, reason: "conflict" };
  if (!res.ok) return { ok: false, reason: "error" };
  if (res.status === 204) return { ok: true, data: undefined as T };
  try {
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, reason: "error" };
  }
}

const id = encodeURIComponent;

export type User = { id: string; name: string; isAdmin: boolean; roles: string[] };

export const api = {
  archive: (songId: string, archived: boolean, f?: typeof fetch) =>
    call<{ version: number }>("PUT", `/api/songs/${id(songId)}/archived`, { archived }, f),
  createPlaylist: (name: string, songIds: string[] = [], f?: typeof fetch) =>
    call<{ id: string }>("POST", "/api/playlists", { name, songIds }, f),
  savePlaylist: (playlistId: string, name: string, songIds: string[], f?: typeof fetch) =>
    call<unknown>("PUT", `/api/playlists/${id(playlistId)}`, { name, songIds }, f),
  deletePlaylist: (playlistId: string, f?: typeof fetch) => call<void>("DELETE", `/api/playlists/${id(playlistId)}`, undefined, f),
  createSetlist: (body: SetlistBody, f?: typeof fetch) => call<{ id: string }>("POST", "/api/setlists", body, f),
  saveSetlist: (setlistId: string, body: SetlistBody, f?: typeof fetch) =>
    call<unknown>("PUT", `/api/setlists/${id(setlistId)}`, body, f),
  deleteSetlist: (setlistId: string, f?: typeof fetch) => call<void>("DELETE", `/api/setlists/${id(setlistId)}`, undefined, f),
  users: (f?: typeof fetch) => call<{ users: User[] }>("GET", "/api/users", undefined, f),
  roles: (f?: typeof fetch) => call<{ roles: string[] }>("GET", "/api/roles", undefined, f),
  defineRole: (name: string, f?: typeof fetch) => call<{ roles: string[] }>("POST", "/api/roles", { name }, f),
  setUserRoles: (userId: string, roles: string[], f?: typeof fetch) =>
    call<{ user: User }>("PUT", `/api/users/${id(userId)}/roles`, { roles }, f),
  createInvite: (f?: typeof fetch) => call<{ code: string; url: string }>("POST", "/api/invites", undefined, f),
};
