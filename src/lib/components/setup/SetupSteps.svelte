<!--
  The score setup's two steps: the staves with the key and time signature,
  then the groups, each with its count. A segment's score definition task
  with several definition starts lists them before the steps, which apply
  to a movement's definition and are left out while a change is selected.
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
  } = $props();
</script>

{#snippet twoSteps()}
  {#if showSteps && starts[selected]?.kind !== "change"}
    <div
      class="steps"
      role="group"
      aria-label="Steps"
      title="The two steps of the score definition."
    >
      {#each [{ step: 1, glyph: "staves", tone: "var(--ink-staff)", long: "Staves", count: `${staves}` }, { step: 2, glyph: "groups", tone: "var(--ink-grand)", long: "Groups", count: `${groups}` }] as st (st.step)}
        <button
          type="button"
          class="step"
          class:on={step === st.step}
          aria-pressed={step === st.step}
          onclick={() => ongo(st.step as 1 | 2)}
          aria-label={`${st.step} · ${st.long}, ${st.count}`}
          ><span class="stepno">{st.step}</span><StepGlyph
            kind={st.glyph as "staves" | "groups"}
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

<!-- Several starts: their list, then the steps, one below the other. -->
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
          aria-pressed={selected === i}
          onclick={() => onpick?.(i)}
          aria-label={`${i + 1} · ${start.name}`}
          ><span class="stepno">{i + 1}</span><StepGlyph
            kind={start.kind === "movement" ? "staves" : "measure"}
          /><span class="steplong">{start.name}</span><span class="stepshort"
            >{start.name}</span
          ></button
        >
      {/each}
    </div>
    {@render twoSteps()}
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
