<!--
  The measure correction's Selection tab: the boxes selected together with
  their actions; or the selected box as the heading (for a measure with its
  number field), where it is and previous and next, its actions and, for a
  measure, its breaks, repeats and signs; in the instruments step what to do in
  one sentence and the button that takes the warnings of all names away; else
  how to select a box. In the segmentation
  the selected measure with what it starts and its segment's names,
  stepping from division to division, without actions on the box; in a
  segment's repeats and endings its repeats, ending and signs, stepping
  through the segment's measures.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import SelectionPanel from "$lib/components/SelectionPanel.svelte";
  import { boxNamesOf, itemName } from "$lib/zones/edit-pages.ts";
  import { keepFocus } from "$lib/keep-focus.ts";
  import { MOD } from "$lib/zones/editor-help.ts";
  import type { Corrector } from "$lib/zones/corrector.svelte.ts";
  import MeasureDetails from "./MeasureDetails.svelte";
  import SegmentDetails from "./SegmentDetails.svelte";

  let {
    corrector: c,
    labelMax,
    oncompose,
    repeats = false,
    several = false,
  }: {
    corrector: Corrector;
    /** The longest measure number that may be typed. */
    labelMax: number;
    /** Opens the panel's comment field; absent when no comment can be made. */
    oncompose?: () => void;
    /** One segment's repeats and endings. */
    repeats?: boolean;
    /** The piece has several segments. */
    several?: boolean;
  } = $props();

  const { ed, model, sel, canEdit, coarse, segmentation, locked, boxName } =
    $derived(c);
  // The layer the pointer edits.
  const tool = $derived(c.steps.tool);

  const pages = $derived(model.pages);
  const selectedItem = $derived(sel.selectedItem);
  const groupZs = $derived(sel.groupZs);
  const selectedLabel = $derived(sel.selectedLabel);
  const boxNames = $derived(boxNamesOf(tool));
  // On a phone's sheet the editing controls take the room of its button.
  const ondeselect = $derived(
    c.view.docked && canEdit ? undefined : () => ed.select(0, null),
  );
  // The keyboard goes on at a box of the pages, else at Undo.
  const remove = (action: () => void) =>
    keepFocus(
      action,
      () =>
        document.querySelector<SVGElement>('.desk [data-box][tabindex="0"]') ??
        document.querySelector<HTMLElement>(".vtoolbar [aria-label='Undo']"),
    );
  // The active layer's glyph in the side panel's heading.
  const toolGlyph = $derived(
    tool === "staves"
      ? { kind: "staff" as const, tone: "var(--ink-staff)" }
      : tool === "grandstaves"
        ? { kind: "grand" as const, tone: "var(--ink-grand)" }
        : { kind: "measure" as const, tone: "var(--ink-measure)" },
  );
</script>

<!-- A measure's number field: typing overrides the automatic number. -->
{#snippet numberInput(p: number, z: number)}
  {@const zone = pages[p].zones[z]}
  <input
    class="selnum"
    maxlength={labelMax}
    value={zone.override ?? zone.label}
    oninput={(e) => model.setLabel(p, z, (e.target as HTMLInputElement).value)}
    onchange={() => ed.commit()}
    title="Type to override the automatic number, e.g. 10a. The following measures count on from it."
  />
{/snippet}

<!-- The selected box's controls: the box as the heading (for a measure
     with its number field), where it is and previous and next; for a
     measure, below its actions, its breaks, repeats and signs. -->
<!-- Select several, on a touch screen: a tap on a box adds it to the
     selection or takes it out. With a mouse Shift+click and Shift+drag
     do this. -->
