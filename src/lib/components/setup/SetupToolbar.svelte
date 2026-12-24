<!--
  The toolbar of the score definition's parts "Staves" and "Groups", at the place
  and in the order of the page toolbar of "Changes" (ZoneViewerToolbar): the zoom
  of the source and the preview, undo and redo, and at the right end the measure
  shown and the help. On a phone it is at the top of the sheet.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "$lib/components/Icon.svelte";
  import ViewerToolbar from "$lib/components/ViewerToolbar.svelte";
  import ZoomLevel from "$lib/components/ZoomLevel.svelte";
  import type { SetupEditor } from "$lib/setup/setup-editor.svelte.ts";
  import type { SetupHistory } from "$lib/setup/setup-history.svelte.ts";
  import { NARROW_TOOL } from "$lib/zones/page-view.svelte.ts";

  let {
    editor,
    coarse,
    docked = false,
    history,
    end,
  }: {
    editor: SetupEditor;
    /** A touch screen, where a pinch zooms. */
    coarse: boolean;
    /** At the top of the docked sheet. */
    docked?: boolean;
    /** Undo and redo; absent for a reader. */
    history?: SetupHistory;
    /** The measure shown and its neighbours. */
    end?: Snippet;
  } = $props();

  const preview = $derived(editor.preview);
  let width = $state(0);
  const narrow = $derived(docked || (width > 0 && width < NARROW_TOOL));
</script>

<div class="tbar" class:docked bind:clientWidth={width}>
  {#snippet right()}
    {@render end?.()}
    {#if end}<span class="vline"></span>{/if}
    <button
      type="button"
      class="tbtn tbtn-icon"
      class:on={editor.helpOpen}
      aria-label="Editor help"
      aria-expanded={editor.helpOpen}
      aria-controls="setup-help"
      onclick={() => (editor.helpOpen = !editor.helpOpen)}
      ><Icon name="help" size={18} /></button
    >
  {/snippet}
  <ViewerToolbar {narrow} end={right}>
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
    {#if history}
      <span class="vline"></span>
      <button
        type="button"
        class="tbtn tbtn-icon"
        onclick={history.undo}
        disabled={!history.canUndo}
        aria-label="Undo"
        title="Undo the last change (Ctrl/Cmd+Z)"><Icon name="undo" /></button
      >
      <button
        type="button"
        class="tbtn tbtn-icon"
        onclick={history.redo}
        disabled={!history.canRedo}
        aria-label="Redo"
        title="Redo (Ctrl/Cmd+Shift+Z)"><Icon name="redo" /></button
      >
    {/if}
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
