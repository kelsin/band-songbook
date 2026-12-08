<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "../../lib/api";
  import { openLibrary, type Setlist } from "../../lib/db";
  import { setlistBody } from "../../lib/setlist";
  import { afterMutation, cacheVersion, mutationNotice } from "../../lib/syncState";

  let setlists = $state<Setlist[]>([]);
  let newName = $state("");
  let newDate = $state("");
  let newVenue = $state("");
  let message = $state("");

  onMount(() =>
    cacheVersion.subscribe(async () => {
      const db = await openLibrary();
      try {
        setlists = (await db.getAll("setlists")).sort((a, b) => a.name.localeCompare(b.name));
      } finally {
        db.close();
      }
    }),
  );

  async function create() {
    if (!newName.trim()) return;
    message = "";
    const r = await afterMutation(await api.createSetlist(setlistBody({ name: newName, date: newDate, venue: newVenue, entries: [] })));
    message = mutationNotice(r);
    if (r.result.ok) newName = newDate = newVenue = "";
  }
</script>

<main>
  <h1>Set lists</h1>
  {#if message}<p role="alert">{message}</p>{/if}
  <form onsubmit={(e) => { e.preventDefault(); void create(); }}>
    <input placeholder="New set list name" aria-label="New set list name" maxlength="200" bind:value={newName} />
    <input type="date" aria-label="Date" bind:value={newDate} />
    <input placeholder="Venue" aria-label="Venue" maxlength="200" bind:value={newVenue} />
    <button type="submit">Create</button>
  </form>
  <ul>
    {#each setlists as s (s.id)}
      <li><a href={`/setlists/${s.id}`}>{s.name}</a>{s.date ? ` · ${s.date}` : ""}{s.venue ? ` · ${s.venue}` : ""} ({s.entries.length})</li>
    {:else}
      <li>No set lists.</li>
    {/each}
  </ul>
</main>
