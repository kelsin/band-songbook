// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import SetlistView from "../src/lib/components/SetlistView.svelte";
import { openLibrary, type Setlist, type SongRecord } from "../src/lib/db";
import SetlistsPage from "../src/routes/setlists/+page.svelte";

const song = (id: string, title: string, archived = false): SongRecord => ({
  id,
  version: 1,
  renders: null,
  source: `---\ntitle: ${title}\n${archived ? "archived: true\n" : ""}---\n\n## Intro\nhello\n`,
});

async function seed(setlists: Setlist[]) {
  const db = await openLibrary();
  await Promise.all([db.clear("songs"), db.clear("setlists"), db.clear("meta")]);
  for (const s of [song("a", "Apple"), song("b", "Bravo"), song("z", "Zed", true)]) await db.put("songs", s);
  for (const s of setlists) await db.put("setlists", s);
  db.close();
}

let fetchSpy: ReturnType<typeof vi.fn>;
/** [url, method, parsed body] of every mutation (the follow-up syncs are left out). */
const mutations = () =>
  fetchSpy.mock.calls
    .filter(([url]) => !String(url).startsWith("/api/sync"))
    .map(([url, init]) => [url, init?.method, init?.body ? JSON.parse(init.body as string) : undefined]);

beforeEach(() => {
  fetchSpy = vi.fn(async (url: string, init?: RequestInit) =>
    url.startsWith("/api/sync")
      ? new Response("{}", { status: 500 })
      : init?.method === "DELETE"
        ? new Response(null, { status: 204 })
        : new Response('{"id":"new"}', { status: init?.method === "POST" ? 201 : 200 }),
  );
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => vi.unstubAllGlobals());

describe("set lists page", () => {
  test("creates a set list with name, date and venue", async () => {
    await seed([]);
    render(SetlistsPage);
    await screen.findByText("No set lists.");
    await fireEvent.input(screen.getByLabelText("New set list name"), { target: { value: " Gig " } });
    await fireEvent.input(screen.getByLabelText("Date"), { target: { value: "2026-12-24" } });
    await fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(mutations()).toEqual([["/api/setlists", "POST", { name: "Gig", date: "2026-12-24", entries: [] }]]),
    );
    await waitFor(() => expect((screen.getByLabelText("New set list name") as HTMLInputElement).value).toBe(""));
  });

  test("a blank name sends nothing", async () => {
    await seed([]);
    render(SetlistsPage);
    await fireEvent.click(await screen.findByRole("button", { name: "Create" }));
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("set list view", () => {
  const gig: Setlist = { id: "g", name: "Gig", venue: "Pub", entries: [{ songId: "a" }, { songId: "b", note: "capo 2" }] };
  const saved = (entries: Setlist["entries"]) => [["/api/setlists/g", "PUT", { name: "Gig", venue: "Pub", entries }]];

  test("adds a song from the cached library (archived songs are not offered)", async () => {
    await seed([gig]);
    render(SetlistView, { id: "g" });
    const picker = (await screen.findByLabelText("Song to add")) as HTMLSelectElement;
    await waitFor(() => expect([...picker.options].map((o) => o.text)).toEqual(["Add a song…", "Apple", "Bravo"]));
    await fireEvent.change(picker, { target: { value: "a" } });
    await fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(mutations()).toEqual(saved([{ songId: "a" }, { songId: "b", note: "capo 2" }, { songId: "a" }])));
  });

  test("moves an entry up with its note", async () => {
    await seed([gig]);
    render(SetlistView, { id: "g" });
    await screen.findByRole("link", { name: "Bravo" });
    await fireEvent.click(screen.getAllByRole("button", { name: "Up" })[1]!);
    await waitFor(() => expect(mutations()).toEqual(saved([{ songId: "b", note: "capo 2" }, { songId: "a" }])));
  });

  test("removes an entry", async () => {
    await seed([gig]);
    render(SetlistView, { id: "g" });
    await screen.findByRole("link", { name: "Bravo" });
    await fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]!);
    await waitFor(() => expect(mutations()).toEqual(saved([{ songId: "b", note: "capo 2" }])));
  });

  test("edits an entry's note; cancelling the prompt sends nothing", async () => {
    await seed([gig]);
    const prompt = vi.fn(() => null as string | null);
    vi.stubGlobal("prompt", prompt);
    render(SetlistView, { id: "g" });
    await screen.findByRole("link", { name: "Bravo" });
    await fireEvent.click(screen.getAllByRole("button", { name: "Note" })[1]!);
    expect(prompt).toHaveBeenCalledWith("Note for Bravo", "capo 2");
    expect(mutations()).toEqual([]);
    prompt.mockReturnValue("segue");
    await fireEvent.click(screen.getAllByRole("button", { name: "Note" })[0]!);
    await waitFor(() => expect(mutations()).toEqual(saved([{ songId: "a", note: "segue" }, { songId: "b", note: "capo 2" }])));
  });

  test("deletes the set list only after confirming", async () => {
    await seed([gig]);
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const ondeleted = vi.fn();
    render(SetlistView, { id: "g", ondeleted });
    await fireEvent.click(await screen.findByRole("button", { name: "Delete set list" }));
    expect(confirm).toHaveBeenCalledWith('Delete set list "Gig" for everyone?');
    expect(mutations()).toEqual([]);
    confirm.mockReturnValue(true);
    await fireEvent.click(screen.getByRole("button", { name: "Delete set list" }));
    await waitFor(() => expect(ondeleted).toHaveBeenCalled());
    expect(mutations()).toEqual([["/api/setlists/g", "DELETE", undefined]]);
  });

  test("a failed save shows why", async () => {
    await seed([gig]);
    fetchSpy.mockImplementation(async () => new Response("{}", { status: 403 }));
    render(SetlistView, { id: "g" });
    await screen.findByRole("link", { name: "Bravo" });
    await fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]!);
    await screen.findByText("Not allowed.");
  });
});
