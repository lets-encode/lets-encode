<!--
  The measure correction's task tools in the side panel: the layout steps
  of an OMR-prepared piece with their counts, or the measure and section
  counts (the measures only in a campaign divided by segment). While the
  pages of a layout task carry no boxes only the first step can be opened.
  While the instruments step is open to an editor, its two parts, the first
  system and the other systems, follow it as substeps.
-->
<script lang="ts">
  import StepGlyph from "$lib/components/StepGlyph.svelte";
  import type { ZonePages } from "$lib/zones/zone-pages.svelte.ts";
  import { UNBOXED, type LayoutStep } from "$lib/zones/layout-steps.svelte.ts";

  let {
    model,
    omr,
    naming,
    layoutStep,
    instrumentCount,
    onstep,
    systems = null,
    sections = true,
    unboxed = false,
  }: {
    model: ZonePages;
    /** The task corrects an OMR layout, in steps. */
    omr: boolean;
    /** The layout task also names the instruments, in a fourth step. */
    naming: boolean;
    layoutStep: LayoutStep;
    /** How many instruments some staff box shows. */
    instrumentCount: number;
    onstep: (step: LayoutStep) => void;
    /** The instruments step's parts, for an editor: whether the other systems are open, why they cannot be opened yet (null when they can), and the switch between them. */
    systems?: {
      fixed: boolean;
      block: string | null;
      onfix: (fixed: boolean) => void;
    } | null;
    /** The measure correction sets movement starts. */
    sections?: boolean;
    /** The pages of the layout task carry no boxes yet. */
    unboxed?: boolean;
  } = $props();

  const subs = $derived(naming && layoutStep === 4 ? systems : null);

  const staffCount = $derived(model.staffCount);
  const grandstaffCount = $derived(model.grandstaffCount);
  const measureCount = $derived(model.measureCount);
  const movementCount = $derived(model.movementCount);
  // "· 3 sections" after the measures; '' without sections.
  const sectionCount = $derived(
    sections
      ? ` · ${movementCount} section${movementCount === 1 ? "" : "s"}`
      : "",
  );
</script>

<div class="wtools">
  {#if omr}
    <div
      class="steps"
      role="group"
      aria-label="Steps"
      title={`The ${naming ? "four" : "three"} steps of the measure correction. Each step shows only its own boxes.`}
    >
      {#each [{ step: 1, glyph: "staff", tone: "var(--ink-staff)", long: "Staff boxes", short: "Staves", count: `${staffCount}`, n: staffCount }, { step: 2, glyph: "grand", tone: "var(--ink-grand)", long: "Grand staves", short: "Grand", count: `${grandstaffCount}`, n: grandstaffCount }, { step: 3, glyph: "measure", tone: "var(--ink-measure)", long: "Measures", short: "Measures", count: `${measureCount}${sectionCount}`, n: measureCount }, ...(naming ? [{ step: 4, glyph: "names", tone: "var(--ink)", long: "Instruments", short: "Instr.", count: `${instrumentCount}`, n: instrumentCount }] : [])] as s (s.step)}
        {@const closed = unboxed && s.step > 1}
        <button
          type="button"
          class="step"
          class:on={layoutStep === s.step}
          class:parent={s.step === 4 && subs}
          aria-pressed={layoutStep === s.step}
          aria-disabled={closed}
          title={closed ? UNBOXED : undefined}
          onclick={() => !closed && onstep(s.step as LayoutStep)}
          aria-label={`${s.step} · ${s.long}, ${s.count}`}
          ><span class="stepno">{s.step}</span><StepGlyph
            kind={s.glyph as "staff" | "grand" | "measure" | "names"}
            tone={s.tone}
          /><span class="steplong">{s.long}</span><span class="stepshort"
            >{s.short}</span
          ><span class="stepn">{s.n}</span><span class="stepcount"
            >{s.count}</span
          ></button
        >
      {/each}
    </div>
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
  {:else}
    <span class="abcount"
      >{measureCount} measure{measureCount === 1 ? "" : "s"}{sectionCount}</span
    >
  {/if}
</div>

<style>
  /* The task tools, in the side panel's tools section (SidePanel.svelte). */
  .wtools {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .step[aria-disabled="true"] {
    opacity: 0.5;
    cursor: default;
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
