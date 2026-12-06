<script lang="ts">
  import { sanitizeSvg } from "../svg";
  import "./svg.css";

  let { instrument, staff, tab }: { instrument: string; staff: string; tab?: string } = $props();

  let mode = $state<"staff" | "tab">("staff");
  // Only guitar and bass have tablature; a missing tab leaves nothing to toggle.
  const toggleable = $derived((instrument === "guitar" || instrument === "bass") && !!tab);
  const shown = $derived(toggleable && mode === "tab" ? tab! : staff);
</script>

{#if toggleable}
  <div class="toggle" role="group" aria-label="Notation">
    <button type="button" aria-pressed={mode === "staff"} onclick={() => (mode = "staff")}>Staff</button>
    <button type="button" aria-pressed={mode === "tab"} onclick={() => (mode = "tab")}>Tab</button>
  </div>
{/if}
<div class="svg">{@html sanitizeSvg(shown)}</div>

<style>
  .toggle {
    display: flex;
    gap: 0.5rem;
    margin-bottom: 0.5rem;
  }
  button {
    font: inherit;
    padding: 0.5rem 1rem;
    min-height: 44px;
  }
  button[aria-pressed="true"] {
    font-weight: bold;
    outline: 2px solid currentColor;
  }
</style>
