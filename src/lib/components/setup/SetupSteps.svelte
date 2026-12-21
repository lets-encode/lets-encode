<!--
  The score setup's two steps: the staves with the key and time signature,
  then the groups, each with its count. A segment's score definition task
  with several definition starts lists them, and while the movement's
  definition is selected its two steps follow it as substeps (below the
  list when docked); while a change is selected they are left out.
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
  }: {
    step: 1 | 2;
    /** The number of staves. */
    staves: number;
    /** The number of groups. */
    groups: number;
    ongo: (step: 1 | 2) => void;
    /** The definition starts' names and kinds, in score order; listed
        when there are several. */
    starts?: { name: string; kind: "movement" | "change" }[];
    /** The selected start. */
    selected?: number;
    onpick?: (i: number) => void;
    /** Whether the two steps are shown (to the volunteer editing a
        movement's definition). */
    showSteps?: boolean;
    /** Whether the panel is docked below the score as a sheet. */
    docked?: boolean;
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

<!-- Several starts: their list, the steps as substeps of the selected
     movement's definition. -->
{#if starts.length > 1}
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
  .startsets {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
</style>
