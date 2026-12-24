<!--
  The campaign's page images, filling the material pane beside the metadata
  step so the organiser can read the source while describing it. This view is
  for reference: nothing here edits the pages, and the zoom is its only
  control.

  The images are the pages the pages step prepared, as object URLs. Using the prepared
  pages rather than the raw upload also covers PDFs and IIIF canvases, whose
  page images exist nowhere else in the browser. The URLs are revoked when the
  panel goes away.

  Pages always sit on paper-light ground: a scanned score is ink on paper, and
  tinting it to match a dark UI would misrepresent the source.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import type { PageImage } from "$lib/prepare-images.ts";
  import ViewerToolbar from "./ViewerToolbar.svelte";
  import ZoomLevel from "./ZoomLevel.svelte";
  import { imageUrls, ViewerZoom } from "$lib/wizard-viewer.svelte.ts";

  // `toolbar` renders extra controls before the zoom.
  let { pages, toolbar }: { pages: PageImage[]; toolbar?: Snippet } = $props();

  // Two pages per row at the pane's width to begin with; one on a phone.
  const perRow = $derived(
    window.innerWidth < 600 ? 1 : Math.min(2, pages.length),
  );
  // Each image's own size, for the page fit.
  let natW = $state<number[]>([]);
  let natH = $state<number[]>([]);
  const zoom = new ViewerZoom(
    "width",
    () => perRow,
    () => natW.map((w, i) => (natH[i] ?? 0) / (w || 1)),
  );

  const urlOf = imageUrls();
</script>

{#if pages.length}
  <div class="material-card">
    <ViewerToolbar>
      <span class="toolbar-name" title="The pages kept in the step “Pages”"
        >{pages.length} page{pages.length === 1 ? "" : "s"}</span
      >
      {#snippet end()}
        {@render toolbar?.()}
        <ZoomLevel
          bind:value={zoom.value}
          bind:fit={zoom.fit}
          fitPage={zoom.fitPage}
        />
      {/snippet}
    </ViewerToolbar>
    <div
      class="material-body"
      bind:clientWidth={zoom.bodyW}
      bind:clientHeight={zoom.bodyH}
      {@attach zoom.gestures()}
    >
      <div
        class="material-grid"
        style="--per-row: {perRow}; width: {zoom.value}%"
      >
        {#each pages.map((page) => urlOf(page.blob)) as url, i (url)}
          <figure>
            <figcaption class="page-label">Page {i + 1} · Facsimile</figcaption>
            <img
              class="sheet"
              src={url}
              alt="Page {i + 1}"
              bind:naturalWidth={natW[i]}
              bind:naturalHeight={natH[i]}
            />
          </figure>
        {/each}
      </div>
    </div>
  </div>
{/if}

<style>
  figure {
    min-width: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  img {
    display: block;
    width: 100%;
    height: auto;
    box-sizing: border-box;
    box-shadow: var(--shadow-paper);
  }
</style>
