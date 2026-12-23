<!--
  The encoding alignment on a fixture skeleton and a fixture file: the score
  viewer on the merged score beside the alignment's panel and footer.
  Submit shows the choices it would hand over.
-->
<script lang="ts">
  import { AlignEditor } from "$lib/align/align-editor.svelte.ts";
  import AlignFooter from "$lib/components/align/AlignFooter.svelte";
  import AlignSelection from "$lib/components/align/AlignSelection.svelte";
  import ScorePreview from "$lib/components/ScorePreview.svelte";
  import { blankPage, SKELETON, UPLOAD } from "./fixtures.ts";

  const editor = new AlignEditor({
    source: () => ({
      current: SKELETON,
      upload: UPLOAD,
    }),
    canEdit: () => true,
  });
  const aligned = $derived(editor.aligned);

  let preview = $state<ReturnType<typeof ScorePreview>>();
  let shown = $state<number[] | null>(null);
  let submitted = $state("");

  function showMeasures(measures: number[] | null) {
    shown = measures;
    const page = measures
      ? (preview?.pageOfMeasure("", measures[0]) ?? -1)
      : -1;
    if (page >= 0) preview?.showPage(page);
  }
</script>

{#if aligned}
  <div class="unit">
    <div class="score">
      {#await blankPage() then image}
        <ScorePreview
          bind:this={preview}
          score={{
            name: "fixture",
            document: aligned.merged.mei,
            pages: [image],
          }}
          anchor={shown}
          anchored={editor.fixedBoxes}
          onunmark={() => (shown = null)}
          initialPane="both"
          onmeasureselect={(label, index) => {
            editor.selectedMeasure = label;
            editor.selectedAt = index;
          }}
        />
      {/await}
    </div>
    <aside class="panel">
      <AlignSelection
        {editor}
        canEdit
        {preview}
        {shown}
        onshow={showMeasures}
      />
      {#snippet status()}{/snippet}
      <AlignFooter
        reviewed
        {aligned}
        canEdit
        busy={false}
        {status}
        onsubmit={() => (submitted = JSON.stringify(editor.edits(), null, 2))}
      />
      {#if submitted}<pre class="submitted">{submitted}</pre>{/if}
    </aside>
  </div>
{/if}

<style>
  .unit {
    flex: 1;
    min-height: 0;
    display: flex;
    gap: 16px;
    padding: 12px 16px 0;
  }
  .score {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .panel {
    width: 380px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .submitted {
    font-size: 12px;
  }
</style>
