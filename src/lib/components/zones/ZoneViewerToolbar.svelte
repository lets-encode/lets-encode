<!--
  The measure correction's page toolbar: above or below the pages, or at
  the top of the side panel docked as a sheet on a phone. One order at
  every width: the zoom, undo and redo, the view options; at the right end
  the paging and the help. Where the toolbar narrows, the view options
  fold into the ⋯ menu in their place; nothing else moves. In draw mode the
  toolbar takes the class "drawing". With the boxes locked (the
  segmentation, the repeats and endings) no box is drawn or moved:
  there are no draw and select toggles and no overlaps.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import { HANDLES } from "$lib/components/BoxHandles.svelte";
  import BoxModeToggles from "$lib/components/BoxModeToggles.svelte";
  import PageNav from "$lib/components/PageNav.svelte";
  import PageSpreadControls from "$lib/components/PageSpreadControls.svelte";
  import ViewerToolbar from "$lib/components/ViewerToolbar.svelte";
  import ZoomLevel from "$lib/components/ZoomLevel.svelte";
  import type { ZoneEditor } from "$lib/zones/zone-pages.svelte.ts";
  import { overlapTitle } from "$lib/zones/editor-help.ts";
  import type { PageView } from "$lib/zones/page-view.svelte.ts";

  let {
    narrow,
    editor: ed,
    view,
    total,
    canEdit,
    coarse,
    boxName,
    step4,
    locked = false,
    onundo = () => ed.undo(),
    onredo = () => ed.redo(),
    canUndo = ed.canUndo,
    canRedo = ed.canRedo,
    helpOpen = $bindable(),
    viewOpen = $bindable(),
  }: {
    /** The toolbar is one row at touch size (ViewerToolbar). */
    narrow: boolean;
    editor: ZoneEditor;
    view: PageView;
    /** How many pages the task has. */
    total: number;
    canEdit: boolean;
    /** A touch screen. */
    coarse: boolean;
    /** What one box of the active layer is called. */
    boxName: string;
    /** The instruments step is in view. */
    step4: boolean;
    /** The boxes are selected, not edited. */
    locked?: boolean;
    /** Undo and redo; the editor's own by default. */
    onundo?: () => void;
    onredo?: () => void;
    canUndo?: boolean;
    canRedo?: boolean;
    helpOpen: boolean;
    viewOpen: boolean;
  } = $props();

  // Draw mode on a touch screen, which the toolbar shows.
  const drawing = $derived(canEdit && coarse && ed.drawMode);
</script>

<ViewerToolbar
  class={drawing ? "drawing" : ""}
  {narrow}
  children={toolbarItems}
  end={toolbarEnd}
/>

