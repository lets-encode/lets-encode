<!--
  The clefs of a staff to choose from, the most used ones first, and for a
  staff without pitches the number of its lines.
-->
<script module lang="ts">
  // Whether every clef is shown; held for the next staff.
  let all = $state(false);
</script>

<script lang="ts">
  import type { StaffModel } from "$lib/mei-facsimile.ts";
  import {
    CLEF_OPTIONS,
    COMMON_CLEFS,
    clefOption,
    linesChoices,
    unpitched,
  } from "$lib/staff-edit.ts";
  import ClefPicture from "./ClefPicture.svelte";

  let {
    staff,
    onclef,
    onlines,
  }: {
    staff: StaffModel;
    onclef: (value: string) => void;
    onlines: (lines: number) => void;
  } = $props();

  const FIRST = [...COMMON_CLEFS, "perc"];
  const chosen = $derived(clefOption(staff)?.value);
  const more = $derived(all || (!!chosen && !FIRST.includes(chosen)));
  const first = FIRST.map((v) => CLEF_OPTIONS.find((o) => o.value === v)!);
  const others = CLEF_OPTIONS.filter((o) => !FIRST.includes(o.value));
</script>

{#snippet tile(option: (typeof CLEF_OPTIONS)[number])}
  <button
    type="button"
    class="tile"
    class:on={chosen === option.value}
    aria-pressed={chosen === option.value}
    onclick={() => onclef(option.value)}
  >
    <ClefPicture
      glyph={"glyph" in option ? option.glyph : undefined}
      line={option.clefLine}
    /><small>{option.label}</small></button
  >
{/snippet}

<div class="tiles four">
  {#each first as o (o.value)}{@render tile(o)}{/each}
</div>
{#if more}
  <div class="tiles four">
    {#each others as o (o.value)}{@render tile(o)}{/each}
  </div>
{/if}
{#if !more || unpitched(staff)}
  <div class="line">
    {#if !more}
      <button type="button" class="btn btn-small" onclick={() => (all = true)}
        >Other clefs</button
      >
    {/if}
    {#if unpitched(staff) && staff.notationType !== "tab.lute.german"}
      <div
        class="seg"
        role="group"
        aria-label="Staff lines"
        title="How many lines the staff has: one per string for a tablature, up to five for percussion."
      >
        {#each linesChoices(staff) as n (n)}
          <button
            type="button"
            class:on={staff.lines === n}
            aria-pressed={staff.lines === n}
            onclick={() => onlines(n)}
            >{n}{#if n === staff.lines}
              {n === 1 ? "line" : "lines"}{/if}</button
          >
        {/each}
      </div>
    {/if}
  </div>
{/if}
