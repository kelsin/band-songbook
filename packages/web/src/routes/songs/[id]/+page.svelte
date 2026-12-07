<script lang="ts">
  import { page } from "$app/state";
  import Reader from "../../../lib/components/Reader.svelte";
  import { getMeta, openLibrary, type SongRecord } from "../../../lib/db";
  import { cacheVersion } from "../../../lib/syncState";
  import { initViewAs } from "../../../lib/viewAs";

  let state = $state<
    { status: "loading" } | { status: "missing" } | { status: "ready"; record: SongRecord; roles: string[]; mine: string[] }
  >({ status: "loading" });

  // Reload on every cache change, so a sync that brings a new version or its renders shows at once.
  $effect(() => {
    const id = page.params.id ?? "";
    let first = true;
    return cacheVersion.subscribe(async () => {
      const db = await openLibrary();
      try {
        const record = await db.get("songs", id);
        const [me, roles] = await Promise.all([getMeta(db, "me"), getMeta(db, "roles")]);
        if (id !== (page.params.id ?? "")) return;
        if (first) initViewAs(me);
        first = false;
        state = record
          ? { status: "ready", record, roles: roles ?? [], mine: me?.roles ?? [] }
          : { status: "missing" };
      } finally {
        db.close();
      }
    });
  });
</script>

<main>
  {#if state.status === "loading"}
    <p>Loading…</p>
  {:else if state.status === "missing"}
    <p>Song not found. It may not have synced yet.</p>
    <a href="/">Back to the library</a>
  {:else}
    <a href={`/songs/${encodeURIComponent(state.record.id)}/edit`}>Edit</a>
    <Reader record={state.record} roles={state.roles} mine={state.mine} />
  {/if}
</main>
