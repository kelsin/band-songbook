<script lang="ts">
  import { onMount } from "svelte";
  import { getMeta, openLibrary } from "../lib/db";
  import { cacheVersion, failureText, lastResult, refreshStatus, runSync, status, syncing } from "../lib/syncState";

  let { children } = $props();
  const LOGIN = "/auth/login";
  let isAdmin = $state(false);

  async function loadAdmin(): Promise<void> {
    const db = await openLibrary();
    try {
      isAdmin = (await getMeta(db, "me"))?.isAdmin === true;
    } finally {
      db.close();
    }
  }

  onMount(() => {
    void refreshStatus().then(async () => {
      const r = await runSync("ifStale");
      if (!r.ok && r.reason === "unauthorized" && !$status?.songCount) location.assign(LOGIN);
    });
    return cacheVersion.subscribe(() => void loadAdmin());
  });
</script>

<nav>
  <a href="/">Library</a>
  <a href="/playlists">Playlists</a>
  <a href="/setlists">Set lists</a>
  {#if isAdmin}<a href="/admin">Admin</a>{/if}
  <span class="sync">
    {#if $status}
      {$status.songCount} song{$status.songCount === 1 ? "" : "s"}
      {$status.syncedAt ? `· synced ${new Date($status.syncedAt).toLocaleString()}` : "· never synced"}
    {/if}
    <button type="button" disabled={$syncing} onclick={() => runSync("now")}>
      {$syncing ? "Syncing…" : "Sync now"}
    </button>
  </span>
</nav>

{#if $lastResult && !$lastResult.ok}
  <p role="status">
    {$lastResult.reason === "offline"
      ? "Offline: showing the cached library."
      : $lastResult.reason === "unauthorized"
        ? failureText.unauthorized
        : "Sync failed: showing the cached library."}
    {#if $lastResult.reason === "unauthorized"}<a href={LOGIN} data-sveltekit-reload>Sign in</a>{/if}
  </p>
{/if}

{@render children()}

<style>
  nav {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    align-items: center;
    padding: 0.5rem;
  }
  .sync {
    margin-left: auto;
  }
</style>
