<!--
  The work area of the score definition edited in the score: the page toolbar
  over the pages of the movement, with its changes above their measures, and
  beside them the score. A measure selected on the page stands in the score,
  where its key and time signature are set. A narrow tool column shows the page
  until a measure is selected, then both, or the score alone.
-->
<script lang="ts">
  import type { ComponentProps } from "svelte";
  import PaneDivider from "$lib/components/PaneDivider.svelte";
  import ZoneDesk from "$lib/components/zones/ZoneDesk.svelte";
  import ZoneToolbar from "$lib/components/zones/ZoneToolbar.svelte";
  import type { ScoreEditor, Shown } from "$lib/setup/score-editor.svelte.ts";
  import { scoreHelp } from "$lib/setup/setup-help.ts";
  import { setupPanes } from "$lib/setup/setup-preview.svelte.ts";
  import ScoreChoices from "./ScoreChoices.svelte";
  import ScoreSheet from "./ScoreSheet.svelte";

  let {
    editor,
    canEdit,
    stavesFixed,
    docked,
    toolbar,
    onrequest,
  }: {
    editor: ScoreEditor;
    canEdit: boolean;
    /** The staves come from the staff naming. */
    stavesFixed: boolean;
    /** The panel is docked as a sheet below the pages. */
    docked: boolean;
    /** The page toolbar, given whether it is one row at touch size. */
    toolbar: ComponentProps<typeof ZoneToolbar>["bar"];
    /** Asks for a change of what is open in the score; absent for all but a
        reviewer. */
    onrequest?: () => void;
  } = $props();

  const { setup, surface, defs, changes, walk } = $derived(editor);
  const { preview } = $derived(setup);
  const pages = $derived(changes.pages);
  const narrow = $derived(pages.view.narrow);
  const shown = $derived(editor.shown);
  const names = $derived(editor.names);
  const SHOWN: [Shown, string, string][] = [
    ["page", "Page", "Show the page alone"],
    ["both", "Both", "Show a measure of the page beside the score"],
    ["score", "Score", "Show the score alone, with the names of the staves"],
  ];
  let panes = $state<HTMLDivElement>();
  // The first click of a double click selects a measure and enlarges the page;
  // the second would land on what lies there then.
  const DOUBLE = { ms: 500, px: 6 };
  let last = { time: -Infinity, x: 0, y: 0 };
  function dropSecondClick(e: MouseEvent) {
    const { time, x, y } = last;
    last = { time: e.timeStamp, x: e.clientX, y: e.clientY };
    if (
      e.timeStamp - time < DOUBLE.ms &&
      Math.hypot(e.clientX - x, e.clientY - y) < DOUBLE.px
    )
      e.stopPropagation();
  }
  /** The name of the section that starts at a measure. */
  const sectionAt = (measure: number) =>
    defs.segments.find((s) => s.from === measure && s.kind === "section")
      ?.label ?? "";
</script>

<div class="area">
  <ZoneToolbar
    corrector={pages}
    bar={toolbar}
    help={scoreHelp({ canEdit, coarse: pages.coarse, stavesFixed })}
  />
  {#if narrow}
    <div class="seg shownseg" role="group" aria-label="Shown">
      {#each SHOWN as [what, label, title] (what)}
        <button
          type="button"
          class:on={shown === what}
          aria-pressed={shown === what}
          {title}
          onclick={() => editor.show(what)}>{label}</button
        >
      {/each}
    </div>
  {/if}
  <div class="stage">
    <div
      class="panes"
      bind:this={panes}
      style:transform={surface.lift ? `translateY(-${surface.lift}px)` : null}
    >
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
      <section
        class="pagecol"
        class:off={shown === "score"}
        onclickcapture={dropSecondClick}
        style:flex-basis={shown === "page"
          ? "100%"
          : docked
            ? "50%"
            : `${setupPanes.source * 100}%`}
        aria-label="Source"
        bind:clientWidth={preview.facsW}
        bind:clientHeight={preview.facsH}
      >
        <ZoneDesk corrector={pages} changeText={changes.text} />
      </section>
      {#if !docked && shown === "both"}
        <PaneDivider
          label="Resize the pages and the score"
          bind:value={setupPanes.source}
          min={0.2}
          max={0.8}
          step={0.05}
          fraction
          at={(e) => {
            const box = panes!.getBoundingClientRect();
            return (e.clientX - box.left) / box.width;
          }}
        />
      {/if}
      <ScoreSheet
        editor={setup}
        {surface}
        {defs}
        encoding={editor.encoding}
        {canEdit}
        {sectionAt}
        pages={pages.view.desk}
        zoom={changes.gesture}
        onmeasure={(place) => void walk.select(place)}
        sheet={docked}
        {names}
        touch={pages.coarse}
        off={shown === "page"}
      />
    </div>
  </div>
</div>
<ScoreChoices
  {surface}
  model={setup.model}
  {defs}
  encoding={editor.encoding}
  {canEdit}
  sheet={docked}
  {names}
  onmeasure={(place) => void walk.select(place)}
  {onrequest}
/>

<style>
  .area {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 12px 16px;
    box-sizing: border-box;
    container-type: inline-size;
  }
  /* What is lifted above the sheet of the choices goes out of view here. */
  .stage {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    margin-top: 8px;
    overflow: clip;
  }
  .panes {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .shownseg {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    flex: none;
    margin-top: 8px;
  }
  .shownseg > button {
    justify-content: center;
    min-height: 32px;
  }
  /* Out of view the pages keep their layout and their place. */
  .pagecol.off {
    position: absolute;
    inset: 0;
    visibility: hidden;
  }
  .pagecol {
    flex-grow: 0;
    flex-shrink: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    container-type: inline-size;
  }
  /* The pages start level with the headings of the score. */
  .pagecol > :global(.desk) {
    padding-top: 0;
  }
  @media (orientation: portrait) and (max-width: 1100px) {
    .area {
      padding: 8px;
    }
    .shownseg {
      margin-top: 0;
    }
    .panes {
      gap: 8px;
    }
  }
</style>
