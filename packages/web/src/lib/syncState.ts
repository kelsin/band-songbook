import { writable } from "svelte/store";
import { type LibraryStatus, openLibrary, readStatus } from "./db";
import { type SyncResult, syncIfStale, syncNow } from "./sync";
import type { ApiResult } from "./api";

export const status = writable<LibraryStatus | null>(null);
export const lastResult = writable<SyncResult | null>(null);
export const syncing = writable(false);
/** Bumped whenever the IndexedDB cache may have changed; pages reload on it. */
export const cacheVersion = writable(0);

export async function refreshStatus(): Promise<void> {
  const db = await openLibrary();
  try {
    status.set(await readStatus(db));
  } finally {
    db.close();
  }
}

export async function runSync(mode: "now" | "ifStale" = "now"): Promise<SyncResult> {
  syncing.set(true);
  try {
    const r = await (mode === "now" ? syncNow() : syncIfStale());
    lastResult.set(r);
    await refreshStatus();
    cacheVersion.update((n) => n + 1);
    return r;
  } finally {
    syncing.set(false);
  }
}

export const staleText = "Saved on the server, but couldn't refresh this device — tap Sync now.";

/** After a successful server mutation, pull the change into the local cache. */
export async function afterMutation<T>(
  result: ApiResult<T>,
  sync: () => Promise<SyncResult> = () => runSync("now"),
): Promise<{ result: ApiResult<T>; synced: boolean }> {
  if (!result.ok) return { result, synced: false };
  return { result, synced: (await sync()).ok };
}

/** Message to show for a finished mutation, or "" when all is well. */
export function mutationNotice(r: { result: ApiResult<unknown>; synced: boolean }): string {
  if (!r.result.ok) return failureText[r.result.reason];
  return r.synced ? "" : staleText;
}

export const failureText = {
  offline: "Needs a connection",
  unauthorized: "Your session has expired.",
  conflict: "That changed on the server; sync and try again.",
  forbidden: "Not allowed.",
  error: "Something went wrong.",
} as const;

export const PENDING_POLL_MS = 5000;
/** At most this many syncs per poller: a render that never arrives stops costing requests. */
export const PENDING_POLL_MAX = 60;

/**
 * Every `ms`, if `pending()` (e.g. the open song still awaits its renders), run
 * `sync`, at most `max` times. Failures are ignored. Returns a stop function.
 */
export function pollWhilePending(
  pending: () => Promise<boolean>,
  sync: () => Promise<unknown>,
  { ms = PENDING_POLL_MS, max = PENDING_POLL_MAX } = {},
): () => void {
  let stopped = false;
  let syncs = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = async () => {
    if (stopped) return;
    if (await pending().catch(() => false)) {
      syncs++;
      await sync().catch(() => {});
    }
    if (!stopped && syncs < max) timer = setTimeout(() => void tick(), ms);
  };
  timer = setTimeout(() => void tick(), ms);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
