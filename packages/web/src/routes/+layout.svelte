<script lang="ts">
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import { get } from "svelte/store";
  import FinishSignIn from "../lib/components/FinishSignIn.svelte";
  import SignIn from "../lib/components/SignIn.svelte";
  import { getMeta, openLibrary } from "../lib/db";
  import { hasPendingRenders } from "../lib/reader";
  import {
    decideScreen,
    fetchMe,
    inviteCodeFromPath,
    loginPath,
    type Provider,
    rememberInviteCode,
  } from "../lib/session";
  import {
    cacheVersion,
    failureText,
    lastResult,
    pollWhilePending,
    refreshStatus,
    runSync,
    status,
    syncing,
  } from "../lib/syncState";

  let { children } = $props();
  let isAdmin = $state(false);
  /** Set when signed in with OIDC but not yet a member: show the claim/invite screen. */
  let pendingName = $state<string | null>(null);
  /** Set when there is a choice of providers to sign in with. */
  let choices = $state<Provider[] | null>(null);
  /** The start-up sign-in decision is made; background syncs may run. They never redirect. */
  let started = $state(false);

  async function loadAdmin(): Promise<void> {
    const db = await openLibrary();
    try {
      isAdmin = (await getMeta(db, "me"))?.isAdmin === true;
    } finally {
      db.close();
    }
  }

  /** One provider: go straight to it. Several: let the visitor pick. */
  function signIn(providers: Provider[]): void {
    if (providers.length === 1) return location.assign(loginPath(providers[0]!.id));
    choices = providers;
  }

  /** The session ended while the app was open: ask the server which providers there are. */
  async function signInAgain(): Promise<void> {
    const me = await fetchMe();
    if (me.kind === "signedOut") signIn(me.providers);
    else location.reload();
  }

  async function start(): Promise<void> {
    // An invite link: keep the code across the sign-in round trip (the callback lands on /).
    const code = inviteCodeFromPath(location.pathname);
    if (code) rememberInviteCode(sessionStorage, code);
    await refreshStatus();
    const me = await fetchMe();
    const screen = decideScreen(me, { hasCache: !!get(status)?.songCount, onInvite: code !== null });
    if (screen === "login" && me.kind === "signedOut") return signIn(me.providers);
    if (screen === "finishSignIn" && me.kind === "pending") {
      pendingName = me.name;
      return;
    }
    const r = await runSync("ifStale");
    if (!r.ok && r.reason === "unauthorized" && !$status?.songCount) return void signInAgain();
    started = true;
  }

  /** Pick up changes made elsewhere; failures (offline, signed out) only show the status line. */
  function backgroundSync(): void {
    if (started && !get(syncing)) void runSync("ifStale");
  }

  onMount(() => {
    void start();
    const onVisible = () => document.visibilityState === "visible" && backgroundSync();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", backgroundSync);
    const unsubscribe = cacheVersion.subscribe(() => void loadAdmin());
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", backgroundSync);
      unsubscribe();
    };
  });

  // While the open song still awaits renders for its current version, keep syncing (bounded).
  $effect(() => {
    const id = page.route.id === "/songs/[id]" ? page.params.id : undefined;
    if (!started || !id) return;
    return pollWhilePending(
      async () => {
        if (document.visibilityState !== "visible" || get(syncing)) return false;
        const db = await openLibrary();
        try {
          const record = await db.get("songs", id);
          return record !== undefined && hasPendingRenders(record);
        } finally {
          db.close();
        }
      },
      () => runSync("ifStale"),
    );
  });
</script>

{#if choices !== null}
  <SignIn providers={choices} />
{:else if pendingName !== null}
  <FinishSignIn name={pendingName} />
{:else}
<nav>
  <a href="/">Library</a>
  <a href="/playlists">Playlists</a>
  <a href="/setlists">Set lists</a>
  <a href="/account">Account</a>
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
    {#if $lastResult.reason === "unauthorized"}<button type="button" onclick={signInAgain}>Sign in</button>{/if}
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