{#snippet toolbarItems()}
  {@const layout = view.narrow && coarse ? "pinch" : "steps"}
  {#if step4}
    <!-- The pictures beside the names: no smaller than their fields. -->
    <ZoomLevel
      bind:value={
        () => Math.round(view.step4Zoom * 100),
        (v) => (view.step4Zoom = v / 100)
      }
      bind:fit={view.step4Fit}
      fitPage={view.narrow ? undefined : null}
      fitPageTitle="Not available beside the names"
      least={100}
      {layout}
    />
  {:else}<ZoomLevel
      bind:value={
        () => Math.round(view.zoom * 100), (v) => (view.zoom = v / 100)
      }
      bind:fit={view.fit}
      fitPage={view.narrow ? undefined : view.fitZoom() * 100}
      {layout}
      onfitpage={view.fitWholePage}
    />{/if}
  <span class="vline"></span>
  {#if canEdit}
    <button
      type="button"
      class="tbtn tbtn-icon"
      onclick={onundo}
      disabled={!canUndo}
      aria-label="Undo"
      title="Undo the last change (Ctrl/Cmd+Z)"><Icon name="undo" /></button
    >
    <button
      type="button"
      class="tbtn tbtn-icon"
      onclick={onredo}
      disabled={!canRedo}
      aria-label="Redo"
      title="Redo (Ctrl/Cmd+Shift+Z)"><Icon name="redo" /></button
    >
    {#if coarse && !locked}<BoxModeToggles editor={ed} noun={boxName} />{/if}
    <span class="vline"></span>
  {/if}
  {#if step4}
    <button
      type="button"
      class="tbtn tbtn-icon"
      class:on={view.step4Pages}
      aria-pressed={view.step4Pages}
      aria-label="Show the whole pages"
      title={view.step4Pages
        ? "Show only the beginning of each system"
        : "Show the whole pages beside the names"}
      onclick={() => view.showStep4Pages(!view.step4Pages)}
      ><Icon name="page-whole" size={16} /></button
    >
  {/if}
  {#if view.viewMenu && (view.inSheet || !step4)}
    <button
      type="button"
      class="tbtn tbtn-icon viewbtn"
      class:on={viewOpen}
      aria-label={view.inSheet ? "View options and help" : "View options"}
      aria-expanded={viewOpen}
      aria-controls="zone-view"
      onclick={() => {
        viewOpen = !viewOpen;
        helpOpen = false;
      }}><Icon name="more" size={18} /></button
    >
  {:else if !step4}
    {@render boxesButton()}
    {#if !locked}{@render overlapButton()}{/if}
    <PageSpreadControls
      view={view.view}
      firstOnRight={view.firstOnRight}
      onview={(v) => (view.view = v)}
      onfirstonright={(on) => (view.firstOnRight = on)}
      icons
      >{#if view.hasPartPages}{@render wholePageButton()}{/if}</PageSpreadControls
    >
  {/if}
  <span class="vh" role="status"
    >{ed.armed
      ? `The ${HANDLES.find((h) => h.edges === ed.armed?.edges)?.side} is picked up. ${coarse ? "Tap" : "Click"} where it should go.`
      : ed.corner
        ? `First corner set on page ${ed.corner.p + 1}. Click the opposite corner to draw the ${boxName}.`
        : ed.drawHint
          ? `Turn on Draw, or tap the ${boxName} twice, to select it.`
          : ""}</span
  >
{/snippet}

<!-- The toolbar's right end, next to the side panel. -->
{#snippet toolbarEnd()}
  {#if !step4}<PageNav
      label={view.spreadLabel}
      {total}
      compact
      title={view.pieceLabel}
      atStart={view.atTop}
      atEnd={view.atEnd}
      ongo={view.go}
    />{/if}
  {#if !view.inSheet}
    {#if !step4}<span class="vline"></span>{/if}
    <button
      type="button"
      class="tbtn tbtn-icon"
      class:on={helpOpen}
      aria-label="Editor help"
      aria-expanded={helpOpen}
      aria-controls="zone-help"
      onclick={() => {
        helpOpen = !helpOpen;
        viewOpen = false;
      }}><Icon name="help" size={18} /></button
    >
  {/if}
{/snippet}

{#snippet boxesButton()}
  <button
    type="button"
    class="tbtn tbtn-icon"
    class:on={view.showBoxes}
    aria-pressed={view.showBoxes}
    aria-label="Show the boxes"
    title="Show or hide the boxes on the page"
    onclick={view.toggleBoxes}><Icon name="eye" size={16} /></button
  >
{/snippet}

<!-- Shown where the piece covers only part of a page. -->
{#snippet wholePageButton()}
  <button
    type="button"
    class="tbtn tbtn-icon"
    class:on={view.wholePage}
    aria-pressed={view.wholePage}
    aria-label="Show the whole page"
    title="Show the whole page, not only the part this piece covers"
    onclick={() => (view.wholePage = !view.wholePage)}
    ><Icon name="page-whole" size={16} /></button
  >
{/snippet}

{#snippet overlapButton()}
  <button
    type="button"
    class="tbtn tbtn-icon"
    class:on={view.showOverlaps}
    aria-pressed={view.showOverlaps}
    disabled={!view.showBoxes}
    aria-label="Show overlaps"
    title={overlapTitle(boxName)}
    onclick={() => (view.showOverlaps = !view.showOverlaps)}
    ><Icon name="overlap" size={16} /></button
  >
{/snippet}
