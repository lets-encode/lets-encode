<!--
  Correcting the measure boxes inside the encoding alignment: the pages with
  their boxes, edited as in the measure correction, in place of the score
  viewer. The side panel's parts are the host's.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import type { Corrector } from "$lib/zones/corrector.svelte.ts";
  import ZoneDesk from "$lib/components/zones/ZoneDesk.svelte";
  import ZoneLoupe from "$lib/components/zones/ZoneLoupe.svelte";
  import ZoneToolbar from "$lib/components/zones/ZoneToolbar.svelte";

  let {
    corrector: c,
    toolbar,
  }: {
    corrector: Corrector;
    /** The page toolbar, given whether it is one row at touch size. */
    toolbar: Snippet<[boolean]>;
  } = $props();
</script>

<svelte:window onpointerdown={c.closeViewOutside} onkeydown={c.keydown} />

<div class="boxes">
  <ZoneToolbar
    view={c.view}
    bar={toolbar}
    step4={false}
    canEdit
    coarse={c.coarse}
    boxName={c.boxName}
    omr={false}
    sections={false}
    bind:helpOpen={c.helpOpen}
    bind:viewOpen={c.viewOpen}
  />
  <ZoneDesk
    editor={c.ed}
    model={c.model}
    view={c.view}
    sel={c.sel}
    instruments={c.instruments}
    tool={c.steps.tool}
    step4={false}
    canEdit
    coarse={c.coarse}
    sections={false}
    marks={false}
  />
</div>
<ZoneLoupe
  editor={c.ed}
  model={c.model}
  canvasW={c.view.canvasW}
  tool={c.steps.tool}
/>

<style>
  /* The tool column of the measure correction: the toolbar measures it. */
  .boxes {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    container-type: inline-size;
  }
</style>
