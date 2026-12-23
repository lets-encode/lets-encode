<!--
  The encoding alignment's panel: the selected measure with the encoding measure it
  holds, the passages the file writes out again, the anchored measures and the
  edits of the file's measures, splitting and merging them among these; below
  them, the problems worth a look.
-->
<script lang="ts">
  import type { AlignEditor } from "$lib/align/align-editor.svelte.ts";
  import { differentReason, labelRanges } from "$lib/encoding-align.ts";
  import ConfirmInline from "$lib/components/ConfirmInline.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import MeasureSelection from "$lib/components/MeasureSelection.svelte";
  import Notice, { splitMessage } from "$lib/components/Notice.svelte";
  import type ScorePreview from "$lib/components/ScorePreview.svelte";

  let {
    editor,
    canEdit,
    preview,
    oncomment,
    shown,
    onshow,
    oncorrectboxes,
  }: {
    editor: AlignEditor;
    canEdit: boolean;
    /** The score viewer the measures are selected in. */
    preview:
      | Pick<
          ReturnType<typeof ScorePreview>,
          "pageOfMeasure" | "stepMeasure" | "canStepMeasure" | "clearSelection"
        >
      | undefined;
    /** Start a comment on the selected measure. */
    oncomment?: () => void;
    /** The layout measures marked by a line's Show; null for none. */
    shown: number[] | null;
    /** Mark the layout measures a line concerns; null takes the mark away. */
    onshow: (measures: number[] | null) => void;
    /** Opens the pages for correcting the measure boxes; absent where the
        boxes cannot be corrected here. */
    oncorrectboxes?: () => void;
  } = $props();

  const aligned = $derived(editor.aligned!);
  let askingRelease = $state(false);

  // The mark goes with the line whose Show set it.
  const isShown = (measures: number[]) => shown?.join() === measures.join();
  $effect(() => {
    const lines = [
      editor.boxList,
      ...editor.passageList,
      ...editor.foundPassages,
      ...editor.problems,
    ];
    if (shown && !lines.some((line) => line && isShown(line.measures)))
      onshow(null);
  });

  // The passage being assigned by hand: its first and last file measure.
  let repeating = $state<{ from: number; to: number } | null>(null);
  // The file measure being divided: the beats it can be asked for and the one
  // chosen. And why the last merge was not possible.
  let dividing = $state<{
    beat: number;
    points: ReturnType<AlignEditor["divisions"]>;
  } | null>(null);
  let mergeRefused = $state<string | null>(null);
  $effect(() => {
    void editor.selectedBox;
    repeating = dividing = mergeRefused = null;
    editor.forgetEmptied();
  });
  function startDividing() {
    repeating = mergeRefused = null;
    const points = editor.divisions();
    const free = points.find((p) => !p.refused && Number.isInteger(p.beat));
    dividing = { beat: (free ?? points[0])?.beat ?? 0, points };
  }
  const divideRefused = $derived(
    dividing &&
      (dividing.points.length
        ? dividing.points.find((p) => p.beat === dividing!.beat)!.refused
        : "The encoding measure has no beat to split it at."),
  );
  // It starts with the first file measures without a place after the one held.
  function startRepeating() {
    dividing = mergeRefused = null;
    const held = editor.selectedMatch!.measure;
    const free = (i: number) => i < aligned.file.length && !editor.held.has(i);
    let from = held + 1;
    while (from < aligned.file.length && !free(from)) from++;
    if (from >= aligned.file.length)
      from = Math.min(held + 1, aligned.file.length - 1);
    let to = from;
    while (free(to + 1) && to + 1 - from < from - held) to++;
    repeating = { from, to };
  }
  const repeat = $derived(
    repeating && editor.repeatFrom(repeating.from, repeating.to),
  );
  const fileName = (i: number) =>
    editor.ownLabel(aligned.file[i].id, aligned.file[i].label);
</script>

