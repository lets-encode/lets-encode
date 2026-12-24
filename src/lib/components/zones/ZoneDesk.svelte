<!--
  The measure correction's desk, the only scrolling region: the pages in
  rows of one or two, each with its heading over its sheet, or in the
  instruments step the name fields beside the staves. A pinch or a
  Ctrl/Cmd+scroll zooms the pages.
-->
<script lang="ts">
  import type { ComponentProps } from "svelte";
  import Notice from "$lib/components/Notice.svelte";
  import InstrumentNaming from "$lib/components/InstrumentNaming.svelte";
  import { zoomGestures } from "$lib/zoom-gestures.ts";
  import type { Layer } from "$lib/zones/edit-pages.ts";
  import type { ZoneEditor, ZonePages } from "$lib/zones/zone-pages.svelte.ts";
  import {
    ZOOM_MAX,
    ZOOM_MIN,
    type PageView,
  } from "$lib/zones/page-view.svelte.ts";
  import type { BoxSelection } from "$lib/zones/box-selection.svelte.ts";
  import type { InstrumentStep } from "$lib/zones/instrument-step.svelte.ts";
  import ZonePageCanvas from "./ZonePageCanvas.svelte";

  let {
    editor: ed,
    model,
    view,
    sel,
    instruments,
    tool,
    step4,
    canEdit,
    coarse,
    locked = false,
    segmentation = false,
    marks = true,
    changeText = null,
    measuresBehind = false,
    picked = null,
    onpick,
  }: {
    editor: ZoneEditor;
    model: ZonePages;
    view: PageView;
    sel: BoxSelection;
    instruments: InstrumentStep;
    /** The layer the pointer edits. */
    tool: Layer;
    /** The instruments step is in view. */
    step4: boolean;
    canEdit: boolean;
    /** A touch screen. */
    coarse: boolean;
    /** Measures are selected, not edited (ZonePageCanvas). */
    locked?: boolean;
    /** The segmentation. */
    segmentation?: boolean;
    /** The repeats, endings and signs are drawn. */
    marks?: boolean;
    /** The changes of key or time signature drawn (ZonePageCanvas). */
    changeText?: ComponentProps<typeof ZonePageCanvas>["changeText"];
    /** The measure boxes are drawn behind the staff and grand-staff boxes. */
    measuresBehind?: boolean;
    /** The staff picked beside the names, and its choice (InstrumentNaming). */
    picked?: ComponentProps<typeof InstrumentNaming>["picked"];
    onpick?: ComponentProps<typeof InstrumentNaming>["onpick"];
  } = $props();

  const pages = $derived(model.pages);
</script>

<div
  class="desk"
  bind:this={view.desk}
  bind:clientWidth={view.deskW}
  bind:clientHeight={view.deskH}
  onscroll={view.deskScrollEvent}
  {@attach zoomGestures({
    get: () => (step4 ? view.step4Zoom : view.zoom),
    set: (z) => {
      if (step4) {
        view.step4Zoom = Math.min(ZOOM_MAX, Math.max(1, z));
        view.step4Fit = null;
        return;
      }
      view.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
      view.fit = null;
    },
    onpinchstart: () => ed.hold(),
  })}
>
  {#if step4}
    <InstrumentNaming
      whole={view.step4Pages}
      zoom={view.step4Zoom}
      pages={instruments.namingModels}
      urls={pages.map((pg) => (pg.failed ? "" : pg.url))}
      named={instruments.shownNamed}
      {canEdit}
      {picked}
      {onpick}
      ondefine={instruments.naming4.define}
      onassign={instruments.naming4.assign}
      onconfirm={instruments.naming4.confirm}
      onabbr={instruments.naming4.abbr}
      ongroups={instruments.naming4.groups}
      onmerge={instruments.naming4.merge}
    />
  {/if}
  <div
    class="pages"
    style:display={step4 ? "none" : undefined}
    class:double={view.shownView === "double"}
    style={`--zoom:${view.zoom}; --stroke-scale:${view.damp}`}
  >
    {#each view.spreads as sp, r (r)}
      <div class="row" bind:this={view.rowEls[r]}>
        {#if sp.lonelySide === "right"}<div class="page-spacer"></div>{/if}
        {#each sp.pages as p (p)}
          {@const pg = pages[p]}
          <div class="page">
            <p class="page-label pagecap">Page {p + 1} · Facsimile</p>
            {#if pg.failed}
              <Notice
                tone="err"
                title={`The facsimile of page ${p + 1} could not be loaded`}
                detail="The zones are shown without their reference image."
              />
            {/if}
            <ZonePageCanvas
              {p}
              {pg}
              editor={ed}
              {model}
              {view}
              {sel}
              {tool}
              {canEdit}
              {coarse}
              {locked}
              {segmentation}
              {marks}
              {changeText}
              {measuresBehind}
            />
          </div>
        {/each}
        {#if sp.lonelySide === "left"}<div class="page-spacer"></div>{/if}
      </div>
    {/each}
  </div>
</div>

<style>
  /* The scroll position is kept by page (see `anchor`), not by the browser. */
  .desk {
    flex: 1;
    min-height: 0;
    overflow: auto;
    overflow-anchor: none;
    /* A pinch zooms the pages (zoomGestures), not the window. */
    touch-action: pan-x pan-y;
    padding: 16px 24px;
    box-sizing: border-box;
  }
  /* A narrow tool column gives the page most of its width. */
  @container (max-width: 559px) {
    .desk {
      padding-inline: 8px;
    }
  }
  .pages {
    min-width: 0;
  }
  /* A row's width is the zoom level: above 100% every row overflows the desk
     by the same amount, so the one desk scrollbar moves all pages together.
     Centred, so zoomed out the pages stay in the middle of the desk. */
  .row {
    width: calc(100% * var(--zoom, 1));
    margin-inline: auto;
  }
  /* Two-up view: the spread's pages (and any empty-half spacer) share the
     row, a few pixels apart at the spine, so they meet in the middle. */
  .pages.double .row {
    display: flex;
    align-items: flex-start;
    gap: 4px;
  }
  .pages.double .page,
  .page-spacer {
    flex: 1 1 0;
    min-width: 0;
  }

  .page {
    margin-bottom: 1.5rem;
  }
  .pagecap {
    margin-bottom: 4px;
  }
</style>
