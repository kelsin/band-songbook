<script lang="ts">
  import { onMount } from "svelte";
  import type { SmartFilter } from "@songbook/format";
  import { api } from "../api";
  import { openLibrary } from "../db";
  import { listSongs, type SongSummary, tuningLabel } from "../library";
  import { addView, builtInViews, listSavedViews, removeView, type SmartView } from "../smartViews";
  import { afterMutation, cacheVersion, mutationNotice } from "../syncState";

  let records = $state<Awaited<ReturnType<typeof loadAll>>>([]);
  let query = $state("");
  let showArchived = $state(false);
  let selected = $state(""); // "b:<name>" built-in, "s:<name>" saved, "" none
  let saved = $state<SmartView[]>(listSavedViews());
  let message = $state("");

  // tiny filter editor
  let editTuning = $state("");
  let editTag = $state("");
  let editName = $state("");

  async function loadAll() {
    const db = await openLibrary();
    try {
      return await db.getAll("songs");
    } finally {
      db.close();
    }
  }

  onMount(() => cacheVersion.subscribe(() => void loadAll().then((r) => (records = r))));

  const all = $derived(listSongs(records, { showArchived: true }));
  const builtIns = $derived(builtInViews(all));
  const tunings = $derived([...new Set(all.map((s) => s.tuning))].sort());
  const tags = $derived([...new Set(all.flatMap((s) => s.tags))].sort());
  const view = $derived.by((): SmartFilter | undefined => {
    if (selected.startsWith("b:")) return builtIns.find((v) => `b:${v.name}` === selected)?.filter;
    if (selected.startsWith("s:")) return saved.find((v) => `s:${v.name}` === selected)?.filter;
    return undefined;
  });
  const songs = $derived<SongSummary[]>(listSongs(records, { query, showArchived, view }));

  function currentFilter(): SmartFilter {
    const all: SmartFilter["all"] = [];
    if (editTuning) all.push({ field: "tuning", op: "is", value: editTuning });
    if (editTag) all.push({ field: "tag", op: "is", value: editTag });
    if (!showArchived) all.push({ field: "archived", op: "is", value: false });
    return { all };
  }

  function saveView() {
    const name = editName.trim();
    if (!name) return;
    addView({ name, filter: currentFilter() });
    saved = listSavedViews();
    selected = `s:${name}`;
    editName = "";
  }

  function deleteSelected() {
    if (!selected.startsWith("s:")) return;
    removeView(selected.slice(2));
    saved = listSavedViews();
    selected = "";
  }

  async function archive(s: SongSummary) {
    message = "";
    message = mutationNotice(await afterMutation(await api.archive(s.id, !s.archived)));
  }

  const offline = $derived(typeof navigator !== "undefined" && navigator.onLine === false);
</script>

<main>
  <h1>Band Songbook</h1>
  <a href="/songs/new">New song</a>

  <input type="search" placeholder="Search title, artist or tag" aria-label="Search" bind:value={query} />
  <label><input type="checkbox" bind:checked={showArchived} /> Show archived</label>

  <label>
    Smart view
    <select bind:value={selected}>
      <option value="">All songs</option>
      {#each builtIns as v (v.name)}<option value={`b:${v.name}`}>{v.name}</option>{/each}
      {#each saved as v (v.name)}<option value={`s:${v.name}`}>{v.name} (saved)</option>{/each}
    </select>
  </label>
  {#if selected.startsWith("s:")}
    <button type="button" onclick={deleteSelected}>Delete saved view</button>
  {/if}

  <details>
    <summary>Save current filter as…</summary>
    <label>
      Tuning
      <select bind:value={editTuning}>
        <option value="">Any</option>
        {#each tunings as t (t)}<option value={t}>{tuningLabel(t)}</option>{/each}
      </select>
    </label>
    <label>
      Tag
      <select bind:value={editTag}>
        <option value="">Any</option>
        {#each tags as t (t)}<option value={t}>{t}</option>{/each}
      </select>
    </label>
    <input placeholder="View name" aria-label="View name" bind:value={editName} />
    <button type="button" onclick={saveView}>Save view</button>
  </details>

  {#if message}<p role="alert">{message}</p>{/if}

  {#if songs.length === 0}
    <p>No songs.</p>
  {:else}
    <ul>
      {#each songs as s (s.id)}
        <li>
          <a href={`/songs/${s.id}`}>{s.title}</a>
          {#if s.artist}<span> · {s.artist}</span>{/if}
          <span> · {tuningLabel(s.tuning)}</span>
          {#if s.archived}<em> (archived)</em>{/if}
          <button type="button" disabled={offline} onclick={() => archive(s)}>
            {s.archived ? "Restore" : "Archive"}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if offline}<p>Needs a connection to archive or restore.</p>{/if}
</main>
