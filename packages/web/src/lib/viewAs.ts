import { writable } from "svelte/store";
import type { Me } from "./db";

export type ViewAs = string[] | "all";
const KEY = "songbook.viewAs";

function stored(): ViewAs | undefined {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return undefined;
    const v: unknown = JSON.parse(raw);
    if (v === "all") return "all";
    if (Array.isArray(v) && v.every((r) => typeof r === "string")) return v as string[];
  } catch {
    // unavailable or corrupt storage: fall back to the default
  }
  return undefined;
}

export const viewAs = writable<ViewAs>("all");

/** Set the store from the saved choice, else the user's own roles ("all" if none). */
export function initViewAs(me: Pick<Me, "roles"> | undefined): void {
  viewAs.set(stored() ?? (me?.roles.length ? [...me.roles] : "all"));
}

/** Set the store and persist the choice. */
export function setViewAs(value: ViewAs): void {
  viewAs.set(value);
  try {
    localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    // storage unavailable: the choice just won't persist
  }
}
