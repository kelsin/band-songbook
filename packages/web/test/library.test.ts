// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../src/lib/api";
import { type Me, openLibrary, type SongRecord } from "../src/lib/db";
import { listSongs } from "../src/lib/library";
import { addView, builtInViews, listSavedViews, removeView } from "../src/lib/smartViews";
import LibraryList from "../src/lib/components/LibraryList.svelte";
import { afterMutation, staleText } from "../src/lib/syncState";
import AdminPage from "../src/routes/admin/+page.svelte";
import PlaylistView from "../src/lib/components/PlaylistView.svelte";
import PlaylistsList from "../src/lib/components/PlaylistsList.svelte";

const song = (id: string, title: string, extra: { artist?: string; tuning?: string; tags?: string; archived?: boolean } = {}): SongRecord => ({
  id,
  version: 1,
  renders: null,
  source: `---\ntitle: ${title}\n${extra.artist ? `artist: ${extra.artist}\n` : ""}${extra.tuning ? `tuning: ${extra.tuning}\n` : ""}${extra.tags ? `tags: [${extra.tags}]\n` : ""}${extra.archived ? "archived: true\n" : ""}---\n\n## Intro\nhello\n`,
});

const records = [
  song("1", "zebra", { artist: "Stripes", tuning: "Drop D", tags: "learning" }),
  song("2", "Apple", { artist: "Fruit" }),
  song("3", "Old Song", { archived: true, tags: "current" }),
  song("4", "Bravo", { tuning: "D2 A2 D3 G3 A3 D4" }),
];

describe("listSongs", () => {
  test("default excludes archived and sorts by title case-insensitively", () => {
    expect(listSongs(records).map((s) => s.title)).toEqual(["Apple", "Bravo", "zebra"]);
  });
  test("show archived includes them", () => {
    expect(listSongs(records, { showArchived: true }).map((s) => s.title)).toContain("Old Song");
  });
  test("query matches title, artist and tag case-insensitively", () => {
    expect(listSongs(records, { query: "APP" }).map((s) => s.id)).toEqual(["2"]);
    expect(listSongs(records, { query: "stripes" }).map((s) => s.id)).toEqual(["1"]);
    expect(listSongs(records, { query: "Learn" }).map((s) => s.id)).toEqual(["1"]);
  });
  test("tuning smart view matches by pitches, not name", () => {
    const view = { all: [{ field: "tuning" as const, op: "is" as const, value: "Drop D" }] };
    expect(listSongs(records, { view }).map((s) => s.id)).toEqual(["1"]);
    const builtin = builtInViews(listSongs(records, { showArchived: true })).map((v) => v.name);
    expect(builtin).toContain("Tuning: Drop D");
    expect(builtin).toContain("Learning");
    expect(builtin).toContain("Currently practising");
  });
  test("playlist restricts to ids", () => {
    expect(listSongs(records, { playlist: ["2", "1"] }).map((s) => s.id)).toEqual(["2", "1"]);
  });
});

describe("smart views storage", () => {
  beforeEach(() => localStorage.clear());
  test("corrupt JSON gives empty list", () => {
    localStorage.setItem("songbook.smartViews", "{nope");
    expect(listSavedViews()).toEqual([]);
  });
  test("add and remove", () => {
    addView({ name: "x", filter: { all: [] } });
    expect(listSavedViews().map((v) => v.name)).toEqual(["x"]);
    removeView("x");
    expect(listSavedViews()).toEqual([]);
  });
});

describe("saved view validation", () => {
  beforeEach(() => localStorage.clear());
  const good = { name: "ok", filter: { all: [{ field: "tag", op: "is", value: "learning" }] } };
  test("invalid views are dropped individually; listSongs never throws", () => {
    localStorage.setItem(
      "songbook.smartViews",
      JSON.stringify([
        good,
        null,
        { name: "x", filter: { all: [null] } },
        { name: "y", filter: { all: [{ field: "bogus", op: "is", value: "x" }] } },
        { name: "z", filter: { all: [{ field: "tag", op: "is" }] } },
      ]),
    );
    expect(listSavedViews()).toEqual([good]);
    const bad = { all: [null, { field: "tag" }] } as never;
    expect(() => listSongs(records, { view: bad })).not.toThrow();
    expect(listSongs(records, { view: bad })).toEqual([]);
  });
});

