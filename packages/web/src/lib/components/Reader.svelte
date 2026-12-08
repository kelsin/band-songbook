<script lang="ts">
  import { buildReaderModel } from "../reader";
  import { viewAs } from "../viewAs";
  import ChordDiagrams from "./ChordDiagrams.svelte";
  import Section from "./Section.svelte";
  import ViewAs from "./ViewAs.svelte";
  import type { SongRecord } from "../db";

  let { record, roles, mine }: { record: SongRecord; roles: string[]; mine: string[] } = $props();

  const model = $derived(buildReaderModel(record, $viewAs));
</script>

{#if model.parseError !== undefined}
  <div role="alert" class="error">
    <p>This song could not be read:</p>
    <pre>{model.parseError}</pre>
  </div>
{:else}
  <article>
    <h1>{model.title}</h1>
    {#if model.artist}<p class="artist">{model.artist}</p>{/if}
    <p>Tuning: {model.tuning}</p>
    {#if model.tags.length}
      <ul class="tags">
        {#each model.tags as tag (tag)}<li>{tag}</li>{/each}
      </ul>
    {/if}
    {#if model.youtube.length}
      <ul class="youtube">
        {#each model.youtube as url (url)}
          <li><a href={url} target="_blank" rel="noopener noreferrer">{url}</a></li>
        {/each}
      </ul>
    {/if}
    <ViewAs {roles} {mine} />
    <ChordDiagrams chords={model.chords} svgs={model.chordSvgs} errors={model.chordErrors} />
    {#each model.sections as section, i (i)}
      <Section {section} />
    {/each}
  </article>
{/if}

<style>
  article {
    font-size: 1.125rem;
    line-height: 1.5;
    max-width: 48rem;
    margin: 0 auto;
    padding: 1rem;
  }
  h1 {
    font-size: 2rem;
    margin: 0;
  }
  .tags,
  .youtube {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
    list-style: none;
    padding: 0;
  }
  .youtube a {
    word-break: break-all;
  }
  .error {
    white-space: pre-wrap;
  }
</style>
