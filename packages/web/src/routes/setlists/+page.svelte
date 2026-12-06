<script lang="ts">
  import { onMount } from "svelte";
  import { openLibrary, type Setlist } from "../../lib/db";
  import { cacheVersion } from "../../lib/syncState";

  let setlists = $state<Setlist[]>([]);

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
</script>

<main>
  <h1>Set lists</h1>
  <ul>
    {#each setlists as s (s.id)}
      <li><a href={`/setlists/${s.id}`}>{s.name}</a>{s.date ? ` · ${s.date}` : ""}{s.venue ? ` · ${s.venue}` : ""} ({s.entries.length})</li>
    {:else}
      <li>No set lists.</li>
    {/each}
  </ul>
</main>
