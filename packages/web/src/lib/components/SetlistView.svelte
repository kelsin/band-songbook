<script lang="ts">
  import { parseSong, type SongMeta } from "@songbook/format";
  import { onMount } from "svelte";
  import { api } from "../api";
  import { openLibrary, type Setlist } from "../db";
  import { listSongs, type SongSummary } from "../library";
  import {
    addEntry,
    elapsedMs,
    type Entry,
    formatClock,
    moveEntry,
    newTimer,
    pauseTimer,
    removeEntry,
    setlistBody,
    setNote,
    startTimer,
    summarizeSetlist,
  } from "../setlist";
  import { afterMutation, cacheVersion, mutationNotice } from "../syncState";

  let { id, ondeleted }: { id: string; ondeleted?: () => void } = $props();

  let setlist = $state<Setlist | null | undefined>(undefined);
  let metas = $state<Map<string, SongMeta>>(new Map());
  let songs = $state<SongSummary[]>([]);
  let message = $state("");
  let toAdd = $state("");

  $effect(() => {
    const current = id;
    return cacheVersion.subscribe(async () => {
      const db = await openLibrary();
      try {
        const sl = (await db.get("setlists", current)) ?? null;
        const records = await db.getAll("songs");
        const next = new Map<string, SongMeta>();
        for (const e of sl?.entries ?? []) {
          const rec = records.find((r) => r.id === e.songId);
          const parsed = rec ? parseSong(rec.source) : null;
          if (parsed?.ok) next.set(e.songId, parsed.song.meta);
        }
        if (current !== id) return;
        setlist = sl;
        metas = next;
        songs = listSongs(records);
      } finally {
        db.close();
      }
    });
  });

  const entries = $derived((setlist?.entries ?? []).map((e) => ({ song: metas.get(e.songId), note: e.note })));
  const summary = $derived(summarizeSetlist(entries));

  /** Saves the whole set list with new entries (last write wins). */
  async function save(next: Entry[]) {
    if (!setlist) return;
    message = "";
    message = mutationNotice(await afterMutation(await api.saveSetlist(setlist.id, setlistBody({ ...setlist, entries: next }))));
  }

  function editNote(i: number) {
    if (!setlist) return;
    const e = setlist.entries[i]!;
    const note = prompt(`Note for ${metas.get(e.songId)?.title ?? "this song"}`, e.note ?? "");
    if (note !== null) void save(setNote(setlist.entries, i, note));
  }

  async function remove() {
    if (!setlist || !confirm(`Delete set list "${setlist.name}" for everyone?`)) return;
    message = "";
    const r = await afterMutation(await api.deleteSetlist(setlist.id));
    message = mutationNotice(r);
    if (r.result.ok) ondeleted?.();
  }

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
    {#if message}<p role="alert">{message}</p>{/if}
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
          <button type="button" disabled={i === 0} onclick={() => save(moveEntry(setlist!.entries, i, -1))}>Up</button>
          <button type="button" disabled={i === setlist.entries.length - 1} onclick={() => save(moveEntry(setlist!.entries, i, 1))}>Down</button>
          <button type="button" onclick={() => editNote(i)}>Note</button>
          <button type="button" onclick={() => save(removeEntry(setlist!.entries, i))}>Remove</button>
          {#if e.note}<div class="note">{e.note}</div>{/if}
        </li>
      {:else}
        <li>Empty set list.</li>
      {/each}
    </ol>
    <select bind:value={toAdd} aria-label="Song to add">
      <option value="">Add a song…</option>
      {#each songs as s (s.id)}<option value={s.id}>{s.title}</option>{/each}
    </select>
    <button type="button" disabled={!toAdd} onclick={() => { const a = toAdd; toAdd = ""; void save(addEntry(setlist!.entries, a)); }}>Add</button>
    <p><button type="button" onclick={remove}>Delete set list</button></p>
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
