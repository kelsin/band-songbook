import { describe, expect, test, vi } from "vitest";
import type { RenderResult, SongRenders } from "../src/lib/db";
import {
  adoptRenders,
  buildPreview,
  type EditorState,
  editorReducer,
  fetchSong,
  initialEditor,
  knownFromRecord,
  saveSong,
} from "../src/lib/editor";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const stub = (res: Response | Error) =>
  vi.fn(async () => {
    if (res instanceof Error) throw res;
    return res;
  }) as unknown as typeof fetch;

describe("saveSong", () => {
  test("PUT with baseVersion; success returns the new version", async () => {
    const f = stub(json(200, { version: 4 }));
    expect(await saveSong("abc", "src", 3, f)).toEqual({ ok: true, version: 4, id: "abc" });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(url).toBe("/api/songs/abc");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toEqual({ source: "src", baseVersion: 3 });
  });

  test("null id POSTs a create and returns the server's id", async () => {
    const f = stub(json(201, { id: "new-id", version: 1 }));
    expect(await saveSong(null, "src", 0, f)).toEqual({ ok: true, version: 1, id: "new-id" });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(url).toBe("/api/songs");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ source: "src" });
  });

  test("409 maps to conflict with the server's current version", async () => {
    const f = stub(json(409, { error: "conflict", currentVersion: 7 }));
    expect(await saveSong("abc", "src", 3, f)).toEqual({ ok: false, reason: "conflict", currentVersion: 7 });
  });

  test("422 maps to invalid with the parse errors", async () => {
    const errors = [{ line: 2, message: "missing title" }];
    expect(await saveSong("abc", "src", 3, stub(json(422, { errors })))).toEqual({
      ok: false,
      reason: "invalid",
      errors,
    });
  });

  test("422 with a malformed body still reports invalid", async () => {
    expect(await saveSong("abc", "src", 3, stub(json(422, { nope: 1 })))).toEqual({
      ok: false,
      reason: "invalid",
      errors: [],
    });
  });

  test("a fetch rejection maps to offline", async () => {
    expect(await saveSong("abc", "src", 3, stub(new TypeError("Failed to fetch")))).toEqual({
      ok: false,
      reason: "offline",
    });
  });

  test("other failures throw a readable error", async () => {
    await expect(saveSong("abc", "src", 3, stub(json(401, {})))).rejects.toThrow("Your session has expired.");
    await expect(saveSong("abc", "src", 3, stub(json(404, {})))).rejects.toThrow("Song not found");
    await expect(saveSong("abc", "src", 3, stub(json(500, {})))).rejects.toThrow("Something went wrong");
  });
});

describe("fetchSong", () => {
  test("returns version, source and renders", async () => {
    const body = { id: "a", version: 5, source: "s", renders: { blocks: {}, chords: {}, chordErrors: {} } };
    expect(await fetchSong("a", stub(json(200, body)))).toEqual({ ok: true, record: body });
  });
  test("missing renders become null; network failure is offline", async () => {
    expect(await fetchSong("a", stub(json(200, { id: "a", version: 5, source: "s" })))).toEqual({
      ok: true,
      record: { id: "a", version: 5, source: "s", renders: null },
    });
    expect(await fetchSong("a", stub(new TypeError("x")))).toEqual({ ok: false, reason: "offline" });
  });
});

