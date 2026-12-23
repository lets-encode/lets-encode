<!--
  The score definition of a piece with an uploaded encoding of two movements,
  the second with two staves more, on a drawn page: the measure with its
  music, the source of each staff, what is not used and what changes. With
  `?review` as the reviewer sees it, with `?staves=19` with more staves in the
  first movement.
-->
<script lang="ts">
  import { onMount, type ComponentProps } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { page } from "$app/state";
  import type { MovementStaves } from "$lib/encoding-align.ts";
  import { alignEncoding } from "$lib/encoding-merge.ts";
  import PageNav from "$lib/components/PageNav.svelte";
  import TaskPageSidePanel from "$lib/components/TaskPageSidePanel.svelte";
  import SetupForm from "$lib/components/setup/SetupForm.svelte";
  import SetupPreviewPane from "$lib/components/setup/SetupPreviewPane.svelte";
  import SetupSourcePane from "$lib/components/setup/SetupSourcePane.svelte";
  import SetupSteps from "$lib/components/setup/SetupSteps.svelte";
  import SetupSummary from "$lib/components/setup/SetupSummary.svelte";
  import StaffPick from "$lib/components/setup/StaffPick.svelte";
  import { parseFacsimileMei } from "$lib/mei-facsimile.ts";
  import { DefinitionStarts } from "$lib/setup/definition-starts.svelte.ts";
  import { EncodingStaves } from "$lib/setup/encoding-staves.svelte.ts";
  import type { SetupInput } from "$lib/setup/host.ts";
  import { SetupEditor } from "$lib/setup/setup-editor.svelte.ts";
  import { DOCKED_QUERY, readSidePanel } from "$lib/side-panels.ts";
  import { drawnPage, encodedPiece } from "./encoded-piece.ts";

  const review = page.url.searchParams.has("review");
  const count = Number(page.url.searchParams.get("staves")) || 5;
  const dockedQuery = new MediaQuery(DOCKED_QUERY, false);
  const docked = $derived(dockedQuery.current);

  let data = $state.raw<SetupInput | null>(null);
  let desk = $state<HTMLDivElement>();
  let split = $state(0.5);
  let sheetOpen = $state(false);
  let sidePanel = $state(readSidePanel());
  const compact = $derived(docked && !sheetOpen);

  const runner = {
    busy: false,
    log: { step() {}, detail() {} },
    run: <T,>(work: () => T) => work(),
  };
  // The panel runs no command here, but takes the campaign views' runner.
  type Runner = ComponentProps<typeof TaskPageSidePanel>["runner"];

  const editor: SetupEditor = new SetupEditor({
    data: () => data,
    canEdit: () => !review,
    runner,
    taskId: () => "fixture",
    services: () => null,
    picking: () => false,
    pickStaff: () => {},
    measure: () => encoding.place,
    changeDef: () => defs.changeDef,
    music: () => encoding.music,
    tall: () => docked,
    restaffed: (from) => defs.restaff(from),
  });
  const { model, preview, marking, staffList } = editor;
  const defs = new DefinitionStarts(model, () => true);
  const encoding: EncodingStaves = new EncodingStaves(model, defs, staffList, {
    data: () => data,
    unnamed: () => docked,
  });
  $effect(() => {
    preview.pickedStaff = docked ? encoding.picked : null;
  });
  function pick(i: number) {
    defs.select(i);
    encoding.shown = defs.starts[i].measure;
    encoding.picked = null;
  }
  function show(measure: number) {
    encoding.shown = measure;
    sheetOpen = false;
  }

  onMount(async () => {
    const { score, upload, names } = encodedPiece(count);
    const { record } = alignEncoding({
      current: score,
      corrected: null,
      upload,
      preparation: "measure-detection",
      pins: [],
      division: "segment",
    });
    const parsed = parseFacsimileMei(score);
    const input = {
      model: parsed,
      imageUrls: [await drawnPage(parsed.pages[0], names)],
      preparation: "measure-detection",
      hasNotation: true,
    };
    const staves: MovementStaves = review
      ? { "measure-1": [null, 1, 3, 2, ...names.slice(5).map((_, i) => i + 5)] }
      : {};
    if (review)
      parsed.scoreDef.staves = staves["measure-1"].map((source) => ({
        ...parsed.scoreDef.staves[0],
        label: source === null ? "Flauto" : names[source],
      }));
    defs.load(input, null, false, { upload, record, staves }, true);
    data = input;
  });