{#snippet showing(measures: number[])}
  {#if measures.length}
    {@const on = isShown(measures)}
    <button
      type="button"
      class="btn btn-small"
      class:on
      aria-pressed={on}
      onclick={() => onshow(on ? null : measures)}
      title={on
        ? "Remove the red mark from these measures"
        : "Mark these measures in red on the page and in the score"}
      >Show</button
    >
  {/if}
{/snippet}

<MeasureSelection
  label={editor.selectedMeasure}
  page={editor.selectedMeasure
    ? (preview?.pageOfMeasure(editor.selectedMeasure, editor.selectedAt) ?? -1)
    : -1}
  {preview}
  {oncomment}
  empty="Select a measure on the score to see which encoding measure it holds."
>
  {#if editor.selectedBox !== null}
    <p class="selflagtext">
      {!editor.selectedMatch
        ? "Holds no encoding measure"
        : editor.addedIds.has(aligned.file[editor.selectedMatch.measure].id)
          ? "Holds an added empty measure"
          : `Holds encoding ${editor.selectedRepeats.length ? "measures" : "measure"} ${[
              editor.fileLabel(editor.selectedMatch),
              ...editor.selectedRepeats.map(fileName),
            ].join(" and ")}`}{editor.selectedFixed ? " · anchored" : ""}
    </p>
    {#each editor.emptyLines as line (line)}
      <p class="compare" role="status">{line}</p>
    {/each}
  {/if}
  {#snippet actions()}
    {#if canEdit && editor.selectedBox !== null}
      <select
        class="ctl"
        value={editor.selectedMatch ? String(editor.selectedMatch.measure) : ""}
        onchange={(e) => {
          const v = e.currentTarget.value;
          editor.act(() =>
            editor.fix(v === "" ? null : { measure: Number(v), part: 0 }),
          );
        }}
        aria-label="Encoding measure for this measure"
        title="Choose the encoding measure this measure holds, or none. The measures around it are placed again to fit; anchored ones move only where they would be out of order with it."
      >
        <option value="">No encoding measure</option>
        {#each aligned.file as m, i (i)}
          <option value={String(i)}
            >{editor.addedIds.has(m.id)
              ? "Added empty measure"
              : `Encoding measure ${editor.ownLabel(m.id, m.label)}`}{!editor.held.has(
              i,
            )
              ? " (no place)"
              : aligned.repeated.has(i)
                ? " (repeats)"
                : ""}</option
          >
        {/each}
      </select>
      {#if editor.selectedFixed}
        <button
          type="button"
          class="btn btn-small"
          onclick={() => editor.act(editor.release)}
          title="Place this measure automatically again; later changes can move it"
          ><Icon name="wand" />Release</button
        >
      {:else}
        <button
          type="button"
          class="btn btn-small"
          onclick={() => editor.fixPlaced()}
          title="Keep this measure as it is: later changes do not move it"
          ><Icon name="lock" />Anchor</button
        >
      {/if}
      {#if editor.looseBefore}
        <button
          type="button"
          class="btn btn-small"
          onclick={() => editor.fixPlaced(true)}
          title="Keep this measure and all measures before it as they are: later changes do not move them"
          ><Icon name="lock" />Anchor up to here</button
        >
      {/if}
      {#if editor.selectedMatch}
        {@const m = editor.selectedMatch.measure}
        <button
          type="button"
          class="btn btn-small"
          onclick={() => editor.act(() => editor.addMeasure("before"))}
          title="Insert an empty measure into the encoding before the encoding measure this measure holds, and place it here"
          ><Icon name="plus" />Add encoding measure before</button
        >
        <button
          type="button"
          class="btn btn-small"
          onclick={() => editor.act(() => editor.addMeasure("after"))}
          title="Insert an empty measure into the encoding after the encoding measure this measure holds, and place it in the next measure"
          ><Icon name="plus" />Add encoding measure after</button
        >
        <button
          type="button"
          class="btn btn-small btn-danger"
          onclick={() => editor.act(() => editor.leaveOut([m]))}
          title="Take the encoding measure this measure holds out of the encoding. The ones after it move up, but only as far as the next anchored measure: anchored measures stay where they are."
          ><Icon name="trash" />Remove encoding measure</button
        >
        {#if editor.canDivide}
          <button
            type="button"
            class="btn btn-small"
            aria-expanded={!!dividing}
            onclick={() => (dividing ? (dividing = null) : startDividing())}
            title="The pages print the encoding measure this measure holds as two: split it at a beat"
            ><Icon name="side-by-side" />Split encoding measure …</button
          >
        {/if}
        {#if editor.canMerge}
          <button
            type="button"
            class="btn btn-small"
            onclick={() => {
              repeating = dividing = null;
              mergeRefused = editor.act(editor.merge);
            }}
            title="The pages print the encoding measure this measure holds and the next one as a single measure: join them"
            ><Icon name="square" />Merge with next encoding measure</button
          >
        {/if}
        {#if m + 1 < aligned.file.length}
          <button
            type="button"
            class="btn btn-small"
            aria-expanded={!!repeating}
            onclick={() => (repeating ? (repeating = null) : startRepeating())}
            title="The encoding writes a passage out again that the pages print once from this measure on: give its measures to these too"
            ><Icon name="repeat-both" />Also holds …</button
          >
        {/if}
      {/if}
    {/if}
  {/snippet}
</MeasureSelection>
{#if mergeRefused}
  <p class="compare refused" role="status">{mergeRefused}</p>
{/if}
{#if dividing && editor.selectedMatch}
  <div class="filechanges">
    <p class="selgroup">
      Split encoding measure {fileName(editor.selectedMatch.measure)}
    </p>
    {#if dividing.points.length}
      <div class="repeatline">
        <label
          >The second part starts at
          <select
            class="ctl"
            value={String(dividing.beat)}
            onchange={(e) =>
              (dividing = {
                ...dividing!,
                beat: Number(e.currentTarget.value),
              })}
          >
            {#each dividing.points as point (point.beat)}
              <option value={String(point.beat)}
                >Beat {point.beat}{point.refused
                  ? " (not possible)"
                  : ""}</option
              >
            {/each}
          </select></label
        >
      </div>
    {/if}
    {#if divideRefused}
      <p class="compare refused">{divideRefused}</p>
    {/if}
    <div class="repeatline">
      <button
        type="button"
        class="btn btn-small"
        onclick={() => (dividing = null)}>Cancel</button
      >
      <button
        type="button"
        class="btn btn-small btn-pre"
        disabled={!!divideRefused}
        onclick={() => {
          editor.act(() => editor.divide(dividing!.beat));
          dividing = null;
        }}>Split</button
      >
    </div>
  </div>
{/if}
{#if repeating && editor.selectedMatch}
  {@const held = editor.selectedMatch.measure}
  <div class="filechanges">
    <p class="selgroup">From measure {editor.selectedMeasure} on, also</p>
    <div class="repeatline">
      {#each [{ key: "from", label: "First encoding measure" }, { key: "to", label: "Last encoding measure" }] as const as end (end.key)}
        <label
          >{end.label}
          <select
            class="ctl"
            value={String(repeating[end.key])}
            onchange={(e) =>
              (repeating = {
                ...repeating!,
                [end.key]: Number(e.currentTarget.value),
              })}
          >
            {#each aligned.file as m, i (m.id)}
              {#if i > held}
                <option value={String(i)}
                  >{fileName(i)}{editor.held.has(i)
                    ? ""
                    : " (no place)"}</option
                >
              {/if}
            {/each}
          </select></label
        >
      {/each}
    </div>
    {#if typeof repeat === "string"}
      <p class="compare refused">{repeat}</p>
    {/if}
    <div class="repeatline">
      <button
        type="button"
        class="btn btn-small"
        onclick={() => (repeating = null)}>Cancel</button
      >
      <button
        type="button"
        class="btn btn-small btn-pre"
        disabled={typeof repeat === "string"}
        onclick={() => {
          editor.act(() => editor.assignFrom(repeating!.from, repeating!.to));
          repeating = null;
        }}>Assign</button
      >
    </div>
  </div>
{/if}
{#if editor.boxList || (canEdit && oncorrectboxes)}
  <div class="filechanges">
    <p class="selgroup">Measure boxes</p>
    <div class="fixedline">
      <span class="ptext"
        >{editor.boxList?.text ?? "As in the measure correction"}</span
      >
      {@render showing(editor.boxList?.measures ?? [])}
      {#if canEdit && editor.pages}
        <button
          type="button"
          class="btn btn-icon btn-small"
          onclick={editor.dropBoxes}
          aria-label="Take back the corrected boxes"
          title="Take back the corrected boxes: the pages have those of the measure correction again"
          ><Icon name="undo" /></button
        >
      {/if}
      {#if canEdit && oncorrectboxes}
        <button
          type="button"
          class="btn btn-small"
          onclick={oncorrectboxes}
          title="A box is missing, stands over two measures or is no measure: correct it on the pages"
          >Correct boxes</button
        >
      {/if}
    </div>
  </div>
{/if}
{#if editor.passageList.length || editor.foundPassages.length}
  <div class="filechanges">
    <p class="selgroup">Passages written out again</p>
    <ul class="problems">
      {#each editor.passageList as passage (passage.key)}
        <li>
          <span
            class="ptext"
            title="The pages print this passage once. The score holds its first time; the repeat signs are proposed in the repeats and endings task."
            >{passage.text}{#if passage.differences.length}<span class="pdiff"
                >The second time has {passage.differences.join(", ")}; the score
                holds the first</span
              >{/if}</span
          >
          {@render showing(passage.measures)}
          {#if canEdit}
            <button
              type="button"
              class="btn btn-icon btn-small"
              onclick={passage.undo}
              aria-label="Do not assign this passage"
              title="Do not assign this passage: its measures get places of their own"
              ><Icon name="undo" /></button
            >
          {/if}
        </li>
      {/each}
      {#each editor.foundPassages as passage (passage.key)}
        <li>
          <span
            class="ptext"
            title={canEdit
              ? "Where the pages print this passage once, with repeat signs, assign it to the measures of its first time. Where they print it twice, leave it as it is."
              : "Where the pages print this passage once, with repeat signs, it belongs to the measures of its first time."}
            >{passage.text}</span
          >
          {@render showing(passage.measures)}
          {#if canEdit}
            <button
              type="button"
              class="btn btn-small btn-pre"
              onclick={passage.assign}>Assign</button
            >
          {/if}
        </li>
      {/each}
    </ul>
  </div>
{/if}
{#if editor.fixedBoxes.length}
  <div class="filechanges">
    <p class="selgroup">Anchored measures</p>
    <div class="fixedline">
      <span class="ptext">{labelRanges(aligned.layout, editor.fixedBoxes)}</span
      >
      {#if canEdit && !askingRelease}
        <button
          type="button"
          class="btn btn-small"
          onclick={() => (askingRelease = true)}
          title="Place all measures automatically again, also those whose encoding measure was chosen by hand"
          ><Icon name="wand" />Release all</button
        >
      {/if}
    </div>
    {#if canEdit && askingRelease}
      <ConfirmInline
        question="Place all measures automatically again?"
        confirm="Release all"
        onconfirm={() => {
          askingRelease = false;
          editor.releaseAll();
        }}
        oncancel={() => (askingRelease = false)}
        small
      />
    {/if}
  </div>
{/if}
{#if editor.fileChanges.length}
  <div class="filechanges">
    <p class="selgroup">Changes to the encoding's measures</p>
    <ul class="problems">
      {#each editor.fileChanges as change (change.key)}
        <li>
          <span class="ptext">{change.text}</span>
          {#if canEdit}
            <button
              type="button"
              class="btn btn-icon btn-small"
              onclick={change.undo}
              aria-label={change.undoName}
              title={change.undoName}><Icon name={change.icon} /></button
            >
          {/if}
        </li>
      {/each}
    </ul>
  </div>
{/if}
{#if aligned.summary.kind === "different"}
  <div class="different">
    <Notice
      tone="err"
      {...splitMessage(differentReason(aligned.summary))}
      live={false}
    />
  </div>
{/if}
{#if editor.problems.length}
  <ul class="problems">
    {#each editor.problems as problem, i (i)}
      <li>
        <Icon name="warning" size={14} />
        <span class="ptext" title={problem.title}>{problem.text}</span>
        {@render showing(problem.measures)}
        {#if canEdit && problem.unplaced}
          <button
            type="button"
            class="btn btn-small"
            onclick={() => editor.leaveOut(problem.unplaced!)}
            title="Take these measures out of the encoding. Each can be put back in the list of changes."
            >Leave out</button
          >
        {/if}
      </li>
    {/each}
  </ul>
{/if}
{#if editor.comparison}
  {@const { file, pages, title, numbers } = editor.comparison}
  <div class="filechanges">
    <p class="selgroup">Encoding and pages</p>
    <p class="compare" {title}>
      Encoding: {file}<br />Pages: {pages}{#if numbers}<br />{numbers}{/if}
    </p>
  </div>
{/if}

<style>
  .different {
    margin-top: 10px;
  }
  .problems {
    list-style: none;
    margin: 12px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 12.5px;
    color: var(--ink-soft);
  }
  /* What differs in a passage's second time, below its line. */
  .pdiff {
    display: block;
    color: var(--ink-faint);
  }
  .compare {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.5;
    color: var(--ink-soft);
  }
  .compare.refused {
    color: var(--danger);
  }
  /* The passage assigned by hand: its two measures, then the buttons. */
  .repeatline {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 12.5px;
    color: var(--ink-soft);
  }
  .repeatline label {
    flex: 1 1 120px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .fixedline {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    color: var(--ink-soft);
  }
  /* The anchored measures and the changes to the encoding's measures, each under
     its group name. */
  .filechanges {
    margin-top: 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .filechanges .problems {
    margin: 0;
  }
  .problems li {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  /* The problem's text, its Show button at the line's right end. */
  .ptext {
    flex: 1;
    min-width: 0;
  }
  .problems > li > :global(svg) {
    flex: none;
    color: var(--warn-solid);
  }
</style>
