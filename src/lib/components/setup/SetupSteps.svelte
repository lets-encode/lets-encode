<!--
  The parts of the score definition, each with its count: the staves with the
  key and time signature, the groups, and the changes of key and time signature.
  Below a segment's step (`nested`) they are its substeps; without segments the
  steps of the task.
-->
<script module lang="ts">
  export type SetupPart = "staves" | "groups" | "changes";
</script>

<script lang="ts">
  import StepGlyph from "$lib/components/StepGlyph.svelte";

  let {
    parts,
    part,
    onpick,
    nested = false,
  }: {
    parts: { part: SetupPart; count: number }[];
    /** The open part. */
    part: SetupPart;
    onpick: (part: SetupPart) => void;
    /** The list stands below its segment's step. */
    nested?: boolean;
  } = $props();

  const LOOK = {
    staves: { name: "Staves", glyph: "staves", tone: "var(--ink-staff)" },
    groups: { name: "Groups", glyph: "groups", tone: "var(--ink-grand)" },
    changes: { name: "Changes", glyph: "measure", tone: "var(--ink-movement)" },
  } as const;
</script>

{#if nested}
  <div class="substeps parts" role="group" aria-label="Parts of the segment">
    {#each parts as p (p.part)}
      <button
        type="button"
        class="substep"
        class:on={part === p.part}
        aria-pressed={part === p.part}
        onclick={() => onpick(p.part)}
        ><span class="subdot"></span>{LOOK[p.part].name} {p.count}</button
      >
    {/each}
  </div>
{:else}
  <div
    class="steps"
    role="group"
    aria-label="Steps"
    title="The steps of the score definition."
  >
    {#each parts as p, i (p.part)}
      {@const { name, glyph, tone } = LOOK[p.part]}
      <button
        type="button"
        class="step"
        class:on={part === p.part}
        aria-pressed={part === p.part}
        onclick={() => onpick(p.part)}
        aria-label={`${i + 1} · ${name}, ${p.count}`}
        ><span class="stepno">{i + 1}</span><StepGlyph
          kind={glyph}
          {tone}
        /><span class="steplong">{name}</span><span class="stepshort"
          >{name}</span
        ><span class="stepn">{p.count}</span><span class="stepcount"
          >{p.count}</span
        ></button
      >
    {/each}
  </div>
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
</style>
