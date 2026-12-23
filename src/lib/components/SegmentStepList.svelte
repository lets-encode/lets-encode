<!--
  The steps of a setup task that covers a piece segment by segment
  (SegmentSteps), in the side panel's tools: the step list with each segment's
  content, the open one with its measures and its parts below it. Docked as a
  sheet it has one row with the open segment and its place, a bar with a part
  per segment and the parts; its name and Segments open the sheet with the
  list of the segments in their place, until one is chosen or the sheet is
  closed. With one segment only the parts are shown. A step that has parts to
  show is checked off once all were shown; one that only has to be opened is
  marked as opened, in a neutral tone. A step with an error (`wrong`) says so at
  once.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "$lib/components/Icon.svelte";
  import type { SegmentSteps } from "$lib/segment-steps.svelte.ts";

  let {
    steps,
    extent,
    content,
    noted,
    wrong = [],
    docked,
    summary,
    onopen,
    onlist,
    parts,
  }: {
    steps: SegmentSteps;
    /** A segment's measures and pages. */
    extent: (id: string) => string;
    /** What a segment holds, in a few words. */
    content: (id: string) => string;
    /** The segments with a note of a change request, by their ids. */
    noted: string[];
    /** The segments with an error that blocks the submission, by their ids. */
    wrong?: string[];
    /** The side panel is docked as a sheet. */
    docked: boolean;
    /** The sheet is closed. */
    summary: boolean;
    onopen: (i: number) => void;
    /** Opens the sheet with the list, or closes it again. */
    onlist: (open: boolean) => void;
    /** The open segment's own controls. */
    parts?: Snippet;
  } = $props();

  const many = $derived(steps.steps.length > 1);
  // The sheet lists the segments.
  let listing = $state(false);
  $effect(() => {
    if (summary) listing = false;
  });
  function list() {
    listing = true;
    onlist(true);
  }
  const stateOf = (i: number, id: string) =>
    wrong.includes(id)
      ? "wrong"
      : noted.includes(id)
        ? "note"
        : i === steps.open || !steps.done(i)
          ? ""
          : steps.steps[i].parts
            ? "done"
            : "opened";
  const textOf = (id: string) =>
    wrong.includes(id)
      ? "ending to correct"
      : noted.includes(id)
        ? "change request"
        : steps.opened(id)
          ? content(id)
          : "not opened";
</script>