describe("afterMutation", () => {
  const ok = { ok: true, data: {} } as const;
  test("synced reflects the follow-up sync", async () => {
    expect((await afterMutation(ok, async () => ({ ok: false, reason: "offline" }))).synced).toBe(false);
    expect((await afterMutation(ok, async () => ({ ok: true, revision: 1 }))).synced).toBe(true);
  });
  test("failed mutation does not sync", async () => {
    const sync = vi.fn();
    const r = await afterMutation({ ok: false, reason: "offline" }, sync);
    expect(sync).not.toHaveBeenCalled();
    expect(r.synced).toBe(false);
  });
});

describe("api", () => {
  const status = (code: number) => vi.fn(async () => new Response("{}", { status: code })) as unknown as typeof fetch;
  test("maps statuses", async () => {
    expect(await api.archive("1", true, status(401))).toEqual({ ok: false, reason: "unauthorized" });
    expect(await api.archive("1", true, status(403))).toEqual({ ok: false, reason: "forbidden" });
    expect(await api.archive("1", true, status(409))).toEqual({ ok: false, reason: "conflict" });
    expect(await api.archive("1", true, status(500))).toEqual({ ok: false, reason: "error" });
    expect(await api.archive("1", true, status(200))).toEqual({ ok: true, data: {} });
  });
  test("set list calls match the server's routes and bodies", async () => {
    const f = vi.fn(async () => new Response('{"id":"s1"}', { status: 201 })) as unknown as typeof fetch;
    const body = { name: "Gig", date: "2026-12-24", entries: [{ songId: "a", note: "n" }] };
    expect(await api.createSetlist(body, f)).toEqual({ ok: true, data: { id: "s1" } });
    await api.saveSetlist("s 1", body, f);
    await api.deleteSetlist("s1", f);
    const calls = vi.mocked(f).mock.calls.map(([url, init]) => [url, init?.method, init?.body && JSON.parse(init.body as string)]);
    expect(calls).toEqual([
      ["/api/setlists", "POST", body],
      ["/api/setlists/s%201", "PUT", body],
      ["/api/setlists/s1", "DELETE", undefined],
    ]);
  });
  test("network error is offline and leaves the cache untouched", async () => {
    const db = await openLibrary("songbook");
    await db.put("songs", records[0]!);
    db.close();
    const boom = vi.fn(async () => {
      throw new TypeError("network");
    }) as unknown as typeof fetch;
    expect(await api.archive("1", true, boom)).toEqual({ ok: false, reason: "offline" });
    const again = await openLibrary("songbook");
    expect((await again.get("songs", "1"))?.source).toBe(records[0]!.source);
    again.close();
  });
});

async function seed(me: Me, playlists: { id: string; name: string; songIds: string[] }[] = []) {
  const db = await openLibrary();
  await Promise.all([db.clear("songs"), db.clear("playlists"), db.clear("meta")]);
  await db.put("meta", me, "me");
  for (const s of records) await db.put("songs", s);
  for (const p of playlists) await db.put("playlists", p);
  db.close();
}

describe("components", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("admin page makes no API calls for a non-admin", async () => {
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    await seed({ id: "u", name: "U", isAdmin: false, roles: [] });
    render(AdminPage);
    await screen.findByText("Admins only");
    expect(spy).not.toHaveBeenCalled();
  });

  test("archive shows a notice when the follow-up sync fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("/archived") ? new Response('{"version":2}') : new Response("{}", { status: 500 }),
      ),
    );
    await seed({ id: "u", name: "U", isAdmin: false, roles: [] });
    render(LibraryList);
    const buttons = await screen.findAllByRole("button", { name: "Archive" });
    await fireEvent.click(buttons[0]!);
    await screen.findByText(staleText);
  });

  test("playlist with an unknown song id shows (song not synced)", async () => {
    await seed({ id: "u", name: "U", isAdmin: false, roles: [] }, [{ id: "p", name: "Set", songIds: ["2", "ghost"] }]);
    render(PlaylistView, { id: "p" });
    await screen.findByText("(song not synced)");
    await waitFor(() => expect(screen.getByRole("link", { name: "Apple" })).toBeTruthy());
  });

  test("deleting a playlist asks first and only deletes when confirmed", async () => {
    const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchSpy);
    const confirmSpy = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmSpy);
    await seed({ id: "u", name: "U", isAdmin: false, roles: [] }, [{ id: "p", name: "Gig", songIds: [] }]);
    render(PlaylistsList);
    await fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    expect(confirmSpy).toHaveBeenCalledWith('Delete playlist "Gig" for everyone?');
    expect(fetchSpy).not.toHaveBeenCalled();
    confirmSpy.mockReturnValue(true);
    await fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith("/api/playlists/p", expect.objectContaining({ method: "DELETE" })));
  });
});
