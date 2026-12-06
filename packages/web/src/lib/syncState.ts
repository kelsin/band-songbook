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

/** After a successful server mutation, pull the change into the local cache. */
export async function afterMutation<T>(result: ApiResult<T>): Promise<ApiResult<T>> {
  if (result.ok) await runSync("now");
  return result;
}

export const failureText = {
  offline: "Needs a connection",
  unauthorized: "Your session has expired.",
  conflict: "That changed on the server; sync and try again.",
  forbidden: "Not allowed.",
  error: "Something went wrong.",
} as const;
