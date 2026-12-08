<script lang="ts">
  import { onMount } from "svelte";
  import {
    acceptInvite,
    claimAdmin,
    claimErrorText,
    type ClaimResult,
    forgetInviteCode,
    peekInviteCode,
    signOut,
  } from "../session";

  let { name }: { name: string } = $props();

  let token = $state("");
  let busy = $state(false);
  let message = $state("");
  let accepting = $state(false);

  /** Success (or already a member): reload so the layout sees a full session and syncs. */
  function handle(r: ClaimResult) {
    if (r.ok || r.error === "already_registered") {
      location.assign("/");
      return;
    }
    if (r.error === "unauthorized") {
      location.assign("/");
      return;
    }
    message = claimErrorText(r);
  }

  async function useAnother() {
    await signOut();
    location.assign("/");
  }

  onMount(async () => {
    const code = peekInviteCode(sessionStorage);
    if (!code) return;
    accepting = true;
    const r = await acceptInvite(code);
    // Keep the code only when retrying could help (including after signing in again).
    const retry = !r.ok && ["offline", "rate_limited", "error", "unauthorized"].includes(r.error);
    if (!retry) forgetInviteCode(sessionStorage);
    accepting = false;
    handle(r);
  });

  async function claim(e: SubmitEvent) {
    e.preventDefault();
    if (!token.trim()) return;
    busy = true;
    message = "";
    const r = await claimAdmin(token.trim());
    busy = false;
    if (!r.ok) token = "";
    handle(r);
  }
</script>

<main>
  <h1>Finish signing in</h1>
  <p>Signed in{name ? ` as ${name}` : ""}, but this account is not a member of this songbook yet.</p>

  {#if accepting}
    <p role="status">Accepting your invite…</p>
  {:else}
    {#if message}<p role="alert">{message}</p>{/if}
    <p>To join, open the invite link an admin sent you.</p>
    <p>
      Already have an account? Sign in with your original method, then link this one under Sign-in methods.
      <button type="button" onclick={useAnother}>Use a different sign-in method</button>
    </p>

    <h2>Set up this songbook</h2>
    <form onsubmit={claim}>
      <label>
        Setup token
        <input type="password" autocomplete="off" bind:value={token} disabled={busy} />
      </label>
      <button type="submit" disabled={busy || !token.trim()}>{busy ? "Claiming…" : "Become admin"}</button>
    </form>
  {/if}
</main>

<style>
  main {
    max-width: 32rem;
    margin: 0 auto;
    padding: 1rem;
  }
  form {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: end;
  }
  label {
    display: flex;
    flex-direction: column;
  }
  button {
    min-height: 44px;
  }
</style>
