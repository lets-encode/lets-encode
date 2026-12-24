<!--
  The measure correction on a fixture skeleton with a blank page image: the
  toolbar and the pages beside the steps, the encoding's measure boxes, the
  selection and the footer.
  Submit shows the pages it would hand over.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import EncodingBoxes from "$lib/components/zones/EncodingBoxes.svelte";
  import ZoneDesk from "$lib/components/zones/ZoneDesk.svelte";
  import ZoneFooter from "$lib/components/zones/ZoneFooter.svelte";
  import ZoneLoupe from "$lib/components/zones/ZoneLoupe.svelte";
  import ZoneSelection from "$lib/components/zones/ZoneSelection.svelte";
  import ZoneSteps from "$lib/components/zones/ZoneSteps.svelte";
  import ZoneToolbar from "$lib/components/zones/ZoneToolbar.svelte";
  import ZoneViewerToolbar from "$lib/components/zones/ZoneViewerToolbar.svelte";
  import { parseFacsimileMei } from "$lib/mei-facsimile.ts";
  import type { OmrPipeline } from "$lib/omr-client.ts";
  import { Corrector } from "$lib/zones/corrector.svelte.ts";
  import type { CorrectorInput } from "$lib/zones/host.ts";
  import { blankPage, ENCODING_BOXES, SKELETON } from "./fixtures.ts";

  let data = $state<CorrectorInput | null>(null);
  let submitted = $state("");

  const c = new Corrector({
    data: () => data,
    omr: () => false,
    naming: () => false,
    canEdit: () => true,
    runner: {
      busy: false,
      log: { step() {}, detail() {} },
      run: (work) => work(),
    },
    taskId: () => "fixture",
    services: () => null,
    layoutModel: { name: "fixture", version: "0" } as unknown as OmrPipeline,
  });

  onMount(async () => {
    const input = {
      model: parseFacsimileMei(SKELETON),
      imageUrls: [await blankPage()],
      regions: [[]],
      instruments: null,
      encodingBoxes: ENCODING_BOXES,
    };
    c.load(input, false);
    data = input;
  });
</script>

<svelte:window onpointerdown={c.closeViewOutside} onkeydown={c.keydown} />

{#if data}
  <div class="unit">
    <div class="main">
      <ZoneToolbar corrector={c} bar={toolbar} />
      <ZoneDesk corrector={c} />
    </div>

    {#snippet toolbar(narrow: boolean)}
      <ZoneViewerToolbar corrector={c} {narrow} />
    {/snippet}

    <aside class="panel">
      <ZoneSteps corrector={c} />
      <EncodingBoxes corrector={c} />
      <ZoneSelection corrector={c} labelMax={20} />
      {#snippet status()}{/snippet}
      <ZoneFooter
        corrector={c}
        reviewed
        {status}
        busy={false}
        submitBlock={c.submitBlock}
        onsubmit={() => (submitted = JSON.stringify(c.pageModels(), null, 2))}
      />
      {#if submitted}<pre class="submitted">{submitted}</pre>{/if}
    </aside>

    <ZoneLoupe corrector={c} />
  </div>
{/if}

<style>
  .unit {
    flex: 1;
    min-height: 0;
    display: flex;
    gap: 16px;
    background: var(--desk);
  }
  .main {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 12px 16px 0;
    box-sizing: border-box;
    container-type: inline-size;
  }
  .panel {
    width: 380px;
    padding: 12px 16px 12px 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .submitted {
    font-size: 12px;
  }
</style>
