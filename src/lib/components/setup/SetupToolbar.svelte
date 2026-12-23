<!--
  The toolbar of the score definition's parts "Staves" and "Groups", at the place
  and in the order of the page toolbar of "Changes" (ZoneViewerToolbar): the zoom
  of the source and the preview, and at the right end the measure shown. On a
  phone it is at the top of the sheet.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import ViewerToolbar from "$lib/components/ViewerToolbar.svelte";
  import ZoomLevel from "$lib/components/ZoomLevel.svelte";
  import type { SetupEditor } from "$lib/setup/setup-editor.svelte.ts";
  import { NARROW_TOOL } from "$lib/zones/page-view.svelte.ts";

  let {
    editor,
    coarse,
    docked = false,
    end,
  }: {
    editor: SetupEditor;
    /** A touch screen, where a pinch zooms. */
    coarse: boolean;
    /** At the top of the docked sheet. */
    docked?: boolean;
    /** The measure shown and its neighbours. */
    end?: Snippet;
  } = $props();

  const preview = $derived(editor.preview);
  let width = $state(0);
  const narrow = $derived(docked || (width > 0 && width < NARROW_TOOL));
</script>

<div class="tbar" class:docked bind:clientWidth={width}>
  <ViewerToolbar {narrow} {end}>
    <ZoomLevel
      bind:value={
        () => Math.round(preview.zoom * 100), (v) => (preview.zoom = v / 100)
      }
      bind:fit={
        () => (editor.anchorPage === null ? preview.fit : null),
        (fit) => (fit ? editor.refit(fit) : (preview.fit = null))
      }
      fitPage={preview.fitZoom * 100}
      most={Math.round(preview.mostZoom * 100)}
      layout={narrow && coarse ? "pinch" : "steps"}
      fitPageName="Fit the staves"
      fitPageTitle="Fit the measure with its staves"
    />
  </ViewerToolbar>
</div>

<style>
  .tbar {
    flex: none;
  }
  /* On a narrow touch screen the toolbar stands below the pages, within thumb
     reach, as that of "Changes" does (ZoneToolbar). */
  @media (pointer: coarse) {
    @container (max-width: 559px) {
      .tbar:not(.docked) {
        order: 2;
        padding: 6px 0 max(6px, env(safe-area-inset-bottom));
      }
    }
  }
</style>
