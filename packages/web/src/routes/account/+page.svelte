<script lang="ts">
  import { onMount } from "svelte";
  import { type Account, fetchAccount, linkMessage, startLink, unlinkIdentity } from "../../lib/session";

  let account = $state<Account | null>(null);
  let loaded = $state(false);
  let message = $state<{ ok: boolean; text: string } | null>(null);

  const providerName = (id: string, account: Account) => account.providers.find((p) => p.id === id)?.name ?? id;

  async function load() {
    account = await fetchAccount();
    loaded = true;
  }

  onMount(() => {
    message = linkMessage(new URLSearchParams(location.search).get("link"));
    void load();
  });

  async function link(id: string) {
    const url = await startLink(id);
    if (url) location.assign(url);
    else message = { ok: false, text: "Could not start linking. Try again." };
  }

  async function unlink(id: string, label: string) {
    if (!confirm(`Remove ${label} as a way to sign in?`)) return;
    const r = await unlinkIdentity(id);
    message =
      r === "ok"
        ? { ok: true, text: "Sign-in method removed." }
        : { ok: false, text: r === "last" ? "You cannot remove your only sign-in method." : "Could not remove it. Try again." };
    await load();
  }
</script>

<main>
  <h1>Sign-in methods</h1>
  {#if message}<p role={message.ok ? "status" : "alert"}>{message.text}</p>{/if}
  {#if !loaded}
    <p>Loading…</p>
  {:else if !account}
    <p role="alert">Could not load your sign-in methods. You may be offline.</p>
  {:else}
    <ul>
      {#each account.identities as i (i.id)}
        <li>
          {providerName(i.provider, account)}: {i.name}
          {#if account.identities.length > 1}
            <button type="button" onclick={() => unlink(i.id, providerName(i.provider, account!))}>Unlink</button>
          {/if}
        </li>
      {/each}
    </ul>
    {#each account.providers.filter((p) => !account!.identities.some((i) => i.provider === p.id)) as p (p.id)}
      <p><button type="button" onclick={() => link(p.id)}>Link {p.name}</button></p>
    {/each}
  {/if}
</main>

<style>
  main {
    max-width: 32rem;
    margin: 0 auto;
    padding: 1rem;
  }
  button {
    min-height: 44px;
  }
</style>