describe("editorReducer", () => {
  const start = (): EditorState => initialEditor("song-1", "original", 3);

  test("typing makes it dirty", () => {
    const s = editorReducer(start(), { type: "input", text: "typed" });
    expect(s.text).toBe("typed");
    expect(s.dirty).toBe(true);
    expect(editorReducer(s, { type: "input", text: "original" }).dirty).toBe(false);
  });

  test("keeps the typed text after a conflict and remembers their version", () => {
    let s = editorReducer(start(), { type: "input", text: "my edits" });
    s = editorReducer(s, { type: "saving" });
    s = editorReducer(s, { type: "result", result: { ok: false, reason: "conflict", currentVersion: 9 } });
    expect(s.text).toBe("my edits");
    expect(s.dirty).toBe(true);
    expect(s.status).toBe("conflict");
    expect(s.conflictVersion).toBe(9);
    expect(s.baseVersion).toBe(3);
  });

  test("reload theirs replaces text and version", () => {
    let s = editorReducer(start(), { type: "input", text: "my edits" });
    s = editorReducer(s, { type: "result", result: { ok: false, reason: "conflict", currentVersion: 9 } });
    s = editorReducer(s, { type: "reloaded", text: "theirs", version: 9 });
    expect(s).toMatchObject({ text: "theirs", baseVersion: 9, status: "idle", dirty: false });
  });

  test("a successful save records id and version and clears dirty", () => {
    let s = initialEditor(null, "draft", 0);
    s = editorReducer(s, { type: "input", text: "new song" });
    s = editorReducer(s, { type: "saving" });
    s = editorReducer(s, { type: "result", result: { ok: true, version: 1, id: "x" } });
    expect(s).toMatchObject({ id: "x", baseVersion: 1, text: "new song", dirty: false, status: "idle" });
  });

  test("invalid keeps text and shows server errors; offline keeps text and disables", () => {
    let s = editorReducer(start(), { type: "input", text: "bad" });
    s = editorReducer(s, { type: "result", result: { ok: false, reason: "invalid", errors: [{ line: 1, message: "m" }] } });
    expect(s).toMatchObject({ text: "bad", status: "idle", serverErrors: [{ line: 1, message: "m" }] });
    s = editorReducer(s, { type: "result", result: { ok: false, reason: "offline" } });
    expect(s).toMatchObject({ text: "bad", status: "offline" });
    s = editorReducer(s, { type: "online" });
    expect(s.status).toBe("idle");
  });

  test("failed shows a message and keeps text", () => {
    const s = editorReducer(editorReducer(start(), { type: "input", text: "t" }), { type: "failed", message: "boom" });
    expect(s).toMatchObject({ text: "t", message: "boom", status: "idle" });
  });
});

const song = (riff: string, extraSection = "") =>
  `---\ntitle: T\n---\n${extraSection}## Verse\n[Am]hello\n\n## Riff\n\`\`\`ly guitar\n${riff}\n\`\`\`\n`;
const ok = (staff: string): RenderResult => ({ ok: true, staff });
const renders = (blocks: Record<string, RenderResult>): SongRenders => ({ blocks, chords: {}, chordErrors: {} });

describe("preview renders", () => {
  test("text previews instantly; unchanged ly blocks use the cached render", () => {
    const known = knownFromRecord({ source: song("c4"), renders: renders({ "1:0": ok("<svg/>") }) });
    const p = buildPreview(song("c4"), known);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.sections.map((s) => s.title)).toEqual(["Verse", "Riff"]);
    expect(p.sections[0]!.blocks[0]!.block).toMatchObject({ type: "chords", text: "[Am]hello" });
    expect(p.sections[1]!.blocks[0]!.render).toEqual(ok("<svg/>"));
  });

  test("a changed or moved ly block is pending", () => {
    const known = knownFromRecord({ source: song("c4"), renders: renders({ "1:0": ok("<svg/>") }) });
    const changed = buildPreview(song("d4"), known);
    expect(changed.ok && changed.sections[1]!.blocks[0]!.render).toBeUndefined();
    const moved = buildPreview(song("c4", "## Intro\nx\n\n"), known);
    expect(moved.ok && moved.sections[2]!.blocks[0]!.render).toBeUndefined();
  });

  test("parse errors are reported with line numbers", () => {
    const p = buildPreview("---\ntitle: T\n---\n## A\n```ly guitar\nc4\n", {});
    expect(p.ok).toBe(false);
    if (p.ok) return;
    expect(p.errors[0]!.line).toBe(5);
  });

  test("adoptRenders takes fresh renders for saved blocks but not stale ones", () => {
    const prev = renders({ "1:0": ok("old") });
    let known = knownFromRecord({ source: song("c4"), renders: prev });
    // server has not re-rendered yet: same render object for a changed block
    known = adoptRenders(known, song("d4"), prev, prev);
    const stale = buildPreview(song("d4"), known);
    expect(stale.ok && stale.sections[1]!.blocks[0]!.render).toBeUndefined();
    // re-render arrived
    const next = renders({ "1:0": { ok: false, error: "bad note" } });
    known = adoptRenders(known, song("d4"), prev, next);
    const p = buildPreview(song("d4"), known);
    expect(p.ok && p.sections[1]!.blocks[0]!.render).toEqual({ ok: false, error: "bad note" });
  });
});
