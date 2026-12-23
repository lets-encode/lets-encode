<!--
  The score definition editor's source side: the first measure's page (or that
  of the measure the selected definition starts at), framed on the measure and
  the names in front of its system, the measure outlined, or a comment anchor's
  page whole until a fit brings the measure back; then the divider that moves
  the boundary to the preview, each side keeping at least a fifth of the work
  area's width. The zoom is the preview's (SetupPreview).
-->
<script lang="ts">
  import FacsimileFrame from "$lib/components/FacsimileFrame.svelte";
  import PaneDivider from "$lib/components/PaneDivider.svelte";
  import type { PageModel } from "$lib/mei-facsimile.ts";
  import {
    setupPanes,
    type SetupPreview,
  } from "$lib/setup/setup-preview.svelte.ts";
  import type { FirstMeasure } from "$lib/setup/source-frame.ts";

  let {
    url,
    page,
    shownPage,
    firstMeasure,
    anchorPage,
    preview,
    desk,
    measureName = "first measure",
  }: {
    /** The shown page's image. */
    url: string;
    page: PageModel;
    /** The shown page's index. */
    shownPage: number;
    firstMeasure: FirstMeasure;
    /** The page a comment anchor shows whole; null while the first measure is shown. */
    anchorPage: number | null;
    /** The preview beside it, which holds the size of both. */
    preview: SetupPreview;
    /** The work area the divider divides. */
    desk: HTMLElement | undefined;
    /** The framed measure, as the label names it. */
    measureName?: string;
  } = $props();
</script>

<section
  class="facscol"
  style:flex-basis={`${setupPanes.source * 100}%`}
  aria-label="Source"
>
  <span class="page-label panelabel"
    >{anchorPage === null
      ? `Facsimile · ${measureName}`
      : `Page ${shownPage + 1} · Facsimile`}</span
  >
  <div
    class="facsbox"
    bind:clientWidth={preview.facsW}
    bind:clientHeight={preview.facsH}
  >
    <FacsimileFrame
      {url}
      width={page.width}
      height={page.height}
      frame={anchorPage === null
        ? (preview.sourceFrame ?? firstMeasure.frame)
        : { ulx: 0, uly: 0, lrx: page.width, lry: page.height }}
      mark={shownPage === firstMeasure.page ? firstMeasure.box : undefined}
      label={`Page ${shownPage + 1} of the source`}
      scale={preview.sourceScale}
      flush={preview.sourceFlush}
      refit={preview.refits}
      pin={anchorPage === null ? firstMeasure.pin : null}
      zoom={preview.gesture}
      bind:view={preview.sourceEl}
      bind:pageTop={preview.pageTop}
    />
  </div>
</section>
<PaneDivider
  label="Resize the source and the preview"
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

<style>
  .facscol {
    flex-grow: 0;
    flex-shrink: 0;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  /* The page lies on the inset ground of the score viewer's panes
     (ScorePreview.svelte), which shows where the view reaches past it. */
  .facsbox {
    flex: 1;
    min-height: 0;
    display: flex;
    border-radius: 10px;
    background: var(--bg-inset);
    box-shadow: var(--shadow-inset);
    overflow: hidden;
  }
</style>
