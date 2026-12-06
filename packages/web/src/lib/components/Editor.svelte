<script lang="ts">
  import { beforeNavigate, replaceState } from "$app/navigation";
  import { onMount } from "svelte";
  import { openLibrary, type SongRenders } from "../db";
  import { buildPreview, EditorController, fetchSong, leaveDecision, saveSong } from "../editor";
  import type { ReaderSection } from "../reader";
  import { runSync } from "../syncState";
  import Section from "./Section.svelte";

  let {
    id,
    source,
    version,
    renders,
  }: { id: string | null; source: string; version: number; renders: SongRenders | null } = $props();

  async function readCached(songId: string) {
    const db = await openLibrary();
    try {
      return await db.get("songs", songId);
    } finally {
      db.close();
    }
  }

  // Props seed the editor once; afterwards the controller owns its state.
  // svelte-ignore state_referenced_locally
  const ctl = new EditorController(
    { id, source, version, renders },
    {
      save: (songId, text, base) => saveSong(songId, text, base),
      fetch: (songId) => fetchSong(songId),
      sync: runSync,
      readCached,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      confirm: (msg) => confirm(msg),
      onCreated: (newId) => replaceState(`/songs/${encodeURIComponent(newId)}/edit`, {}),
    },
    () => {
      ed = ctl.state;
      known = ctl.known;
    },
  );
  let ed = $state(ctl.state);
  let known = $state(ctl.known);
  // svelte-ignore state_referenced_locally
  let parsedText = $state(source);
  let online = $state(true);
  let timer: ReturnType<typeof setTimeout> | undefined;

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
      if (online) ctl.dispatch({ type: "online" });
    };
    update();
    addEventListener("online", update);
    addEventListener("offline", update);
    return () => {
      ctl.destroy();
      clearTimeout(timer);
      removeEventListener("online", update);
      removeEventListener("offline", update);
    };
  });

  beforeNavigate((nav) => {
    if (leaveDecision(ed.dirty, nav.type, (msg) => confirm(msg)) === "cancel") nav.cancel();
  });

  function onInput(e: Event) {
    ctl.input((e.currentTarget as HTMLTextAreaElement).value);
    clearTimeout(timer);
    timer = setTimeout(() => (parsedText = ctl.state.text), 150);
  }

  const save = () => ctl.save();
  const overwrite = () => ctl.overwrite();
  async function reloadTheirs() {
    await ctl.reloadTheirs();
    clearTimeout(timer);
    parsedText = ctl.state.text;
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
      {#if online}<button type="button" onclick={() => ctl.dispatch({ type: "online" })}>Try again</button>{/if}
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
