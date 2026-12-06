<script lang="ts">
  import { setViewAs, viewAs } from "../viewAs";

  let { roles, mine }: { roles: string[]; mine: string[] } = $props();

  const same = (a: string[], b: string[]) => a.length === b.length && a.every((r) => b.includes(r));
  const value = $derived(
    $viewAs === "all"
      ? "all"
      : mine.length > 0 && same($viewAs, mine)
        ? "mine"
        : $viewAs.length === 1
          ? `role:${$viewAs[0]}`
          : "custom",
  );

  function change(e: Event): void {
    const v = (e.currentTarget as HTMLSelectElement).value;
    if (v === "all") setViewAs("all");
    else if (v === "mine") setViewAs([...mine]);
    else if (v.startsWith("role:")) setViewAs([v.slice(5)]);
  }
</script>

<label>
  View as
  <select {value} onchange={change}>
    {#if mine.length > 0}<option value="mine">My roles ({mine.join(", ")})</option>{/if}
    {#each roles as role (role)}<option value="role:{role}">{role}</option>{/each}
    <option value="all">Show all</option>
    {#if value === "custom"}<option value="custom" disabled>Custom</option>{/if}
  </select>
</label>

<style>
  label {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  select {
    font: inherit;
    min-height: 44px;
  }
</style>
