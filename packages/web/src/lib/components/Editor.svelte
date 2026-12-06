<script lang="ts">
  import { beforeNavigate, replaceState } from "$app/navigation";
  import { onMount } from "svelte";
  import { openLibrary, type SongRenders } from "../db";
  import {
    adoptRenders,
    buildPreview,
    type EditorAction,
    editorReducer,
    fetchSong,
    initialEditor,
    knownFromRecord,
    type SaveResult,
    saveSong,
  } from "../editor";
  import type { ReaderSection } from "../reader";
  import { runSync, staleText } from "../syncState";
  import Section from "./Section.svelte";

  let {
    id,
    source,
    version,
    renders,
  }: { id: string | null; source: string; version: number; renders: SongRenders | null } = $props();

  // Props seed the editor once; afterwards the editor owns its state.
  // svelte-ignore state_referenced_locally
  let ed = $state(initialEditor(id, source, version));
  // svelte-ignore state_referenced_locally
  let known = $state(knownFromRecord({ source, renders }));
  // svelte-ignore state_referenced_locally
  let lastRenders: SongRenders | null = renders;
  // svelte-ignore state_referenced_locally
  let parsedText = $state(source);
  let online = $state(true);
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const dispatch = (a: EditorAction) => (ed = editorReducer(ed, a));

  const preview = $derived(buildPreview(parsedText, known));
  let lastGood: ReaderSection[] = [];
  const sections = $derived.by(() => {
    if (preview.ok) lastGood = preview.sections;
    return lastGood;
  });
  const errors = $derived([...(preview.ok ? [] : preview.errors), ...ed.serverErrors]);
  const editable = $derived(online && ed.status !== "offline");

  onMount(() => {
    const update = () => {
      online = navigator.onLine;
      if (online) dispatch({ type: "online" });
    };
    update();
    addEventListener("online", update);
    addEventListener("offline", update);
    return () => {
      destroyed = true;
      clearTimeout(timer);
      removeEventListener("online", update);
      removeEventListener("offline", update);
    };
  });

  beforeNavigate((nav) => {
    if (!ed.dirty) return;
    if (nav.type === "leave") nav.cancel(); // the browser asks
    else if (!confirm("You have unsaved changes. Leave anyway?")) nav.cancel();
  });

  function onInput(e: Event) {
    dispatch({ type: "input", text: (e.currentTarget as HTMLTextAreaElement).value });
    clearTimeout(timer);
    timer = setTimeout(() => (parsedText = ed.text), 150);
  }

  const hasPending = (text: string) => {
    const p = buildPreview(text, known);
    return p.ok && p.sections.some((s) => s.blocks.some((b) => b.block.type === "ly" && !b.render));
  };

  async function readCached(songId: string) {
    const db = await openLibrary();
    try {
      return await db.get("songs", songId);
    } finally {
      db.close();
    }
  }

  /** Pull the save into the cache, then keep polling until its blocks have rendered. */
  async function refreshRenders(songId: string, saved: string) {
    if (!(await runSync("now")).ok) {
      ed.message = staleText;
      return;
    }
    for (let attempt = 0; ; attempt++) {
      const rec = await readCached(songId);
      if (rec && rec.source === saved) {
        known = adoptRenders(known, saved, lastRenders, rec.renders);
        lastRenders = rec.renders;
      }
      if (destroyed || attempt >= 15 || !hasPending(saved)) return;
      await new Promise((r) => setTimeout(r, 2000));
      if ((await runSync("ifStale")).ok === false) return;
    }
  }

  async function save(baseVersion = ed.baseVersion) {
    const text = ed.text;
    const wasNew = ed.id === null;
    dispatch({ type: "saving" });
    let result: SaveResult;
    try {
      result = await saveSong(ed.id, text, baseVersion);
    } catch (e) {
      dispatch({ type: "failed", message: (e as Error).message });
      return;
    }
    dispatch({ type: "result", result });
    if (!result.ok) return;
    parsedText = text;
    if (wasNew) await replaceState(`/songs/${encodeURIComponent(result.id)}/edit`, {});
    await refreshRenders(result.id, text);
  }

  async function reloadTheirs() {
    if (ed.id === null || !confirm("Replace your text with the version on the server? Your edits will be lost.")) return;
    try {
      const r = await fetchSong(ed.id);
      if (!r.ok) return dispatch({ type: "result", result: r });
      dispatch({ type: "reloaded", text: r.record.source, version: r.record.version });
      known = knownFromRecord(r.record);
      lastRenders = r.record.renders;
      parsedText = r.record.source;
    } catch (e) {
      dispatch({ type: "failed", message: (e as Error).message });
    }
  }

  async function overwrite() {
    if (ed.id === null) return;
    let v = ed.conflictVersion;
    if (v === undefined) {
      try {
        const r = await fetchSong(ed.id);
        if (!r.ok) return dispatch({ type: "result", result: r });
        v = r.record.version;
      } catch (e) {
        return dispatch({ type: "failed", message: (e as Error).message });
      }
    }
    await save(v);
  }
</script>

<main>
  <div class="bar">
    {#if ed.id}<a href={`/songs/${encodeURIComponent(ed.id)}`}>View song</a>{/if}
    <button type="button" disabled={!editable || ed.status === "saving" || (!ed.dirty && ed.id !== null) || !preview.ok} onclick={() => save()}>
      {ed.status === "saving" ? "Saving…" : ed.id === null ? "Create" : "Save"}
    </button>
    {#if ed.dirty}<span>Unsaved changes</span>{/if}
    {#if ed.message}<span role="status">{ed.message}</span>{/if}
  </div>

  {#if !editable}
    <p role="alert">
      Editing needs a connection. Your text is kept here.
      {#if online}<button type="button" onclick={() => dispatch({ type: "online" })}>Try again</button>{/if}
    </p>
  {/if}

  {#if ed.status === "conflict"}
    <div role="alert" class="conflict">
      <button type="button" onclick={reloadTheirs}>Reload theirs</button>
      <button type="button" onclick={overwrite}>Overwrite</button>
    </div>
  {/if}

  <div class="panes">
    <div class="source">
      <textarea
        aria-label="Song source"
        spellcheck="false"
        value={ed.text}
        oninput={onInput}
        disabled={!editable}
        readonly={ed.status === "saving"}
      ></textarea>
      {#if errors.length}
        <ul class="errors" role="alert">
          {#each errors as err, i (i)}<li>Line {err.line}: {err.message}</li>{/each}
        </ul>
      {/if}
    </div>
    <div class="preview" aria-label="Preview">
      {#each sections as section, i (i)}
        <Section {section} />
      {/each}
    </div>
  </div>
</main>

<style>
  main {
    padding: 0.5rem;
  }
  .bar,
  .conflict {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    align-items: center;
    margin-bottom: 0.5rem;
  }
  .panes {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(20rem, 1fr));
    gap: 1rem;
  }
  textarea {
    width: 100%;
    min-height: 70vh;
    font-family: monospace;
    font-size: 1rem;
    box-sizing: border-box;
  }
  .errors {
    color: #b00020;
  }
  @media (prefers-color-scheme: dark) {
    .errors {
      color: #ff8a80;
    }
  }
</style>
