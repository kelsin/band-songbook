<script lang="ts">
  import { parseChordLine, type ReaderSection } from "../reader";
  import StaffTabToggle from "./StaffTabToggle.svelte";

  let { section }: { section: ReaderSection } = $props();
</script>

<section>
  <h2>
    {section.title}
    {#if section.roles.length}<small>{section.roles.join(", ")}</small>{/if}
  </h2>
  {#each section.blocks as { key, block, render } (key)}
    {#if block.type === "text"}
      <pre class="text">{block.text}</pre>
    {:else if block.type === "chords"}
      <div class="chords">
        {#each block.text.split("\n") as line, i (i)}
          <div class="line">
            {#each parseChordLine(line) as seg, j (j)}
              <span class="seg"
                ><span class="chord">{seg.chord}</span><span class="lyric">{seg.text}</span></span
              >
            {/each}
          </div>
        {/each}
      </div>
    {:else if !render}
      <p class="pending">Rendering…</p>
    {:else if !render.ok}
      <p class="error" role="alert">{render.error}</p>
    {:else}
      <StaffTabToggle instrument={block.instrument} staff={render.staff} tab={render.tab} />
    {/if}
  {/each}
</section>

<style>
  h2 {
    font-size: 1.5rem;
    margin: 1.5rem 0 0.5rem;
  }
  small {
    font-size: 0.9rem;
    font-weight: normal;
    opacity: 0.8;
  }
  .text {
    white-space: pre-wrap;
    font: inherit;
    font-size: 1.25rem;
    line-height: 1.5;
  }
  .line {
    display: flex;
    flex-wrap: wrap;
    font-size: 1.25rem;
    line-height: 1.3;
    min-height: 2.6em;
  }
  .seg {
    display: inline-flex;
    flex-direction: column;
    white-space: pre-wrap;
  }
  .chord {
    font-weight: bold;
    min-height: 1.3em;
    padding-right: 0.25em;
  }
  .error {
    color: #b00020;
    font-weight: bold;
  }
  @media (prefers-color-scheme: dark) {
    .error {
      color: #ff8a80;
    }
  }
</style>