<!-- The edit actions on one selected box. -->
{#snippet editActions()}
  <button
    type="button"
    class="btn btn-small"
    onclick={sel.newBox}
    aria-label={`New ${boxName}`}
    title={`New ${boxName} beside this one (N)`}><Icon name="plus" />New</button
  >
  <button
    type="button"
    class="btn btn-small btn-danger selend"
    onclick={() => remove(() => ed.deleteSelection())}
    aria-label={`Delete the ${boxName}`}
    title={`Delete the ${boxName}`}><Icon name="trash" />Delete</button
  >
  {#if tool === "grandstaves" && selectedItem}
    {@const { p } = selectedItem}
    {@const all = model.items(p, tool)}
    {#if all.length > 1}
      <button
        type="button"
        class="btn btn-small btn-danger"
        onclick={() =>
          remove(() => {
            ed.selectItems(p, all);
            ed.deleteSelection();
          })}
        title={`Delete the ${all.length} ${boxNames} of page ${p + 1}. Undo brings them back.`}
        >Delete all</button
      >
    {/if}
  {/if}
{/snippet}

{#if selectedItem && groupZs.length && !locked}
  <SelectionPanel
    glyph={toolGlyph.kind}
    tone={toolGlyph.tone}
    page={selectedItem.p}
    {ondeselect}
    deselectTitle={`Deselect the ${boxNames}`}
  >
    {#snippet name()}{groupZs.length} {boxNames}{/snippet}
    {#snippet actions()}
      <button
        type="button"
        class="btn btn-small"
        onclick={() => ed.duplicate()}
        title={`Copy the ${groupZs.length} ${boxNames} below or beside them (${MOD}drag one of them copies them to where you drop it)`}
        ><Icon name="copy" />Duplicate</button
      >
      <button
        type="button"
        class="btn btn-small btn-danger selend"
        onclick={() => remove(() => ed.deleteSelection())}
        aria-label={`Delete the ${groupZs.length} ${boxNames}`}
        title={`Delete the ${groupZs.length} ${boxNames}`}
        ><Icon name="trash" />Delete</button
      >
    {/snippet}
  </SelectionPanel>
{:else if selectedItem}
  {@const { p, z } = selectedItem}
  <SelectionPanel
    glyph={toolGlyph.kind}
    tone={toolGlyph.tone}
    page={p}
    item={segmentation ? "start" : boxName}
    onstep={(dir) =>
      segmentation ? sel.stepToDivision(dir) : sel.stepSelection(dir)}
    canStep={(dir) =>
      segmentation
        ? !!(dir < 0 ? sel.prevDivision : sel.nextDivision)
        : dir < 0
          ? sel.hasPrev
          : sel.hasNext}
    keys={["A", "D"]}
    actions={canEdit && !locked ? editActions : undefined}
    oncomment={selectedLabel && oncompose ? () => oncompose() : undefined}
    commentTitle={`Comment on measure ${selectedLabel}`}
    {ondeselect}
    deselectTitle={`Deselect the ${boxName}`}
  >
    {#snippet name()}
      {#if tool === "measures" && canEdit && !locked}
        <label class="selnumlabel">Measure {@render numberInput(p, z)}</label>
      {:else}
        {itemName(pages, tool, p, z)}
      {/if}
    {/snippet}
    {#snippet details()}
      {#if segmentation}
        <SegmentDetails corrector={c} {p} {z} />
      {:else if tool === "measures"}
        <MeasureDetails
          {model}
          {p}
          {z}
          {canEdit}
          breaks={!repeats}
          marks={repeats}
        />
      {/if}
    {/snippet}
  </SelectionPanel>
{:else if c.steps.step4}
  {@const { shownNamed, marked, naming4 } = c.instruments}
  <!-- The instruments step selects no boxes: what to do in one sentence; the
       help (?) has the rules. -->
  <div class="namehelp">
    <p>
      {#if canEdit && !shownNamed.fixed}
        Enter the instrument of each staff of the first system as it is printed.
      {:else if canEdit}
        Check the instrument and the parts of each staff in the other systems.
      {:else}
        The help (?) explains the warnings and the rules for names.
      {/if}
    </p>
    {#if canEdit && shownNamed.fixed && marked}
      <div class="marked">
        <span
          >{marked}
          {marked === 1
            ? "name with a warning was"
            : "names with a warning were"} not read from the page</span
        >
        <button
          type="button"
          class="btn btn-small"
          onclick={() =>
            keepFocus(naming4.confirmAll, () =>
              document.querySelector<HTMLElement>(".naming .field-row .name"),
            )}
          title="Take the warnings away once every name marked with one was checked. Undo brings them back."
          >All names are right</button
        >
      </div>
    {/if}
  </div>
{:else}
  <p class="selnone">
    {#if segmentation}
      {coarse ? "Tap" : "Click"}
      {canEdit
        ? "the first measure of a movement or section"
        : "a measure to see its movement and section"}.
      {#if canEdit && model.outline.segments.length === 1}
        One movement without sections: submit as it is.
      {/if}
    {:else if repeats}
      {coarse ? "Tap" : "Click"} a measure{several ? " of this segment" : ""} to {canEdit
        ? "set"
        : "see"} its barlines, repeats, ending and signs.
    {:else if coarse && canEdit && ed.pickMode}
      Tap boxes to select them.
    {:else if coarse && canEdit && !ed.drawMode}
      <!-- One inline run: the flex .selnone drops the spaces around a
           bare icon. -->
      <span
        >Tap a box twice, or turn on Draw <Icon name="touch-box" size={16} />,
        to edit it.</span
      >
    {:else}
      {coarse ? "Tap" : "Click"} a box {canEdit
        ? "to correct it, or drag on the page to draw a new one"
        : "on the page to select it"}.
    {/if}
  </p>
{/if}

<style>
  /* "Measure" and the number field read as the heading's one name. */
  .selnumlabel {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .namehelp {
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--ink-soft);
  }
  .namehelp p {
    margin: 0;
  }
  .marked {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 10px;
  }
  .marked .btn {
    flex: none;
  }
</style>
