<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "../api";
  import { openLibrary, type Playlist } from "../db";
  import { listSongs, type SongSummary } from "../library";
  import { afterMutation, cacheVersion, failureText } from "../syncState";

  let { id }: { id: string } = $props();

  let playlist = $state<Playlist | null | undefined>(undefined);
  let known = $state<Map<string, SongSummary>>(new Map());
  let message = $state("");
  let toAdd = $state("");

  onMount(() =>
    cacheVersion.subscribe(async () => {
      const db = await openLibrary();
      try {
        playlist = (await db.get("playlists", id)) ?? null;
        const records = await db.getAll("songs");
        known = new Map(listSongs(records, { showArchived: true }).map((s) => [s.id, s]));
      } finally {
        db.close();
      }
    }),
  );

  const candidates = $derived(
    [...known.values()].filter((s) => !s.archived && !playlist?.songIds.includes(s.id)).sort((a, b) => a.title.localeCompare(b.title)),
  );

  async function save(songIds: string[]) {
    if (!playlist) return;
    message = "";
    const r = await afterMutation(await api.savePlaylist(playlist.id, playlist.name, songIds));
    if (!r.ok) message = failureText[r.reason];
  }

  function move(i: number, d: number) {
    if (!playlist) return;
    const ids = [...playlist.songIds];
    const a = ids[i]!;
    ids[i] = ids[i + d]!;
    ids[i + d] = a;
    return save(ids);
  }
</script>

<main>
  {#if playlist === undefined}
    <p>Loading…</p>
  {:else if playlist === null}
    <p>Playlist not found. It may not have synced yet.</p>
    <a href="/playlists">Back to playlists</a>
  {:else}
    <h1>{playlist.name}</h1>
    {#if message}<p role="alert">{message}</p>{/if}
    <ol>
      {#each playlist.songIds as sid, i (sid + i)}
        {@const s = known.get(sid)}
        <li>
          {#if s}<a href={`/songs/${sid}`}>{s.title}</a>{:else}<span>(song not synced)</span>{/if}
          <button type="button" disabled={i === 0} onclick={() => move(i, -1)}>Up</button>
          <button type="button" disabled={i === playlist.songIds.length - 1} onclick={() => move(i, 1)}>Down</button>
          <button type="button" onclick={() => save(playlist!.songIds.filter((_, j) => j !== i))}>Remove</button>
        </li>
      {:else}
        <li>Empty playlist.</li>
      {/each}
    </ol>
    <select bind:value={toAdd} aria-label="Song to add">
      <option value="">Add a song…</option>
      {#each candidates as s (s.id)}<option value={s.id}>{s.title}</option>{/each}
    </select>
    <button type="button" disabled={!toAdd} onclick={() => { const a = toAdd; toAdd = ""; void save([...playlist!.songIds, a]); }}>Add</button>
  {/if}
</main>
