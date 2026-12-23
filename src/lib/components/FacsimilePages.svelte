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
  import { onDestroy, type Snippet } from "svelte";
  import type { PageImage } from "$lib/prepare-images.ts";
  import ViewerToolbar from "./ViewerToolbar.svelte";
  import ZoomLevel, {
    fitPageZoom,
    nearFit,
    ZOOM_MAX,
    ZOOM_MIN,
  } from "./ZoomLevel.svelte";
  import { zoomGestures } from "$lib/zoom-gestures.ts";

  // `toolbar` renders extra controls before the zoom.
  let { pages, toolbar }: { pages: PageImage[]; toolbar?: Snippet } = $props();

  // Two pages per row at the pane's width to begin with; one on a phone.
  const perRow = $derived(
    window.innerWidth < 600 ? 1 : Math.min(2, pages.length),
  );
  let zoom = $state(100);
  let fit = $state<"width" | "page" | null>("width");
  // The body's inner size and each image's own size, for the page fit.
  let bodyW = $state(0);
  let bodyH = $state(0);
  let natW = $state<number[]>([]);
  let natH = $state<number[]>([]);
  const fitPage = $derived(
    fitPageZoom(
      bodyW,
      bodyH,
      perRow,
      natW.map((w, i) => (natH[i] ?? 0) / (w || 1)),
    ),
  );

  // One object URL per page, cached so a re-render hands the same <img> the same
  // src. Revoking eagerly when the list changes would pull the URL out from
  // under an image that has not finished decoding, so they are all released
  // together when the panel is destroyed instead.
  const objectUrls = new Map<Blob, string>();
  const urls = $derived(
    pages.map((page) => {
      let url = objectUrls.get(page.blob);
      if (!url) {
        url = URL.createObjectURL(page.blob);
        objectUrls.set(page.blob, url);
      }
      return url;
    }),
  );
  onDestroy(() => {
    for (const url of objectUrls.values()) URL.revokeObjectURL(url);
    objectUrls.clear();
  });
</script>

{#if pages.length}
  <div class="material-card">
    <ViewerToolbar>
      <span class="toolbar-name" title="The pages kept in the step “Pages”"
        >{pages.length} page{pages.length === 1 ? "" : "s"}</span
      >
      {#snippet end()}
        {@render toolbar?.()}
        <ZoomLevel bind:value={zoom} bind:fit {fitPage} />
      {/snippet}
    </ViewerToolbar>
    <div
      class="material-body"
      bind:clientWidth={bodyW}
      bind:clientHeight={bodyH}
      {@attach zoomGestures({
        get: () => zoom,
        set: (z) => {
          zoom = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)));
          fit = null;
        },
        follow: true,
        onpinchend: () => (fit = nearFit(zoom, fitPage)),
      })}
    >
      <div class="material-grid" style="--per-row: {perRow}; width: {zoom}%">
        {#each urls as url, i (url)}
          <figure>
            <figcaption class="page-label">Page {i + 1} · Facsimile</figcaption>
            <img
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
    /* Scanned pages keep their own light ground in either theme. */
    background: var(--facsimile-paper);
    border: 1px solid var(--line-input);
    box-shadow: var(--shadow-paper);
  }
</style>
