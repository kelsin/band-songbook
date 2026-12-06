import { type ParseError, parseSong, type Song } from "@songbook/format";
import type { RenderResult, SongRecord, SongRenders } from "./db";
import type { ReaderSection } from "./reader";
import { failureText, staleText } from "./syncState";

export type SaveResult =
  | { ok: true; version: number; id: string }
  | { ok: false; reason: "conflict"; currentVersion?: number }
  | { ok: false; reason: "invalid"; errors: ParseError[] }
  | { ok: false; reason: "offline" };

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;

async function body(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

/** Thrown for failures the editor can only report (401, 403, 404, 5xx, bad body). */
function failure(status: number): Error {
  if (status === 401) return new Error(failureText.unauthorized);
  if (status === 403) return new Error(failureText.forbidden);
  if (status === 404) return new Error("Song not found on the server.");
  return new Error(failureText.error);
}

/**
 * Create (id null: POST, server assigns the id) or save (PUT with baseVersion).
 * 409 -> conflict, 422 -> invalid, network failure -> offline; anything else throws.
 */
export async function saveSong(
  id: string | null,
  source: string,
  baseVersion: number,
  fetchImpl: typeof fetch = fetch,
): Promise<SaveResult> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { ok: false, reason: "offline" };
  let res: Response;
  try {
    res = await fetchImpl(id === null ? "/api/songs" : `/api/songs/${encodeURIComponent(id)}`, {
      method: id === null ? "POST" : "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(id === null ? { source } : { source, baseVersion }),
    });
  } catch {
    return { ok: false, reason: "offline" };
  }
  const data = await body(res);
  if (res.status === 409) {
    const v = isObject(data) && typeof data.currentVersion === "number" ? data.currentVersion : undefined;
    return v === undefined ? { ok: false, reason: "conflict" } : { ok: false, reason: "conflict", currentVersion: v };
  }
  if (res.status === 422) {
    return { ok: false, reason: "invalid", errors: isObject(data) && Array.isArray(data.errors) ? data.errors : [] };
  }
  if (!res.ok) throw failure(res.status);
  if (!isObject(data) || typeof data.version !== "number") throw failure(500);
  const newId = id ?? data.id;
  if (typeof newId !== "string") throw failure(500);
  return { ok: true, version: data.version, id: newId };
}

/** The server's current copy of a song (used to load and to "reload theirs"). */
export async function fetchSong(
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; record: SongRecord } | { ok: false; reason: "offline" }> {
  let res: Response;
  try {
    res = await fetchImpl(`/api/songs/${encodeURIComponent(id)}`, { credentials: "same-origin", cache: "no-store" });
  } catch {
    return { ok: false, reason: "offline" };
  }
  if (!res.ok) throw failure(res.status);
  const d = await body(res);
  if (!isObject(d) || typeof d.version !== "number" || typeof d.source !== "string") throw failure(500);
  const renders = isObject(d.renders) ? (d.renders as SongRenders) : null;
  return { ok: true, record: { id, version: d.version, source: d.source, renders } };
}

// ---- editor state ----

export type EditorState = {
  /** null until a new song is first created */
  id: string | null;
  text: string;
  savedText: string;
  baseVersion: number;
  dirty: boolean;
  status: "idle" | "saving" | "conflict" | "offline";
  /** server version at the time of the last conflict, for "Overwrite" */
  conflictVersion: number | undefined;
  serverErrors: ParseError[];
  message: string;
};

export type EditorAction =
  | { type: "input"; text: string }
  | { type: "saving" }
  | { type: "result"; result: SaveResult }
  | { type: "reloaded"; text: string; version: number }
  | { type: "failed"; message: string }
  | { type: "online" };

export function initialEditor(id: string | null, text: string, version: number): EditorState {
  return {
    id,
    text,
    savedText: text,
    baseVersion: version,
    dirty: false,
    status: "idle",
    conflictVersion: undefined,
    serverErrors: [],
    message: "",
  };
}

