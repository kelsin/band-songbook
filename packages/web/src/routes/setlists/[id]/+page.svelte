<script lang="ts">
  import { parseSong, type SongMeta } from "@songbook/format";
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { openLibrary, type Setlist } from "../../../lib/db";
  import { elapsedMs, formatClock, newTimer, pauseTimer, startTimer, summarizeSetlist } from "../../../lib/setlist";
  import { cacheVersion } from "../../../lib/syncState";

  const id = $derived(page.params.id ?? "");
  let setlist = $state<Setlist | null | undefined>(undefined);
  let metas = $state<Map<string, SongMeta>>(new Map());

  $effect(() => {
    const current = id;
    return cacheVersion.subscribe(async () => {
      const db = await openLibrary();
      try {
        const sl = (await db.get("setlists", current)) ?? null;
        const next = new Map<string, SongMeta>();
        for (const e of sl?.entries ?? []) {
          const rec = await db.get("songs", e.songId);
          const parsed = rec ? parseSong(rec.source) : null;
          if (parsed?.ok) next.set(e.songId, parsed.song.meta);
        }
        if (current !== id) return;
        setlist = sl;
        metas = next;
      } finally {
        db.close();
      }
    });
  });

  const entries = $derived((setlist?.entries ?? []).map((e) => ({ song: metas.get(e.songId), note: e.note })));
  const summary = $derived(summarizeSetlist(entries));

  // Local play timer (timestamp-based) and wall clock; not persisted.
  let timer = $state(newTimer());
  let now = $state(Date.now());
  onMount(() => {
    const t = setInterval(() => (now = Date.now()), 1000);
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
      Total {formatClock(summary.totalSeconds)}{summary.incomplete
        ? summary.missing > 0
          ? ` (incomplete: ${summary.missing} song${summary.missing === 1 ? "" : "s"} not synced, others may lack a duration)`
          : " (incomplete: some songs have no duration)"
        : ""}
    </p>
    <p>
      <span aria-label="Play timer">{formatClock(elapsedMs(timer, now) / 1000)}</span>
      <button type="button" onclick={() => (timer = timer.startedAt === null ? startTimer(timer, Date.now()) : pauseTimer(timer, Date.now()))}>{timer.startedAt !== null ? "Pause" : "Start"}</button>
      <button type="button" onclick={() => { timer = newTimer(); }}>Reset</button>
      · <span aria-label="Clock">{new Date(now).toLocaleTimeString()}</span>
    </p>
    <ol>
      {#each setlist.entries as e, i (i)}
        {@const m = entries[i]!.song}
        {#if summary.tuningChanges.includes(i)}<li role="note" class="change">Tuning change: {m?.tuning.name}</li>{/if}
        <li>
          {#if m}<a href={`/songs/${e.songId}`}>{m.title}</a>{#if m.duration !== undefined} ({formatClock(m.duration)}){/if}{:else}<span>(song not synced; tuning unknown)</span>{/if}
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