{#snippet disc(i: number, id: string)}
  {@const state = stateOf(i, id)}
  <span
    class="stepno"
    class:on={i === steps.open}
    class:done={state === "done"}
    class:opened={state === "opened"}
    class:note={state === "note" && i !== steps.open}
    class:wrong={state === "wrong" && i !== steps.open}
    >{#if state === "done"}<Icon
        name="check"
      />{:else if state === "wrong" && i !== steps.open}<Icon
        name="warning"
      />{:else}{i + 1}{/if}</span
  >
{/snippet}

{#if many && docked && !listing && steps.current}
  <div class="segnow">
    <div class="segnowrow">
      <button
        type="button"
        class="segname press-docked"
        onclick={list}
        aria-label={`${steps.current.label}, segment ${steps.open + 1} of ${steps.steps.length}. Show all segments`}
      >
        {@render disc(steps.open, steps.current.id)}
        <span class="segtext"
          ><b>{steps.current.label}</b><small
            >{steps.open + 1} of {steps.steps.length} · {extent(
              steps.current.id,
            )}</small
          ></span
        >
      </button>
      <button type="button" class="btn btn-small press-docked" onclick={list}
        >Segments</button
      >
    </div>
    <div class="segbar" aria-hidden="true">
      {#each steps.steps as s, i (s.id)}
        <i class={stateOf(i, s.id)} class:on={i === steps.open}></i>
      {/each}
    </div>
    {@render parts?.()}
  </div>
{:else if many && docked}
  <div class="seghead">
    <b>Segments</b><span
      >{steps.count} of {steps.steps.length}
      {steps.steps.some((s) => s.parts) ? "looked through" : "opened"}</span
    >
  </div>
  <div class="segrows" role="group" aria-label="Segments">
    {#each steps.steps as s, i (s.id)}
      <button
        type="button"
        class="segrow"
        class:on={i === steps.open}
        aria-current={i === steps.open ? "step" : undefined}
        onclick={() => {
          onopen(i);
          listing = false;
          onlist(false);
        }}
      >
        {@render disc(i, s.id)}
        <span class="segtext"
          ><b>{s.label}</b><small>{extent(s.id)}</small></span
        >
        <span
          class="segcontent"
          class:note={noted.includes(s.id)}
          class:wrong={wrong.includes(s.id)}>{textOf(s.id)}</span
        >
      </button>
    {/each}
  </div>
{:else if many}
  <div
    class="steps segsteps"
    role="group"
    aria-label="Segments"
    title="The segments of the piece, in score order. Each is one step of this task."
  >
    {#each steps.steps as s, i (s.id)}
      <button
        type="button"
        class="step"
        class:on={i === steps.open}
        aria-current={i === steps.open ? "step" : undefined}
        onclick={() => onopen(i)}
      >
        {@render disc(i, s.id)}
        <span class="steplong">{s.label}</span>
        <span
          class="segcontent"
          class:note={noted.includes(s.id)}
          class:wrong={wrong.includes(s.id)}>{textOf(s.id)}</span
        >
      </button>
      {#if i === steps.open}
        <div class="segparts">
          <p class="segextent">{extent(s.id)}</p>
          {@render parts?.()}
        </div>
      {/if}
    {/each}
  </div>
{:else}
  {@render parts?.()}
{/if}

<style>
  .segcontent {
    flex: none;
    max-width: 48%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 400;
    font-size: 12px;
    color: var(--ink-soft);
    font-variant-numeric: tabular-nums;
  }
  .segcontent.note {
    font-weight: 600;
    color: var(--warn);
  }
  .segcontent.wrong {
    font-weight: 600;
    color: var(--danger);
  }
  .stepno.opened {
    background: var(--bg-tint);
  }
  .stepno.wrong {
    color: var(--danger);
    background: var(--danger-wash);
    border-color: var(--danger);
  }
  .stepno.note {
    color: var(--warn);
    background: var(--warn-wash);
    border-color: var(--warn);
  }
  /* The open segment's measures and parts, in the column of the names. */
  .segparts {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0 0 6px 38px;
  }
  .segextent {
    margin: 0;
    font-size: 12px;
    color: var(--ink-faint);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* The closed sheet's row. */
  .segnow {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .segnowrow {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .segname,
  .segrow {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
    min-width: 0;
    padding: 0;
    font: inherit;
    color: var(--ink);
    text-align: left;
    background: none;
    border: 0;
    cursor: pointer;
  }
  .segname {
    min-height: 36px;
    border-radius: var(--radius-pill);
  }
  .segtext {
    flex: 1;
    min-width: 0;
  }
  .segtext > * {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .segtext b {
    font: 600 13.5px/1.3 var(--font);
  }
  .segtext small {
    font-size: 12px;
    line-height: 1.35;
    color: var(--ink-soft);
    font-variant-numeric: tabular-nums;
  }
  /* A part per segment: opened, open, not opened, with a note. */
  .segbar {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 8px;
  }
  .segbar i {
    flex: 1;
    height: 4px;
    border-radius: 2px;
    background: var(--line);
  }
  .segbar .opened {
    background: var(--line-strong);
  }
  .segbar .wrong {
    background: var(--danger);
  }
  .segbar .done {
    background: var(--ok-solid);
  }
  .segbar .note {
    background: var(--warn-solid);
  }
  .segbar .on {
    height: 8px;
    border-radius: 4px;
    background: var(--st-solid);
  }
  /* The open sheet's list; its rows are 44px high. */
  .seghead {
    display: flex;
    justify-content: space-between;
    margin-bottom: 6px;
    font-size: 12.5px;
  }
  .seghead b {
    font-weight: 600;
  }
  .seghead span {
    color: var(--ink-soft);
    font-variant-numeric: tabular-nums;
  }
  .segrows {
    display: flex;
    flex-direction: column;
  }
  .segrow {
    min-height: 44px;
    padding: 3px 10px 3px 4px;
    border-radius: var(--radius-pill);
  }
  .segrow.on {
    background: var(--st-tint);
  }
  /* The number keeps its full size in the sheet, where ui.css makes the
     step track's smaller. */
  .segnow .stepno,
  .segrow .stepno {
    width: 28px;
    height: 28px;
    font-size: 12px;
  }
</style>
