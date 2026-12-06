<script lang="ts">
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import Editor from "../../../../lib/components/Editor.svelte";
  import { openLibrary, type SongRecord } from "../../../../lib/db";
  import { fetchSong } from "../../../../lib/editor";

  let state = $state<{ status: "loading" } | { status: "missing"; message: string } | { status: "ready"; record: SongRecord }>(
    { status: "loading" },
  );

  onMount(async () => {
    const id = page.params.id ?? "";
    const db = await openLibrary();
    let record: SongRecord | undefined;
    try {
      record = await db.get("songs", id);
    } finally {
      db.close();
    }
    if (record) return void (state = { status: "ready", record });
    // Not synced to this device yet: editing needs the server anyway.
    try {
      const r = await fetchSong(id);
      state = r.ok ? { status: "ready", record: r.record } : { status: "missing", message: "Editing needs a connection." };
    } catch (e) {
      state = { status: "missing", message: (e as Error).message };
    }
  });
</script>

{#if state.status === "loading"}
  <p>Loading…</p>
{:else if state.status === "missing"}
  <p>{state.message}</p>
  <a href="/">Back to the library</a>
{:else}
  <Editor id={state.record.id} source={state.record.source} version={state.record.version} renders={state.record.renders} />
{/if}
