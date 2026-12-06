<script lang="ts">
  import { onMount } from "svelte";
  import { get } from "svelte/store";
  import FinishSignIn from "../lib/components/FinishSignIn.svelte";
  import { getMeta, openLibrary } from "../lib/db";
  import { decideScreen, fetchMe, inviteCodeFromPath, rememberInviteCode } from "../lib/session";
  import { cacheVersion, failureText, lastResult, refreshStatus, runSync, status, syncing } from "../lib/syncState";

  let { children } = $props();
  const LOGIN = "/auth/login";
  let isAdmin = $state(false);
  /** Set when signed in with OIDC but not yet a member: show the claim/invite screen. */
  let pendingName = $state<string | null>(null);

  async function loadAdmin(): Promise<void> {
    const db = await openLibrary();
    try {
      isAdmin = (await getMeta(db, "me"))?.isAdmin === true;
    } finally {
      db.close();
    }
  }

  async function start(): Promise<void> {
    // An invite link: keep the code across the sign-in round trip (the callback lands on /).
    const code = inviteCodeFromPath(location.pathname);
    if (code) rememberInviteCode(sessionStorage, code);
    await refreshStatus();
    const me = await fetchMe();
    const screen = decideScreen(me, { hasCache: !!get(status)?.songCount, onInvite: code !== null });
    if (screen === "login") return location.assign(LOGIN);
    if (screen === "finishSignIn" && me.kind === "pending") {
      pendingName = me.name;
      return;
    }
    const r = await runSync("ifStale");
    if (!r.ok && r.reason === "unauthorized" && !$status?.songCount) location.assign(LOGIN);
  }

  onMount(() => {
    void start();
    return cacheVersion.subscribe(() => void loadAdmin());
  });
</script>

{#if pendingName !== null}
  <FinishSignIn name={pendingName} />
{:else}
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
{/if}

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