</script>

{#snippet nav()}
  <div class="measurenav">
    <PageNav
      item="measure"
      label={`Measure ${encoding.label}`}
      total={0}
      atStart={!encoding.canStep(-1)}
      atEnd={!encoding.canStep(1)}
      ongo={encoding.step}
    />
  </div>
{/snippet}

{#if data}
  <div class="workshell sidehost" data-stage={review ? "review" : "pre"}>
    <div class="workmain">
      {#if !docked}{@render nav()}{/if}
      <div class="desk" bind:this={desk}>
        {#if editor.firstMeasure}
          <SetupSourcePane
            url={data.imageUrls[editor.shownPage]}
            page={data.model.pages[editor.shownPage]}
            shownPage={editor.shownPage}
            firstMeasure={editor.firstMeasure}
            anchorPage={editor.anchorPage}
            onfit={() => (editor.anchorPage = null)}
            measureName={`measure ${encoding.label}`}
            align={preview.align}
            {desk}
            bind:split
            bind:facsW={preview.facsW}
            bind:facsH={preview.facsH}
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
          onclick={(e) => {
            if (!docked || editor.step === 2) return marking.sheetClick(e);
            const i = preview.staffAt(e.clientY);
            encoding.picked = i === encoding.picked ? null : i;
          }}
          label={docked ? "Preview" : "Preview · with the encoding's music"}
          empty={encoding.empty}
          tall={docked}
          pickable={docked && editor.step === 1}
        />
      </div>
    </div>
    {#snippet tools()}
      <SetupSteps
        step={editor.step}
        staves={model.staves.length}
        groups={model.groups.length}
        ongo={editor.goStep}
        starts={defs.starts.map((s) => ({
          name:
            s.kind === "movement"
              ? `Movement ${s.movement}`
              : `Measure ${s.label}`,
          short: `Measure ${s.label}`,
          kind: s.kind,
        }))}
        selected={defs.selected}
        onpick={pick}
        showSteps={!review}
        {docked}
      />
    {/snippet}
    {#snippet selection()}
      {#if review && compact}
        <StaffPick
          {model}
          {encoding}
          canEdit={false}
          tapWord="Tap"
          onlist={() => (sheetOpen = true)}
          onedit={() => {}}
        />
      {:else if review && !defs.change}
        <SetupSummary
          {model}
          {preview}
          {marking}
          picking={false}
          onpickstaff={() => {}}
          onpickgroup={() => {}}
          {encoding}
          onshow={show}
        />
      {:else}
        <SetupForm
          {model}
          {staffList}
          {marking}
          {preview}
          canEdit={!review}
          stavesFixed={false}
          {docked}
          step={editor.step}
          ongo={editor.goStep}
          markable={editor.markable}
          {compact}
          tapWord={docked ? "Tap" : "Click"}
          change={defs.change}
          stepsAbove
          {encoding}
          onlist={() => (sheetOpen = true)}
          onshow={show}
        />
      {/if}
    {/snippet}
    {#snippet taskBox()}{/snippet}
    <TaskPageSidePanel
      repoId={0}
      tables={{ taskDefs: [], comments: [], logins: {}, canPush: false }}
      taskId="fixture"
      {review}
      viewer=""
      runner={runner as unknown as Runner}
      bind:panel={sidePanel}
      {taskBox}
      {tools}
      {selection}
      selectionLabel="Setup"
      selectionActive={!review || docked}
      bar={nav}
      bind:open={sheetOpen}
      oncomment={async () => null}
      onresolve={async () => {}}
    />
  </div>
{/if}

<style>
  .measurenav {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
  }
  .workmain > .measurenav {
    padding-top: 12px;
  }
  .desk {
    flex: 1;
    min-height: 0;
    display: flex;
    padding: 12px 16px;
    box-sizing: border-box;
    overflow: hidden;
  }
</style>
