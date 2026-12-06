<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "../api";
  import { openLibrary, type Playlist } from "../db";
  import { afterMutation, cacheVersion, mutationNotice } from "../syncState";

  let playlists = $state<Playlist[]>([]);
  let newName = $state("");
  let message = $state("");

  onMount(() =>
    cacheVersion.subscribe(async () => {
      const db = await openLibrary();
      try {
        playlists = (await db.getAll("playlists")).sort((a, b) => a.name.localeCompare(b.name));
      } finally {
        db.close();
      }
    }),
  );

  /** Returns whether the server accepted the change. */
  async function run<T>(p: Promise<import("../api").ApiResult<T>>): Promise<boolean> {
    message = "";
    const r = await afterMutation(await p);
    message = mutationNotice(r);
    return r.result.ok;
  }

  async function create() {
    const name = newName.trim();
    if (!name) return;
    if (await run(api.createPlaylist(name))) newName = "";
  }

  async function rename(p: Playlist) {
    const name = prompt("Rename playlist", p.name)?.trim();
    if (name) await run(api.savePlaylist(p.id, name, p.songIds));
  }

  async function remove(p: Playlist) {
    if (confirm(`Delete playlist "${p.name}" for everyone?`)) await run(api.deletePlaylist(p.id));
  }
</script>

<main>
  <h1>Playlists</h1>
  {#if message}<p role="alert">{message}</p>{/if}
  <form onsubmit={(e) => { e.preventDefault(); void create(); }}>
    <input placeholder="New playlist name" aria-label="New playlist name" bind:value={newName} />
    <button type="submit">Create</button>
  </form>
  <ul>
    {#each playlists as p (p.id)}
      <li>
        <a href={`/playlists/${p.id}`}>{p.name}</a> ({p.songIds.length})
        <button type="button" onclick={() => rename(p)}>Rename</button>
        <button type="button" onclick={() => remove(p)}>Delete</button>
      </li>
    {:else}
      <li>No playlists.</li>
    {/each}
  </ul>
</main>
