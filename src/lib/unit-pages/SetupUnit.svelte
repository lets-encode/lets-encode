<!--
  The score definition editor on a fixture skeleton with a blank page image: the
  source's first measure and the preview beside the steps, the form and the
  footer. Submit shows the score definition it would hand over.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import AddStaff from "$lib/components/setup/AddStaff.svelte";
  import SetupFooter from "$lib/components/setup/SetupFooter.svelte";
  import SetupForm from "$lib/components/setup/SetupForm.svelte";
  import SetupPreviewPane from "$lib/components/setup/SetupPreviewPane.svelte";
  import SetupSourcePane from "$lib/components/setup/SetupSourcePane.svelte";
  import SetupSteps from "$lib/components/setup/SetupSteps.svelte";
  import { parseFacsimileMei } from "$lib/mei-facsimile.ts";
  import type { SetupInput } from "$lib/setup/host.ts";
  import { SetupEditor } from "$lib/setup/setup-editor.svelte.ts";
  import { blankPage, SKELETON } from "./fixtures.ts";

  let data = $state<SetupInput | null>(null);
  let desk = $state<HTMLDivElement>();
  let submitted = $state("");

  let form = $state<SetupForm>();
  const editor = new SetupEditor({
    data: () => data,
    canEdit: () => true,
    taskId: () => "fixture",
    picking: () => false,
    pickStaff: () => {},
    openField: (i, field) => void form?.edit(i, field),
  });
  const { model, preview, marking, staffList } = editor;

  onMount(async () => {
    const input = {
      model: parseFacsimileMei(SKELETON),
      imageUrls: [await blankPage()],
      hasNotation: false,
    };
    model.load(input);
    data = input;
  });
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === "Escape") editor.escape();
  }}
/>

{#if data}
  <div class="unit">
    <div class="desk" bind:this={desk}>
      {#if editor.firstMeasure && data.imageUrls[editor.shownPage]}
        <SetupSourcePane
          url={data.imageUrls[editor.shownPage]}
          page={data.model.pages[editor.shownPage]}
          shownPage={editor.shownPage}
          firstMeasure={editor.firstMeasure}
          anchorPage={editor.anchorPage}
          {preview}
          {desk}
        />
      {/if}
      <SetupPreviewPane
        {preview}
        meterValid={model.meterValid}
        groupsValid={model.groupsValid}
        markable={editor.markable}
        picking={false}
        lit={marking.lit}
        onpointerdown={(e) => marking.sheetDown(e)}
        onpointermove={(e) => marking.sheetMove(e)}
        pickable={editor.pickable}
        onclick={editor.sheetClick}
        ondblclick={editor.sheetDblClick}
        onshowall={model.showAllStaves}
      />
    </div>
    <aside class="panel">
      <SetupSteps
        parts={[
          {
            part: "staves",
            count: model.staves.length,
            shown: true,
            wrong: false,
          },
          {
            part: "groups",
            count: model.groups.length,
            shown: true,
            wrong: false,
          },
        ]}
        part={editor.step === 1 ? "staves" : "groups"}
        onpick={(part) => editor.goStep(part === "groups" ? 2 : 1)}
      />
      <SetupForm
        bind:this={form}
        {model}
        {staffList}
        {marking}
        {preview}
        canEdit
        stavesFixed={false}
        docked={false}
        step={editor.step}
        markable={editor.markable}
        compact={false}
        tapWord="Click"
      />
      {#snippet status()}{/snippet}
      {#snippet addStaff()}
        <AddStaff
          count={model.staves.length}
          editor={staffList}
          stavesFixed={false}
          encoded={false}
        />
      {/snippet}
      <SetupFooter
        {status}
        {model}
        canEdit
        reviewed
        busy={false}
        checking={false}
        next={editor.step === 1
          ? { label: "groups", go: () => editor.goStep(2) }
          : null}
        tool={editor.step === 1 ? addStaff : undefined}
        onsubmit={() => (submitted = JSON.stringify(model.scoreDef, null, 2))}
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
    background: var(--desk);
  }
  .desk {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    padding: 12px 16px;
    box-sizing: border-box;
    overflow: hidden;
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
