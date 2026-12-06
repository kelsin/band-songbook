<script lang="ts">
  import { sanitizeSvg } from "../svg";
  import "./svg.css";

  const KEY = "songbook.chordDiagrams";
  let {
    chords,
    svgs,
    errors,
  }: { chords: string[]; svgs: Record<string, string>; errors: Record<string, string> } = $props();

  function load(): boolean {
    try {
      return localStorage.getItem(KEY) !== "hidden";
    } catch {
      return true;
    }
  }
  let shown = $state(load());

  function toggle(): void {
    shown = !shown;
    try {
      localStorage.setItem(KEY, shown ? "shown" : "hidden");
    } catch {
      // storage unavailable: choice just won't persist
    }
  }
</script>

{#if chords.length}
  <div class="chord-diagrams">
    <button type="button" aria-expanded={shown} onclick={toggle}>
      {shown ? "Hide" : "Show"} chord diagrams
    </button>
    {#if shown}
      <ul class="diagrams">
        {#each chords as name (name)}
          <li>
            <span class="diagram-name">{name}</span>
            {#if svgs[name] && !errors[name]}
              <span class="svg">{@html sanitizeSvg(svgs[name])}</span>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

<style>
  button {
    font: inherit;
    padding: 0.5rem 1rem;
    min-height: 44px;
  }
  .diagrams {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem;
    list-style: none;
    padding: 0;
  }
  li {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 8rem;
  }
  .diagram-name {
    font-weight: bold;
  }
</style>
