<!-- The staves being joined, by their first and last, and the symbol. -->
<script lang="ts">
  import type { StaffModel } from "$lib/mei-facsimile.ts";
  import SymbolChoices from "./SymbolChoices.svelte";

  let {
    staves,
    from,
    to,
    problem,
    onrange,
    onchoose,
  }: {
    staves: StaffModel[];
    /** 0-based. */
    from: number;
    to: number;
    problem: string | null;
    onrange: (from: number, to: number) => void;
    onchoose: (symbol: "brace" | "bracket") => void;
  } = $props();
</script>

{#snippet pick(label: string, value: number, set: (i: number) => void)}
  <label class="mfield">
    <span>{label}</span>
    <select
      class="ctl"
      {value}
      onchange={(e) => set(e.currentTarget.selectedIndex)}
    >
      {#each staves as staff, i (i)}
        <option value={i}
          >{i + 1}{staff.label ? ` · ${staff.label}` : ""}</option
        >
      {/each}
    </select>
  </label>
{/snippet}

<div class="range">
  {@render pick("First staff", from, (i) => onrange(i, to))}
  {@render pick("Last staff", to, (i) => onrange(from, i))}
</div>
<SymbolChoices {problem} {onchoose} />

<style>
  .range {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    margin-bottom: 10px;
  }
  .range .ctl {
    width: 100%;
    min-width: 0;
  }
</style>
