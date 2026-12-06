<script lang="ts">
  import { parseSong, type SongMeta } from "@songbook/format";
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { openLibrary, type Setlist } from "../../../lib/db";
  import { formatClock, summarizeSetlist } from "../../../lib/setlist";
  import { cacheVersion } from "../../../lib/syncState";

  const id = $derived(page.params.id ?? "");
  let setlist = $state<Setlist | null | undefined>(undefined);
  let metas = $state<Map<string, SongMeta>>(new Map());

  onMount(() =>
    cacheVersion.subscribe(async () => {
      const db = await openLibrary();
      try {
        setlist = (await db.get("setlists", id)) ?? null;
        const next = new Map<string, SongMeta>();
        for (const e of setlist?.entries ?? []) {
          const rec = await db.get("songs", e.songId);
          const parsed = rec ? parseSong(rec.source) : null;
          if (parsed?.ok) next.set(e.songId, parsed.song.meta);
        }
        metas = next;
      } finally {
        db.close();
      }
    }),
  );

  // Entries whose song is not in the cache are shown but excluded from the summary.
  const known = $derived(
    (setlist?.entries ?? []).flatMap((e) => {
      const song = metas.get(e.songId);
      return song ? [{ song, note: e.note }] : [];
    }),
  );
  const summary = $derived(summarizeSetlist(known));
  const rows = $derived.by(() => {
    let k = -1;
    return (setlist?.entries ?? []).map((e) => {
      const song = metas.get(e.songId);
      if (song) k++;
      return { ...e, song, change: song !== undefined && summary.tuningChanges.includes(k) };
    });
  });

  // Local play timer and wall clock; not persisted.
  let elapsed = $state(0);
  let running = $state(false);
  let now = $state(new Date());
  onMount(() => {
    const t = setInterval(() => {
      now = new Date();
      if (running) elapsed += 1;
    }, 1000);
    return () => clearInterval(t);
  });
</script>

<main>
  {#if setlist === undefined}
    <p>Loading…</p>
  {:else if setlist === null}
    <p>Set list not found. It may not have synced yet.</p>
    <a href="/setlists">Back to set lists</a>
  {:else}
    <h1>{setlist.name}</h1>
    {#if setlist.date || setlist.venue}<p>{[setlist.date, setlist.venue].filter(Boolean).join(" · ")}</p>{/if}
    <p>
      Total {formatClock(summary.totalSeconds)}{summary.incomplete ? " (incomplete: some songs have no duration)" : ""}
    </p>
    <p>
      <span aria-label="Play timer">{formatClock(elapsed)}</span>
      <button type="button" onclick={() => (running = !running)}>{running ? "Pause" : "Start"}</button>
      <button type="button" onclick={() => { running = false; elapsed = 0; }}>Reset</button>
      · <span aria-label="Clock">{now.toLocaleTimeString()}</span>
    </p>
    <ol>
      {#each rows as e, i (i)}
        {@const m = e.song}
        {#if e.change}<li role="note" class="change">Tuning change: {m?.tuning.name}</li>{/if}
        <li>
          {#if m}<a href={`/songs/${e.songId}`}>{m.title}</a>{#if m.duration !== undefined} ({formatClock(m.duration)}){/if}{:else}<span>(song not synced)</span>{/if}
          {#if e.note}<div class="note">{e.note}</div>{/if}
        </li>
      {:else}
        <li>Empty set list.</li>
      {/each}
    </ol>
  {/if}
</main>

<style>
  .change {
    list-style: none;
    font-weight: bold;
  }
  .note {
    font-style: italic;
  }
</style>
