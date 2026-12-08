<script lang="ts">
  import { loginPath, type Provider } from "../session";

  let { providers }: { providers: Provider[] } = $props();
</script>

<main>
  <h1>Sign in</h1>
  {#if providers.length === 0}
    <p role="alert">No sign-in method is available. Check that the server is reachable.</p>
  {/if}
  <ul>
    {#each providers as p (p.id)}
      <li><a class="button" href={loginPath(p.id)} data-sveltekit-reload>Sign in with {p.name}</a></li>
    {/each}
  </ul>
</main>

<style>
  main {
    max-width: 32rem;
    margin: 0 auto;
    padding: 1rem;
  }
  ul {
    list-style: none;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .button {
    display: block;
    min-height: 44px;
    line-height: 44px;
    text-align: center;
    border: 1px solid currentColor;
    border-radius: 4px;
  }
</style>
