<!--
  The measure correction's task tools in the side panel: the measure count; in
  the staff layout its two steps with their counts; in the staff naming, for an
  editor, its two parts, the first system and the other systems.
-->
<script lang="ts">
  import StepGlyph from "$lib/components/StepGlyph.svelte";
  import type { ZonePages } from "$lib/zones/zone-pages.svelte.ts";
  import type { LayoutStep } from "$lib/zones/layout-steps.svelte.ts";

  let {
    model,
    steps,
    layoutStep,
    onstep,
    systems = null,
  }: {
    model: ZonePages;
    /** The task's layout steps (LAYOUT_TASK_STEPS); empty for none. */
    steps: LayoutStep[];
    layoutStep: LayoutStep;
    onstep: (step: LayoutStep) => void;
    /** The instruments step's parts, for an editor: whether the other systems are open, why they cannot be opened yet (null when they can), and the switch between them. */
    systems?: {
      fixed: boolean;
      block: string | null;
      onfix: (fixed: boolean) => void;
    } | null;
  } = $props();

  const naming = $derived(steps.includes(4));
  const subs = $derived(naming && layoutStep === 4 ? systems : null);

  const staffSteps = $derived([
    {
      step: 1,
      glyph: "staff",
      tone: "var(--ink-staff)",
      long: "Staff boxes",
      short: "Staves",
      count: model.staffCount,
    },
    {
      step: 2,
      glyph: "grand",
      tone: "var(--ink-grand)",
      long: "Grand staves",
      short: "Grand",
      count: model.grandstaffCount,
    },
  ] as const);
  const measureCount = $derived(model.measureCount);
</script>

<div class="wtools">
  {#if steps.length > 1}
    <div
      class="steps"
      role="group"
      aria-label="Steps"
      title="The steps of this task. Each step edits only its own boxes."
    >
      {#each staffSteps as s (s.step)}
        <button
          type="button"
          class="step"
          class:on={layoutStep === s.step}
          aria-pressed={layoutStep === s.step}
          onclick={() => onstep(s.step)}
          aria-label={`${s.step} · ${s.long}, ${s.count}`}
          ><span class="stepno">{s.step}</span><StepGlyph
            kind={s.glyph}
            tone={s.tone}
          /><span class="steplong">{s.long}</span><span class="stepshort"
            >{s.short}</span
          ><span class="stepn">{s.count}</span><span class="stepcount"
            >{s.count}</span
          ></button
        >
      {/each}
    </div>
  {:else if !naming}
    <span class="abcount"
      >{measureCount} measure{measureCount === 1 ? "" : "s"}</span
    >
  {/if}
  {#if subs}
    <div class="substeps" role="group" aria-label="Systems">
      <button
        type="button"
        class="substep"
        class:on={!subs.fixed}
        aria-pressed={!subs.fixed}
        title="Name the instruments of the first system, their parts and the groups. The other systems keep their choices."
        onclick={() => subs.fixed && subs.onfix(false)}
        ><span class="subdot"></span>First system</button
      >
      <button
        type="button"
        class="substep"
        class:on={subs.fixed}
        aria-pressed={subs.fixed}
        aria-disabled={!subs.fixed && subs.block !== null}
        title={!subs.fixed && subs.block
          ? subs.block
          : "Choose for every staff of the other systems an instrument of the first system and its parts."}
        onclick={() => !subs.fixed && subs.block === null && subs.onfix(true)}
        ><span class="subdot"></span>Other systems</button
      >
    </div>
  {/if}
</div>

<style>
  /* The task tools, in the side panel's tools section (SidePanel.svelte). */
  .wtools {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .abcount {
    font-size: 12.5px;
    color: var(--ink-soft);
    font-variant-numeric: tabular-nums;
  }
  @media (orientation: portrait) and (max-width: 1100px) {
    /* The steps fill one row. */
    .wtools {
      flex-direction: row;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .steps {
      flex: 1 1 200px;
    }
  }
</style>
