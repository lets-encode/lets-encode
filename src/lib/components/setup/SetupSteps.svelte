<!--
  The score definition editor's two steps: the staves with the key and time
  signature, then the groups, each with its count. Where several score
  definitions start they are listed, and while the movement's definition is
  selected its two steps follow it as substeps (below the list when docked);
  while a change is selected they are left out. As the parts of a segment's step
  (`nested`) the two steps and the changes are one list of substeps.
-->
<script lang="ts">
  import StepGlyph from "$lib/components/StepGlyph.svelte";

  let {
    step,
    staves,
    groups,
    ongo,
    starts = [],
    selected = 0,
    onpick,
    showSteps = true,
    docked = false,
    nested = false,
  }: {
    step: 1 | 2;
    /** The number of staves. */
    staves: number;
    /** The number of groups. */
    groups: number;
    ongo: (step: 1 | 2) => void;
    /** The definition starts' names and kinds, in score order; listed
        when there are several. `short` names one in the docked list of a
        segment's parts. */
    starts?: { name: string; short: string; kind: "movement" | "change" }[];
    /** The selected start. */
    selected?: number;
    onpick?: (i: number) => void;
    /** Whether the two steps are shown (to the volunteer editing a
        movement's definition). */
    showSteps?: boolean;
    /** Whether the panel is docked below the score as a sheet. */
    docked?: boolean;
    /** The list stands below its segment's step. */
    nested?: boolean;
  } = $props();

  const entries = $derived([
    {
      step: 1 as const,
      glyph: "staves" as const,
      tone: "var(--ink-staff)",
      long: "Staves",
      count: `${staves}`,
    },
    {
      step: 2 as const,
      glyph: "groups" as const,
      tone: "var(--ink-grand)",
      long: "Groups",
      count: `${groups}`,
    },
  ]);
  // The two steps are shown: to the volunteer editing a movement's
  // definition.
  const stepsShown = $derived(showSteps && starts[selected]?.kind !== "change");
</script>

{#snippet twoSteps()}
  {#if stepsShown}
    <div
      class="steps"
      role="group"
      aria-label="Steps"
      title="The two steps of the score definition."
    >
      {#each entries as st (st.step)}
        <button
          type="button"
          class="step"
          class:on={step === st.step}
          aria-pressed={step === st.step}
          onclick={() => ongo(st.step)}
          aria-label={`${st.step} · ${st.long}, ${st.count}`}
          ><span class="stepno">{st.step}</span><StepGlyph
            kind={st.glyph}
            tone={st.tone}
          /><span class="steplong">{st.long}</span><span class="stepshort"
            >{st.long}</span
          ><span class="stepn">{st.count}</span><span class="stepcount"
            >{st.count}</span
          ></button
        >
      {/each}
    </div>
  {/if}
{/snippet}

<!-- The two steps as substeps of the movement's definition. -->
{#snippet subSteps()}
  <div
    class="substeps"
    role="group"
    aria-label="Steps"
    title="The two steps of the movement's score definition."
  >
    {#each entries as st (st.step)}
      <button
        type="button"
        class="substep"
        class:on={step === st.step}
        aria-pressed={step === st.step}
        onclick={() => ongo(st.step)}
        aria-label={`${st.long}, ${st.count}`}
        ><span class="subdot"></span>{st.long}</button
      >
    {/each}
  </div>
{/snippet}

<!-- The parts of a segment's step: the steps of a movement's definition, or
     without them the definition, then the changes. -->
{#snippet part(
  label: string,
  on: boolean,
  onclick: () => void,
  short: string = label,
)}
  <button
    type="button"
    class="substep"
    class:on
    aria-pressed={on}
    aria-label={label}
    {onclick}><span class="subdot"></span>{docked ? short : label}</button
  >
{/snippet}

{#if nested}
  {#if starts.length > 1 || (showSteps && starts[0]?.kind === "movement")}
    <div class="substeps parts" role="group" aria-label="Parts of the segment">
      {#each starts as start, i (i)}
        {#if start.kind === "movement" && showSteps}
          {#each entries as st (st.step)}
            {@render part(
              `${st.long} ${st.count}`,
              selected === i && step === st.step,
              () => {
                if (selected !== i) onpick?.(i);
                ongo(st.step);
              },
            )}
          {/each}
        {:else}
          {@render part(
            start.name,
            selected === i,
            () => onpick?.(i),
            start.short,
          )}
        {/if}
      {/each}
    </div>
  {/if}
{:else if starts.length > 1}
  <div class="startsets">
    <div
      class="steps"
      role="group"
      aria-label="Score definitions"
      title="The score definitions that start in this segment, in score order."
    >
      {#each starts as start, i (i)}
        <button
          type="button"
          class="step"
          class:on={selected === i}
          class:parent={selected === i && stepsShown}
          aria-pressed={selected === i}
          onclick={() => onpick?.(i)}
          aria-label={`${i + 1} · ${start.name}`}
          ><span class="stepno">{i + 1}</span><StepGlyph
            kind={start.kind === "movement" ? "staves" : "measure"}
          /><span class="steplong">{start.name}</span><span class="stepshort"
            >{start.name}</span
          ></button
        >
        {#if !docked && selected === i && stepsShown}{@render subSteps()}{/if}
      {/each}
    </div>
    {#if docked && stepsShown}{@render subSteps()}{/if}
  </div>
{:else}
  {@render twoSteps()}
{/if}

<style>
  /* Below a segment's step the parts are a plain list: the line from the
     step's number would lead to the segment's name. */
  .parts {
    margin: 0;
    padding: 0;
  }
  @media not all and (orientation: portrait) and (max-width: 1100px) {
    .parts::before,
    .parts::after {
      display: none;
    }
    .parts .substep {
      gap: 9px;
      margin-left: -11px;
    }
  }
  .startsets {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
</style>
