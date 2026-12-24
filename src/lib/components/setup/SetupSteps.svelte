<!--
  The parts of the score definition, each with its count: the staves with the
  key and time signature, the groups, and the changes of key and time signature.
  Below a segment's step (`nested`) they are its substeps; without segments the
  steps of the task. One that was shown is marked, one with an error too.
-->
<script module lang="ts">
  export type SetupPart = "staves" | "groups" | "changes";
  export interface SetupPartState {
    part: SetupPart;
    count: number;
    /** It was shown, with all its pages. */
    shown: boolean;
    /** The submission is refused for something in it. */
    wrong: boolean;
  }
</script>

<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import StepGlyph from "$lib/components/StepGlyph.svelte";

  let {
    parts,
    part,
    onpick,
    nested = false,
  }: {
    parts: SetupPartState[];
    /** The open part. */
    part: SetupPart;
    onpick: (part: SetupPart) => void;
    /** The list stands below its segment's step. */
    nested?: boolean;
  } = $props();

  const LOOK = {
    staves: {
      name: "Staves",
      short: "Staves",
      glyph: "staves",
      tone: "var(--ink-staff)",
    },
    groups: {
      name: "Groups",
      short: "Groups",
      glyph: "groups",
      tone: "var(--ink-grand)",
    },
    changes: {
      name: "Key and time changes",
      short: "Changes",
      glyph: "measure",
      tone: "var(--ink-movement)",
    },
  } as const;
  const labelOf = ({ part: p, count, shown, wrong }: SetupPartState) =>
    [
      `${LOOK[p].name}, ${count}`,
      wrong ? "to correct" : shown ? "" : "not seen yet",
    ]
      .filter(Boolean)
      .join(", ");
</script>

{#if nested}
  <div class="substeps parts" role="group" aria-label="Parts of the segment">
    {#each parts as p (p.part)}
      <button
        type="button"
        class="substep"
        class:on={part === p.part}
        class:shown={p.shown}
        class:wrong={p.wrong}
        aria-pressed={part === p.part}
        aria-label={labelOf(p)}
        onclick={() => onpick(p.part)}
        ><span class="subdot"></span><span
          ><span class="long">{LOOK[p.part].name}</span><span class="short"
            >{LOOK[p.part].short}</span
          >
          {p.count}</span
        ></button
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
      {@const { name, short, glyph, tone } = LOOK[p.part]}
      {@const done = p.shown && p.part === "changes" && part !== p.part}
      <button
        type="button"
        class="step"
        class:on={part === p.part}
        aria-pressed={part === p.part}
        onclick={() => onpick(p.part)}
        aria-label={`${i + 1} · ${labelOf(p)}`}
        ><span
          class="stepno"
          class:opened={p.shown && part !== p.part}
          class:done={done && !p.wrong}
          class:wrong={p.wrong && part !== p.part}
          >{#if p.wrong && part !== p.part}<Icon
              name="warning"
            />{:else if done}<Icon name="check" />{:else}{i + 1}{/if}</span
        ><StepGlyph kind={glyph} {tone} /><span class="steplong">{name}</span
        ><span class="stepshort">{short}</span><span class="stepn"
          >{p.count}</span
        ><span class="stepcount">{p.count}</span></button
      >
    {/each}
  </div>
{/if}

<style>
  /* The sheet's track has equal cells with short names. */
  .short {
    display: none;
  }
  @media (orientation: portrait) and (max-width: 1100px) {
    .long {
      display: none;
    }
    .short {
      display: inline;
    }
  }
  /* Shown, but not open. */
  .substep.shown:not(.on) .subdot {
    background: var(--line-strong);
  }
  .stepno.opened:not(.done, .wrong) {
    background: var(--bg-tint);
  }
  .substep.wrong {
    color: var(--danger);
  }
  .substep.wrong .subdot {
    background: var(--danger);
    border-color: var(--danger);
  }
  .stepno.wrong {
    color: var(--danger);
    background: var(--danger-wash);
    border-color: var(--danger);
  }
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
