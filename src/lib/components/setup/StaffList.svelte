<!--
  The score definition editor's staves, step 1: the heading, in the docked sheet
  with "Add staff" and staying at its top while the list is scrolled (beside the
  pages the button stands in the panel's footer), and a row per staff with its
  handle and number, the instrument, the eye that hides it in the preview, the
  clef and the transposition or the line count. The staves of a grand staff (a
  brace of one instrument) stand in one box with a brace before them. In a piece
  with an uploaded encoding each row also says which staff of it its music comes
  from.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import GlyphSelect from "$lib/components/GlyphSelect.svelte";
  import MusicGlyph from "$lib/components/MusicGlyph.svelte";
  import StepGlyph from "$lib/components/StepGlyph.svelte";
  import StaffPitchSelects from "$lib/components/StaffPitchSelects.svelte";
  import StaffCustomPitch from "$lib/components/StaffCustomPitch.svelte";
  import { keepFocus } from "$lib/keep-focus.ts";
  import { MAX_STAVES } from "$lib/setup/score-def.ts";
  import AddStaff from "./AddStaff.svelte";
  import StaffEye from "./StaffEye.svelte";
  import type { EncodingStaves } from "$lib/setup/encoding-staves.svelte.ts";
  import type { SetupModel } from "$lib/setup/setup-model.svelte.ts";
  import type { SetupPreview } from "$lib/setup/setup-preview.svelte.ts";
  import type { StaffListEditor } from "$lib/setup/staff-list.svelte.ts";
  import {
    CLEF_OPTIONS,
    COMMON_CLEFS,
    clefGlyph,
    clefOption,
    clefText,
    linesChoices,
    transposes,
    unpitched,
  } from "$lib/staff-edit.ts";

  let {
    model,
    editor,
    preview,
    canEdit,
    stavesFixed,
    docked,
    encoding = null,
  }: {
    model: SetupModel;
    editor: StaffListEditor;
    /** The pointed staff, coloured in the preview. */
    preview: SetupPreview;
    canEdit: boolean;
    /** Whether the piece's staves are fixed (FacsimileTaskData.stavesFixed). */
    stavesFixed: boolean | undefined;
    /** Whether the panel is docked below the score as a sheet. */
    docked: boolean;
    /** The staves of the piece's uploaded encoding; null without one. */
    encoding?: EncodingStaves | null;
  } = $props();

  const reorder = $derived(editor.reorder);
  const pitch = $derived(model.pitch);
  // The grand staves: the braces of one instrument that fit the staves.
  const grands = $derived(
    model.groups.filter(
      (g) =>
        g.symbol === "brace" &&
        g.oneInstrument &&
        g.start >= 1 &&
        g.start < g.end &&
        g.end <= model.staves.length,
    ),
  );

  // Enter in the last name adds the next staff.
  function addNext(name: HTMLElement, i: number) {
    const { length } = model.staves;
    if (stavesFixed || i < length - 1 || length >= MAX_STAVES) return;
    // The name is a step of its own in the undo history.
    name.blur();
    void editor.addToEdit();
  }
</script>

<div class="staffhead" class:docked>
  <p class="setup-grouphead">Staves</p>
  {#if docked && canEdit}
    <AddStaff
      count={model.staves.length}
      {editor}
      {stavesFixed}
      encoded={!!encoding}
    />
  {/if}
</div>
<ol class="staves" class:braced={grands.length > 0} bind:this={editor.list}>
  {#each model.staves as staff, i (i)}
    <li
      class="staffrow"
      class:gfirst={grands.some((g) => g.start === i + 1)}
      class:afterg={grands.some((g) => g.end === i)}
      style:grid-row={i + 1}
      class:transposing={!unpitched(staff) && transposes(staff)}
      class:pointed={preview.pointedStaff === i}
      class:dragged={reorder.dragging === i && reorder.picked < 0}
      class:picked={reorder.picked === i}
      {...preview.pointAt(i)}
      {@attach preview.rowOf(i)}
    >
      {#if canEdit && model.staves.length > 1 && !stavesFixed}
        <button
          type="button"
          class="grip staffgrip"
          class:target={reorder.picked >= 0 && reorder.picked !== i}
          style:grid-row="2 / span {pitch.value(staff) === 'other' &&
          !unpitched(staff)
            ? 2
            : 1}"
          aria-label={`Staff ${i + 1}: move`}
          aria-pressed={reorder.picked === i}
          title={editor.handleTitle(i)}
          onpointerdown={(e) => reorder.down(i, e)}
          onpointermove={(e) => reorder.pointerMove(e)}
          onpointerup={() => reorder.up()}
          onpointercancel={() => reorder.up()}
          onclick={() => reorder.click(i)}
          onkeydown={(e) => reorder.key(i, e)}
        >
          <Icon name="grip" />
        </button>
      {/if}
      <span class="setup-staffno staffno">{i + 1}</span>
      <div class="staffline">
        <input
          class="ctl grow"
          type="text"
          bind:value={staff.label}
          oninput={() => pitch.fillFromLabel(staff)}
          onkeydown={(e) => {
            // In Safari the Enter that confirms composed text comes after the
            // composition, with the key code of one.
            if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229)
              addNext(e.currentTarget, i);
          }}
          placeholder="Instrument"
          aria-label={`Staff ${i + 1}: instrument`}
          title="The instrument or voice name printed in front of this staff. Leave empty for none. A name with a pitch, like Clarinetto in B, sets the transposition."
        />
        <StaffEye {model} {i} />
        {#if canEdit}
          <button
            type="button"
            class="btn btn-icon btn-small btn-danger"
            onclick={() =>
              keepFocus(() => editor.removeStaff(i), editor.lastName)}
            disabled={model.staves.length <= 1 || stavesFixed}
            aria-label={`Remove staff ${i + 1}`}
            title={stavesFixed
              ? "The staves come from the staff naming. They cannot be added or removed here."
              : encoding && staff.source
                ? "Leave this staff out; it stays under Not used"
                : "Remove this staff"}><Icon name="trash" /></button
          >
        {/if}
      </div>
      <div class="staffline">
        <GlyphSelect
          class="ctl clef"
          options={clefOption(staff)
            ? CLEF_OPTIONS
            : [
                {
                  value: "",
                  label: clefText(staff),
                  glyph: clefGlyph(staff),
                },
                ...CLEF_OPTIONS,
              ]}
          top={COMMON_CLEFS}
          value={clefOption(staff)?.value ?? ""}
          onchange={(v) => model.setClef(staff, v)}
          label={`Staff ${i + 1}: clef`}
          title="The clef this staff opens with."
        />
        {#if unpitched(staff) && staff.notationType !== "tab.lute.german"}
          <select
            class="ctl lines"
            value={String(staff.lines)}
            onchange={(e) => {
              staff.lines = Number((e.target as HTMLSelectElement).value);
              // Keep the clef on the staff: centred on the lines
              // it actually has.
              staff.clefLine = Math.ceil(staff.lines / 2);
            }}
            aria-label={`Staff ${i + 1}: lines`}
            title="How many lines the staff has — one per string for a tablature, up to five for percussion."
          >
            {#each linesChoices(staff) as count (count)}
              <option value={String(count)}
                >{count} line{count === 1 ? "" : "s"}</option
              >
            {/each}
          </select>
        {:else if !unpitched(staff)}
          <StaffPitchSelects
            editor={pitch}
            {staff}
            scoreKey={model.keysig}
            name={`Staff ${i + 1}`}
          />
        {/if}
      </div>
      {#if pitch.value(staff) === "other" && !unpitched(staff)}
        <div class="staffline custom">
          <StaffCustomPitch editor={pitch} {staff} name={`Staff ${i + 1}`} />
        </div>
      {/if}
      {#if encoding}
        <span class="staffsource" class:none={!staff.source}
          >{#if staff.source}<StepGlyph kind="staff" size={14} />{/if}
          {encoding.sourceText(staff)}</span
        >
      {/if}
    </li>
  {/each}
  {#each grands as g (g)}
    <li
      class="grandbox"
      style:grid-row="{g.start} / {g.end + 1}"
      aria-hidden="true"
    >
      <span
        class="gbrace"
        title="A grand staff: these staves belong to one instrument."
        ><MusicGlyph name="brace" stretch /></span
      >
    </li>
  {/each}
</ol>

<style>
  .staffhead {
    padding-inline: 8px;
  }
  /* In the sheet it stays at the top of the view as long as a row is in it, over
     the rows and below the panel's footer. */
  .staffhead.docked {
    position: sticky;
    top: var(--spmode-h, 0px);
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 32px;
    margin: -8px -8px 0;
    padding: 4px 16px;
    background: var(--band);
  }
  .staffhead .setup-grouphead {
    margin: 0;
  }
  .staves {
    isolation: isolate;
    list-style: none;
    margin: 0 0 12px;
    padding: 0;
    display: grid;
    grid-template-columns: 0 minmax(0, 1fr);
  }
  /* With a grand staff, a column before the rows holds its brace. */
  .staves.braced {
    grid-template-columns: 16px minmax(0, 1fr);
  }
  /* A grand staff's box around the rows of its staves, drawn over them, with
     the brace in the column before them. Only the brace takes the pointer. */
  .grandbox {
    grid-column: 1 / -1;
    z-index: 1;
    display: flex;
    border: 1px solid var(--line-strong);
    border-radius: 8px;
    pointer-events: none;
  }
  .gbrace {
    width: 8px;
    margin: 8px 0 8px 5px;
    color: var(--ink-grand);
    pointer-events: auto;
  }
  /* A staff, as a row under a hairline: its number beside the instrument
     with the row's buttons, the clef, transposition and key below it, and
     the pitch fields of an unlisted transposition below that. */
  .staffrow {
    display: grid;
    grid-template-columns: 14px minmax(0, 1fr);
    column-gap: 6px;
    row-gap: 6px;
    grid-column: 2;
    padding: 10px 2px 10px 6px;
    border-radius: 8px;
  }
  .staffrow + .staffrow {
    border-top: 1px solid var(--line);
    border-radius: 0;
  }
  /* The box's own border stands for the hairline at its top and below it. */
  .staffrow.gfirst,
  .staffrow.afterg {
    border-top-color: transparent;
  }
  .staffrow > .staffno {
    grid-column: 1;
    grid-row: 1;
    align-self: center;
    width: auto;
    text-align: center;
  }
  .staffrow > .staffline {
    grid-column: 2;
  }
  .staffrow > .staffline + .staffline {
    gap: 4px;
  }
  /* A transposing instrument's staff, in a tint of its own; the dragged
     row's fill (.dragged) takes its place. */
  .staffrow.transposing:not(.dragged) {
    background: var(--pre-wash);
  }
  .staffrow.pointed {
    background: var(--accent-tint-strong);
  }
  /* The grab bar: a pill of dots under the staff's number, centred on the
     lines below the first (its row span is set per staff), with a press
     area of 24 by 40px around it. */
  .staffgrip {
    grid-column: 1;
    justify-self: center;
    align-self: center;
  }
  .staffrow.picked {
    background: var(--accent-tint-strong);
    outline: 1.5px solid var(--accent);
  }
  .staffline {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .staffline > :global(.ctl),
  .staffline > :global(.gsel) {
    flex: 1 1 0;
    min-width: 0;
  }
  .staffline > :global(.gsel.clef) {
    flex: 0 1 96px;
  }
  .staffline > :global(.ctl.key) {
    flex: 0 0 68px;
  }
  .staffline.custom > :global(.ctl:first-child) {
    flex: 0 0 72px;
  }
  /* Docked (SetupForm's .setup.docked), the controls are 32px high and the
     text is larger: the transposition takes its own line below the clef and
     key. */
  :global(.setup.docked) .ctl {
    min-height: 32px;
  }
  /* Clear of the heading over the rows. */
  :global(.setup.docked) .staffrow {
    scroll-margin-top: 40px;
  }
  :global(.setup.docked) .staffline + .staffline {
    flex-wrap: wrap;
  }
  :global(.setup.docked) .staffline > :global(.gsel.clef) {
    flex: 1 1 0;
  }
  :global(.setup.docked) .staffline > :global(.ctl.key) {
    flex: 1 1 0;
  }
  :global(.setup.docked) .staffline > :global(.ctl.trans) {
    order: 1;
    flex-basis: 100%;
  }
  .staffsource {
    grid-column: 2;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--ink-soft);
  }
  .staffline > .ctl.lines {
    flex: 0 0 96px;
  }
</style>
