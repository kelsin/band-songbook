<script lang="ts">
  import { onMount } from "svelte";
  import { type LibraryStatus, openLibrary, readStatus } from "../lib/db";
  import { type SyncResult, syncIfStale, syncNow } from "../lib/sync";

  const LOGIN = "/auth/login";

  let status = $state<LibraryStatus | null>(null);
  let result = $state<SyncResult | null>(null);
  let syncing = $state(false);

  async function refreshStatus(): Promise<void> {
    const db = await openLibrary();
    try {
      status = await readStatus(db);
    } finally {
      db.close();
    }
  }

  async function run(sync: () => Promise<SyncResult>): Promise<void> {
    syncing = true;
    try {
      result = await sync();
      await refreshStatus();
      // Nothing cached to fall back on: send the user straight to sign in.
      if (!result.ok && result.reason === "unauthorized" && !status?.songCount) location.assign(LOGIN);
    } finally {
      syncing = false;
    }
  }

  onMount(() => {
    void refreshStatus().then(() => run(() => syncIfStale()));
  });

  const messages = {
    offline: "Offline: showing the cached library.",
    unauthorized: "Your session has expired.",
    error: "Sync failed: showing the cached library.",
  } as const;
</script>

<main>
  <h1>Band Songbook</h1>

  {#if status}
    <p>
      {status.songCount} song{status.songCount === 1 ? "" : "s"} cached.
      {#if status.syncedAt}
        Last synced {new Date(status.syncedAt).toLocaleString()}.
      {:else}
        Never synced.
      {/if}
    </p>
  {/if}

  {#if result && !result.ok}
    <p role="status">
      {messages[result.reason]}
      {#if result.reason === "unauthorized"}
        <a href={LOGIN} data-sveltekit-reload>Sign in</a>
      {/if}
    </p>
  {/if}

  <button type="button" disabled={syncing} onclick={() => run(() => syncNow())}>
    {syncing ? "Syncing…" : "Sync now"}
  </button>
</main>
