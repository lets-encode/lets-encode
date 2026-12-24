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
  <ZoneToolbar corrector={c} bar={toolbar} />
  <ZoneDesk corrector={c} />
</div>
<ZoneLoupe corrector={c} />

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
