<!--
  The segmentation's task tools in the side panel: the segments and the number
  of tasks they give, a row per movement with its numbered disc and, in a
  movement with sections, a row per section; each segment with a dot in its
  colour on the page, its pages, a bar of its size against the largest and its
  measures. Beside the pages the list stands below the selected measure's
  controls and a line above them (`line`) gives the measure's segment and its
  place among the segments, else how many there are, with the number of tasks
  and the button that leads to the list. The segment of the selected measure
  is tinted and, but for the first, removable; a row selects its first
  measure, and A and D step on from it. Removing a segment moves the focus to
  the row of the segment its measures join. A closed sheet shows one line with
  the button that opens the list. In the repeats and endings (`repeats`) the
  list "Marks" of the open segment instead, in the order of its measures: an
  ending as one row with its first and last measure, a measure with its
  barlines and signs as another; a row selects its first measure, and the rows
  of the selected one are tinted. In a sheet it is a part of its segment's
  step (`nested`), without a heading, and a closed sheet shows the marks in
  one line. Where the piece starts from an uploaded encoding, a line above the
  list, or above the closed sheet's line, gives what the encoding holds, with
  a button that uses it, until the pages carry it.
-->
<script lang="ts">
  import { tick } from "svelte";
  import Icon from "$lib/components/Icon.svelte";
  import { byKeyboard, keepFocus } from "$lib/keep-focus.ts";
  import { pieceColour } from "$lib/pieces.ts";
  import { markEntries, type MarkEntry } from "$lib/zones/measures.ts";
  import type { Corrector } from "$lib/zones/corrector.svelte.ts";
  import {
    extentTitle,
    pageRange,
    taskCount,
    type MeasureAt,
    type Segment,
  } from "$lib/zones/segments.ts";

  let {
    corrector: c,
    summary,
    line = false,
    below = false,
    onlist,
    repeats = false,
    several = false,
    nested = false,
    tasks = null,
  }: {
    corrector: Corrector;
    /** One line in place of the list (a closed sheet). */
    summary: boolean;
    /** The one line above the selected measure's controls. */
    line?: boolean;
    /** The list below them: the line has the number of segments. */
    below?: boolean;
    /** Opens the list. */
    onlist?: () => void;
    /** The list of the marks of the open segment. */
    repeats?: boolean;
    /** The piece has several segments. */
    several?: boolean;
    /** The list stands below its segment's step. */
    nested?: boolean;
    /** How many tasks the segments get; null when that is not known. */
    tasks?: number | null;
  } = $props();

  const { model, sel, canEdit } = $derived(c);

  let list = $state<HTMLDivElement>();
  /** Scroll the list into view; the keyboard goes to the segment of the selected measure,
      else the first. */
  export function show() {
    list?.scrollIntoView({ block: "nearest" });
    if (byKeyboard())
      (
        list?.querySelector<HTMLElement>(".olrow.on .olmain") ??
        list?.querySelector<HTMLElement>(".olmain")
      )?.focus();
  }
  // Removing a division keeps the selected measure, which then belongs to
  // the segment before; that segment's row takes the focus.
  async function remove(s: Segment) {
    model.setStart(s.first.p, s.first.z, s.section ? "section" : "mdiv", false);
    await tick();
    list?.querySelector<HTMLElement>(".olrow.on .olmain")?.focus();
  }

  const outline = $derived(model.outline);
  const largest = $derived(outline.largest);
  const n = $derived(outline.segments.length);
  // The segment of the selected measure; -1 for none.
  const current = $derived(
    sel.selectedItem
      ? (outline.segmentOf[sel.selectedItem.p]?.[sel.selectedItem.z] ?? -1)
      : -1,
  );
  const measures = (m: number) => `${m} measure${m === 1 ? "" : "s"}`;
  // The segment's measures: "measures 98–132 · 35 measures".
  const scoped = $derived(repeats ? (sel.scoped ?? []) : []);
  const labelAt = (at: { p: number; z: number }) =>
    model.pages[at.p].zones[at.z].label;
  const extent = $derived(
    scoped.length
      ? `measures ${labelAt(scoped[0])}–${labelAt(scoped[scoped.length - 1])} · ${measures(scoped.length)}`
      : "",
  );
  const TASKS =
    "Each segment gets an encoding task and each movement a score definition task. The piece gets one task for its repeats and endings, with the segments as steps.";
  const marked = $derived(repeats ? markEntries(model.pages, scoped) : []);
  // An entry's measures: "110", an ending's "110–112".
  const placeOf = ({ first, last }: MarkEntry) =>
    first === last ? labelAt(first) : `${labelAt(first)}–${labelAt(last)}`;
  const namesOf = (e: MarkEntry) =>
    e.ending === null
      ? e.marks.map((m) => m.name).join(", ")
      : `Ending ${e.ending}`;
  const order = (at: MeasureAt) => at.p * 1e6 + at.z;
  const holdsSelected = ({ first, last }: MarkEntry) =>
    !!sel.selectedItem &&
    order(sel.selectedItem) >= order(first) &&
    order(sel.selectedItem) <= order(last);
