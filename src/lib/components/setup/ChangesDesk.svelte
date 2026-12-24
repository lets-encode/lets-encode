<!--
  The work area of the score definition's part "Changes": the page toolbar over
  the pages of the open segment, with its changes above their measures, and
  beside them the preview of the staves with the key and time signature in force
  at the shown measure. On a phone the toolbar is in the sheet, and the preview
  is shown while a change is selected.
-->
<script lang="ts">
  import PaneDivider from "$lib/components/PaneDivider.svelte";
  import ZoneDesk from "$lib/components/zones/ZoneDesk.svelte";
  import ZoneToolbar from "$lib/components/zones/ZoneToolbar.svelte";
  import type { ChangesView } from "$lib/setup/changes-view.svelte.ts";
  import { setupPanes } from "$lib/setup/setup-preview.svelte.ts";
  import type { SetupEditor } from "$lib/setup/setup-editor.svelte.ts";
  import type { ComponentProps } from "svelte";
  import SetupPreviewPane from "./SetupPreviewPane.svelte";

  let {
    changes,
    editor,
    canEdit,
    docked,
    lit,
    empty,
    groupsValid,
    movementValid,
    onshowall,
    toolbar,
  }: {
    changes: ChangesView;
    editor: SetupEditor;
    canEdit: boolean;
    /** The panel is docked as a sheet below the pages. */
    docked: boolean;
    /** The coloured staves (SetupPreviewPane). */
    lit: { start: number; end: number } | null;
    /** The staves without music (SetupPreviewPane). */
    empty: number[];
    /** The movement's groups and its own time signature can be drawn. */
    groupsValid: boolean;
    movementValid: boolean;
    /** Shows the staves hidden in the preview again. */
    onshowall: () => void;
    /** The page toolbar, given whether it is one row at touch size. */
    toolbar: ComponentProps<typeof ZoneToolbar>["bar"];
  } = $props();

  const { preview } = $derived(editor);
  const pages = $derived(changes.pages);
  const { sel, view } = $derived(pages);
  let desk = $state<HTMLDivElement>();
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
  // The preview draws no time signature without a whole number of beats.
  const meterValid = $derived(
    movementValid &&
      (!changes.change ||
        changes.change.after.meterSym !== "" ||
        /^[1-9]\d*$/.test(changes.change.after.meterCount.trim())),
  );
</script>

<div class="area">
  <ZoneToolbar
    {view}
    bar={toolbar}
    step4={false}
    {canEdit}
    coarse={pages.coarse}
    boxName={pages.boxName}
    omr={false}
    changes
    bind:helpOpen={pages.helpOpen}
    bind:viewOpen={pages.viewOpen}
  />
  <div class="desk" bind:this={desk}>
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <section
      class="pagecol"
      onclickcapture={dropSecondClick}
      style:flex-basis={changes.beside
        ? docked
          ? "50%"
          : `${setupPanes.source * 100}%`
        : "100%"}
      aria-label="Source"
      bind:clientWidth={preview.facsW}
      bind:clientHeight={preview.facsH}
    >
      <ZoneDesk
        editor={pages.ed}
        model={pages.model}
        {view}
        {sel}
        instruments={pages.instruments}
        tool={pages.steps.tool}
        step4={false}
        {canEdit}
        coarse={pages.coarse}
        locked
        marks={false}
        changeText={changes.text}
      />
    </section>
    {#if changes.beside}
      {#if !docked}
        <PaneDivider
          label="Resize the pages and the preview"
          bind:value={setupPanes.source}
          min={0.2}
          max={0.8}
          step={0.05}
          fraction
          at={(e) => {
            const box = desk!.getBoundingClientRect();
            return (e.clientX - box.left) / box.width;
          }}
        />
      {/if}
      <SetupPreviewPane
        {preview}
        {meterValid}
        {groupsValid}
        markable={false}
        picking={false}
        pickable={editor.pickable}
        {lit}
        onpointerdown={() => {}}
        onpointermove={() => {}}
        onclick={editor.sheetClick}
        ondblclick={editor.sheetDblClick}
        label={changes.at ? `Preview · measure ${changes.at.label}` : "Preview"}
        {empty}
        {onshowall}
        pages={view.desk}
        zoom={changes.gesture}
      />
    {/if}
  </div>
</div>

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
  .desk {
    flex: 1;
    min-height: 0;
    display: flex;
    padding-top: 8px;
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
  /* The pages start level with the preview's label. */
  .pagecol > :global(.desk) {
    padding-top: 0;
  }
  @media (orientation: portrait) and (max-width: 1100px) {
    .area {
      padding: 8px;
    }
    .desk {
      gap: 8px;
      padding-top: 0;
    }
  }
</style>