/** Pure state transitions. The typed text is only ever replaced by "reloaded". */
export function editorReducer(s: EditorState, a: EditorAction): EditorState {
  switch (a.type) {
    case "input":
      return { ...s, text: a.text, dirty: a.text !== s.savedText, serverErrors: [] };
    case "saving":
      return { ...s, status: "saving", message: "", serverErrors: [] };
    case "reloaded":
      return { ...initialEditor(s.id, a.text, a.version) };
    case "failed":
      return { ...s, status: "idle", message: a.message };
    case "online":
      return s.status === "offline" ? { ...s, status: "idle", message: "" } : s;
    case "result": {
      const r = a.result;
      if (r.ok) return { ...initialEditor(r.id, s.text, r.version), message: "Saved." };
      if (r.reason === "conflict")
        return {
          ...s,
          status: "conflict",
          conflictVersion: r.currentVersion,
          message: "Someone else saved this song since you opened it.",
        };
      if (r.reason === "invalid") return { ...s, status: "idle", serverErrors: r.errors, message: "" };
      return { ...s, status: "offline", message: failureText.offline };
    }
  }
}

// ---- preview ----

/** A render is only valid for the exact block (and tuning) it was made from. */
export type KnownRenders = Record<string, { sig: string; render: RenderResult }>;

function lySigs(song: Song): Record<string, string> {
  const out: Record<string, string> = {};
  song.sections.forEach((section, si) =>
    section.blocks.forEach((block, bi) => {
      if (block.type === "ly") out[`${si}:${bi}`] = JSON.stringify([block.instrument, block.source, song.meta.tuning]);
    }),
  );
  return out;
}

function sigsOf(source: string): Record<string, string> {
  const parsed = parseSong(source);
  return parsed.ok ? lySigs(parsed.song) : {};
}

/** Renders from a cached/server record, assumed to match that record's source. */
export function knownFromRecord(record: Pick<SongRecord, "source" | "renders">): KnownRenders {
  return adoptRenders({}, record.source, null, record.renders, true);
}

/**
 * Fold renders fetched after saving `savedSource` into `known`. The server renders
 * asynchronously, so a render that is unchanged since `prev` may still belong to
 * the block that used to sit at that key; it is only taken when the block there
 * is the one it was already known to belong to.
 */
export function adoptRenders(
  known: KnownRenders,
  savedSource: string,
  prev: SongRenders | null,
  next: SongRenders | null,
  trusted = false,
): KnownRenders {
  const out = { ...known };
  for (const [key, sig] of Object.entries(sigsOf(savedSource))) {
    const render = next?.blocks[key];
    if (!render) continue;
    const fresh = trusted || JSON.stringify(render) !== JSON.stringify(prev?.blocks[key]);
    if (fresh || out[key]?.sig === sig) out[key] = { sig, render };
  }
  return out;
}

export type Preview = { ok: true; sections: ReaderSection[] } | { ok: false; errors: ParseError[] };

/** All sections of the current text; ly blocks without a matching render are pending. */
export function buildPreview(source: string, known: KnownRenders): Preview {
  const parsed = parseSong(source);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  const sigs = lySigs(parsed.song);
  return {
    ok: true,
    sections: parsed.song.sections.map((section, si) => ({
      title: section.title,
      roles: section.roles,
      blocks: section.blocks.map((block, bi) => {
        const key = `${si}:${bi}`;
        const k = known[key];
        return { key, block, render: k && k.sig === sigs[key] ? k.render : undefined };
      }),
    })),
  };
}

// ---- navigation guard ----

/** "leave" (tab close/reload) can't show our dialog: cancelling makes the browser ask. */
export function leaveDecision(dirty: boolean, navType: string, confirm: (msg: string) => boolean): "allow" | "cancel" {
  if (!dirty) return "allow";
  if (navType === "leave") return "cancel";
  return confirm("You have unsaved changes. Leave anyway?") ? "allow" : "cancel";
}

// ---- orchestration ----

export type EditorDeps = {
  save: (id: string | null, source: string, baseVersion: number) => Promise<SaveResult>;
  fetch: (id: string) => ReturnType<typeof fetchSong>;
  sync: (mode: "now" | "ifStale") => Promise<{ ok: boolean }>;
  readCached: (id: string) => Promise<SongRecord | undefined>;
  sleep: (ms: number) => Promise<void>;
  confirm: (msg: string) => boolean;
  /** called after a create succeeds (e.g. to switch the URL to the edit route) */
  onCreated?: (id: string) => Promise<void>;
};