</script>

<!-- A segment; without its number (`disc`) as a section, by `label`. -->
{#snippet row(s: Segment, disc: boolean, label = s.label)}
  {@const i = outline.segments.indexOf(s)}
  <div class="olrow" class:on={i === current}>
    <button
      type="button"
      class="olmain"
      title={extentTitle(s)}
      onclick={() => sel.showMeasure(s.first)}
    >
      {#if disc}<span class="stepno">{s.movement}</span>{/if}
      <span class="piecedot" style:--zone={pieceColour(i)}></span>
      <span class="olname"
        ><b>{label}</b><small>{pageRange(s.pages)}</small></span
      >
      <span class="olbar"
        ><i style:width={`${(s.measures / (largest?.measures || 1)) * 100}%`}
        ></i></span
      >
      <span class="oln">{s.measures}</span>
    </button>
    <!-- A movement's first section starts with the movement: either is taken
         back with its switch at the measure. -->
    {#if i === current && i > 0 && (disc || s.section > 1) && canEdit}
      <button
        type="button"
        class="btn btn-icon btn-small btn-danger"
        aria-label="Remove this start"
        title="Remove this start. Its measures join the segment before it."
        onclick={() => remove(s)}><Icon name="trash" /></button
      >
    {/if}
  </div>
{/snippet}

<div class="outline" class:bins={canEdit && !repeats && n > 1} bind:this={list}>
  {#if canEdit && model.proposed && !line}
    <div class="olenc">
      <span>In the uploaded encoding: {model.proposed}</span>
      <button
        type="button"
        class="btn btn-small"
        onclick={() =>
          keepFocus(
            () => model.takeProposal(),
            () => list?.querySelector<HTMLElement>(".olmain"),
          )}
        title={repeats
          ? `Set the barlines, repeats, endings and signs${several ? " of this segment" : ""} as in the uploaded encoding. Marks already set${several ? " in this segment" : ""} are replaced; undo brings them back.`
          : "Set the movements and sections as in the uploaded encoding. Marks already set are replaced; undo brings them back."}
        >Use these</button
      >
    </div>
  {/if}
  {#if line}
    {@const s = outline.segments[current]}
    <div class="olhead olline">
      {#if s}<span class="piecedot" style:--zone={pieceColour(current)}
        ></span>{/if}
      <b title={s?.label}
        >{s && n > 1
          ? `${current + 1} of ${n} · ${s.label}`
          : `${n} segment${n === 1 ? "" : "s"}`}</b
      >
      {#if tasks !== null}<span title={TASKS}
          >{tasks} more task{tasks === 1 ? "" : "s"}</span
        >{/if}
      <button type="button" class="btn btn-small" onclick={onlist}
        >Segments</button
      >
    </div>
  {:else if nested && summary}
    <div class="olsum">
      <b>Marks</b><span class="olmarks"
        >{marked.map((e) => `${placeOf(e)} ${namesOf(e)}`).join(" · ") ||
          "No marks set"}</span
      >
    </div>
  {:else if repeats && summary}
    <div class="olsum">
      <b>Marks</b><span>{extent}</span>
      <button type="button" class="btn btn-small" onclick={onlist}>List</button>
    </div>
  {:else if repeats}
    {#if !nested}
      <!-- With several segments the open one's step names its measures. -->
      <div class="olhead">
        <b>Marks</b>{#if !several}<span>{extent}</span>{/if}
      </div>
    {/if}
    {#each marked as e (`${e.first.p}-${e.first.z}-${e.ending ?? ""}`)}
      <div class="olrow" class:on={holdsSelected(e)}>
        <button
          type="button"
          class="olmain olmark"
          onclick={() => sel.showMeasure(e.first)}
        >
          <span class="olat">{placeOf(e)}</span>
          {#if e.ending !== null}
            <span class="olsign"
              ><i class="olvolta" aria-hidden="true">{e.ending}.</i>Ending {e.ending}</span
            >
          {:else}
            <span class="olsigns">
              {#each e.marks as m (m.name)}
                <span class="olsign"
                  >{#if m.icon}<Icon
                      name={m.icon}
                      size={16}
                    />{/if}{m.name}</span
                >
              {/each}
            </span>
          {/if}
        </button>
      </div>
    {:else}
      <p class="olnote">No marks set</p>
    {/each}
  {:else if summary}
    <div class="olsum">
      <b>{taskCount(n, tasks)}</b>
      {#if largest}<span>largest {measures(largest.measures)}</span>{/if}
      <button type="button" class="btn btn-small" onclick={onlist}>List</button>
    </div>
  {:else}
    <div class="olhead">
      <b>Segments</b>{#if !below}<span title={TASKS}>{taskCount(n, tasks)}</span
        >{/if}
    </div>
    {#each outline.movements as mv (mv.n)}
      {#if mv.opening !== null}
        <div class="olrow">
          <button
            type="button"
            class="olmain"
            title={extentTitle(mv)}
            onclick={() => sel.showMeasure(mv.first)}
          >
            <span class="stepno">{mv.n}</span>
            <span class="olname"><b>{mv.label}</b></span>
            <span class="olcount">{measures(mv.measures)}</span>
          </button>
        </div>
        <div class="olrows">
          {#each mv.segments as s, j (s.id)}
            {@render row(s, false, j === 0 ? mv.opening : s.label)}
          {/each}
        </div>
      {:else}
        {@render row(mv.segments[0], true)}
      {/if}
    {/each}
    {#if largest}
      <p class="olnote">
        Largest segment: {largest.label}, {measures(largest.measures)}
      </p>
    {/if}
  {/if}
</div>

<style>
  /* The outline in the side panel's tools section; the numbered disc
     (.stepno) is the step list's, the dot (.piecedot) the pieces' (ui.css). */
  .outline {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .olhead,
  .olsum {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin-bottom: 6px;
    font-size: 12.5px;
  }
  .olhead {
    justify-content: space-between;
  }
  .olhead b,
  .olsum b {
    font-weight: 600;
  }
  .olhead span,
  .olsum span {
    color: var(--ink-soft);
    font-variant-numeric: tabular-nums;
  }
  .olsum,
  .olline {
    align-items: center;
    margin-bottom: 0;
  }
  /* One height, with or without a segment to name. */
  .olline {
    min-height: 26px;
  }
  .olline b {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .olline :is(span, .btn) {
    flex: none;
  }
  .olmarks {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .olsum .btn {
    margin-left: auto;
  }
  /* What the uploaded encoding holds, on the recessed tint. */
  .olenc {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 8px;
    padding: 8px 8px 8px 12px;
    border-radius: 10px;
    background: var(--st-tint);
    font-size: 12.5px;
    line-height: 1.35;
    font-variant-numeric: tabular-nums;
  }
  .olenc span {
    flex: 1;
    min-width: 0;
  }
  .olenc .btn {
    flex: none;
  }
  /* A movement's sections, indented under its disc and joined by a line. */
  .olrows {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-left: 15px;
    padding-left: 13px;
    border-left: 2px solid var(--line);
  }
  /* A row: 36px high, its whole width a button, the trash beside it. */
  .olrow {
    display: flex;
    align-items: center;
    gap: 4px;
    border-radius: 10px;
  }
  .olrow.on {
    background: var(--st-tint);
  }
  /* Every row keeps the column of the selected one's trash button. */
  .bins {
    --bin: 26px;
  }
  @media (pointer: coarse) {
    .bins {
      --bin: 32px;
    }
  }
  .bins .olrow:not(:has(> .btn)) {
    padding-right: calc(var(--bin) + 4px);
  }
  .olmain {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 36px;
    padding: 3px 8px 3px 2px;
    font: inherit;
    color: var(--ink);
    text-align: left;
    background: none;
    border: 0;
    border-radius: 10px;
    cursor: pointer;
  }
  .olrows .olmain {
    padding-left: 8px;
  }
  @media (hover: hover) {
    .olrow:not(.on) .olmain:hover {
      background: var(--btn-bg-hover, var(--soft-hover));
    }
  }
  .olname {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    column-gap: 6px;
  }
  .olname b {
    font: 600 12.5px var(--font);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .olname small {
    flex-basis: 100%;
    font-size: 11.5px;
    color: var(--ink-faint);
  }
  /* A segment's size against the largest: a 6px bar, not a progress bar. */
  .olbar {
    flex: none;
    width: 54px;
    height: 6px;
    border-radius: 3px;
    background: var(--bg-tint);
    overflow: hidden;
  }
  .olbar i {
    display: block;
    height: 100%;
    background: var(--ink-soft);
    border-radius: 3px;
  }
  .oln {
    min-width: 28px;
    text-align: right;
    font: 600 12.5px var(--font);
    font-variant-numeric: tabular-nums;
  }
  .olcount {
    font-size: 12px;
    color: var(--ink-faint);
    font-variant-numeric: tabular-nums;
  }
  /* A mark: its measures in a column, its sign as on the page, its name. */
  .olmark {
    font-size: 12.5px;
    padding-left: 8px;
  }
  .olat {
    flex: none;
    min-width: 52px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .olsigns {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    min-width: 0;
  }
  .olsign {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .olsign > :global(.icon),
  .olvolta {
    color: var(--ink-movement);
  }
  /* An ending's number in the corner of its bracket. */
  .olvolta {
    box-sizing: border-box;
    width: 16px;
    padding-left: 2px;
    font: 600 11px/1.25 var(--font);
    border: solid currentColor;
    border-width: 1.5px 0 0 1.5px;
  }
  .olnote {
    margin: 6px 0 0;
    font-size: 12px;
    color: var(--ink-faint);
  }
  /* A row takes a 44px press on a touch screen. */
  @media (pointer: coarse) {
    .olmain {
      position: relative;
    }
    .olmain::after {
      content: "";
      position: absolute;
      inset: -4px 0;
    }
  }
  /* A phone: a row shows its name and its measures. */
  @media (orientation: portrait) and (max-width: 559px) {
    .olname small,
    .olbar {
      display: none;
    }
  }
</style>