export const POLL_ATTEMPTS = 15;
export const POLL_MS = 2000;
export const slowRenderText = "Rendering is taking longer than expected; sync later to see it.";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Save / overwrite / reload / render polling, with all I/O injected. */
export class EditorController {
  state: EditorState;
  known: KnownRenders;
  private lastRenders: SongRenders | null;
  private poll = 0;
  private destroyed = false;

  constructor(
    init: { id: string | null; source: string; version: number; renders: SongRenders | null },
    private deps: EditorDeps,
    private onChange: () => void,
  ) {
    this.state = initialEditor(init.id, init.source, init.version);
    this.known = knownFromRecord(init);
    this.lastRenders = init.renders;
  }

  dispatch(a: EditorAction): void {
    this.state = editorReducer(this.state, a);
    this.onChange();
  }

  private note(message: string): void {
    this.state = { ...this.state, message };
    this.onChange();
  }

  input(text: string): void {
    this.dispatch({ type: "input", text });
  }

  destroy(): void {
    this.destroyed = true;
    this.poll++;
  }

  async save(baseVersion = this.state.baseVersion): Promise<void> {
    const text = this.state.text;
    const wasNew = this.state.id === null;
    this.poll++; // any running poll loop is superseded
    this.dispatch({ type: "saving" });
    let result: SaveResult;
    try {
      result = await this.deps.save(this.state.id, text, baseVersion);
    } catch (e) {
      return this.dispatch({ type: "failed", message: errText(e) });
    }
    this.dispatch({ type: "result", result });
    if (!result.ok) return;
    if (wasNew && this.deps.onCreated) {
      try {
        await this.deps.onCreated(result.id);
      } catch {
        // the URL just stays /songs/new; the editor already knows the id
      }
    }
    await this.refreshRenders(result.id, text);
  }

  async overwrite(): Promise<void> {
    const id = this.state.id;
    if (id === null) return;
    let v = this.state.conflictVersion;
    if (v === undefined) {
      try {
        const r = await this.deps.fetch(id);
        if (!r.ok) return this.dispatch({ type: "result", result: r });
        v = r.record.version;
      } catch (e) {
        return this.dispatch({ type: "failed", message: errText(e) });
      }
    }
    await this.save(v);
  }

  async reloadTheirs(): Promise<void> {
    const id = this.state.id;
    if (id === null || !this.deps.confirm("Replace your text with the version on the server? Your edits will be lost."))
      return;
    try {
      const r = await this.deps.fetch(id);
      if (!r.ok) return this.dispatch({ type: "result", result: r });
      this.poll++;
      this.known = knownFromRecord(r.record);
      this.lastRenders = r.record.renders;
      this.dispatch({ type: "reloaded", text: r.record.source, version: r.record.version });
    } catch (e) {
      this.dispatch({ type: "failed", message: errText(e) });
    }
  }

  private hasPending(text: string): boolean {
    const p = buildPreview(text, this.known);
    return p.ok && p.sections.some((s) => s.blocks.some((b) => b.block.type === "ly" && !b.render));
  }

  /** Pull the save into the cache, then poll until its ly blocks have rendered. */
  private async refreshRenders(id: string, saved: string): Promise<void> {
    const token = this.poll;
    const live = () => !this.destroyed && token === this.poll;
    if (!(await this.deps.sync("now")).ok) return live() ? this.note(staleText) : undefined;
    for (let attempt = 0; ; attempt++) {
      if (!live()) return;
      const rec = await this.deps.readCached(id);
      if (!live()) return;
      if (rec && rec.source === saved) {
        this.known = adoptRenders(this.known, saved, this.lastRenders, rec.renders);
        this.lastRenders = rec.renders;
        this.onChange();
      }
      if (!this.hasPending(saved)) return;
      if (attempt >= POLL_ATTEMPTS) return this.note(slowRenderText);
      await this.deps.sleep(POLL_MS);
      if (!live()) return;
      const r = await this.deps.sync("ifStale");
      if (!live()) return;
      if (!r.ok) return this.note(staleText);
    }
  }
}
