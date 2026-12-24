<!--
  The score definition of a piece with an uploaded encoding of two movements,
  the second with two staves more, two changes of key and time signature and one
  of a single staff's key, on drawn pages: the measure with its music, the source of each staff, what is not
  used and what changes, and the part "Changes". With `?review` as the reviewer
  sees it, with `?staves=19` with more staves in the first movement, with
  `?from=nothing` without the encoding, and with `?from=transcription` with its
  changes as a transcription would propose them.
-->
<script lang="ts">
  import { onMount, type ComponentProps } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { page } from "$app/state";
  import type { MovementStaves } from "$lib/encoding-align.ts";
  import { alignEncoding } from "$lib/encoding-merge.ts";
  import { encodingProposal } from "$lib/encoding-proposal.ts";
  import PageNav from "$lib/components/PageNav.svelte";
  import SegmentNext from "$lib/components/SegmentNext.svelte";
  import SegmentStepList from "$lib/components/SegmentStepList.svelte";
  import TaskPageSidePanel from "$lib/components/TaskPageSidePanel.svelte";
  import ChangesDesk from "$lib/components/setup/ChangesDesk.svelte";
  import ChangesPart from "$lib/components/setup/ChangesPart.svelte";
  import AddStaff from "$lib/components/setup/AddStaff.svelte";
  import SetupFooter from "$lib/components/setup/SetupFooter.svelte";
  import SetupForm from "$lib/components/setup/SetupForm.svelte";
  import SetupPreviewPane from "$lib/components/setup/SetupPreviewPane.svelte";
  import SetupSourcePane from "$lib/components/setup/SetupSourcePane.svelte";
  import SetupSteps from "$lib/components/setup/SetupSteps.svelte";
  import SetupToolbar from "$lib/components/setup/SetupToolbar.svelte";
  import SetupSummary from "$lib/components/setup/SetupSummary.svelte";
  import StaffPick from "$lib/components/setup/StaffPick.svelte";
  import ZoneViewerToolbar from "$lib/components/zones/ZoneViewerToolbar.svelte";
  import { parseFacsimileMei } from "$lib/mei-facsimile.ts";
  import { ChangesView } from "$lib/setup/changes-view.svelte.ts";
  import { DefinitionStarts } from "$lib/setup/definition-starts.svelte.ts";
  import { SetupHistory } from "$lib/setup/setup-history.svelte.ts";
  import { setupHelp } from "$lib/setup/setup-help.ts";
  import EditorHelp from "$lib/components/EditorHelp.svelte";
  import { EncodingStaves } from "$lib/setup/encoding-staves.svelte.ts";
  import type { SetupInput } from "$lib/setup/host.ts";
  import { withoutNames } from "$lib/setup/score-def.ts";
  import { SetupEditor } from "$lib/setup/setup-editor.svelte.ts";
  import { SetupWalk } from "$lib/setup/setup-walk.svelte.ts";
  import { DOCKED_QUERY, readSidePanel } from "$lib/side-panels.ts";
  import { scopeText } from "$lib/zones/segments.ts";
  import { drawnPage, encodedPiece } from "./encoded-piece.ts";

  const review = page.url.searchParams.has("review");
  const from = page.url.searchParams.get("from") ?? "encoding";
  const count = Number(page.url.searchParams.get("staves")) || 5;
  const dockedQuery = new MediaQuery(DOCKED_QUERY, false);
  const docked = $derived(dockedQuery.current);
  const coarseQuery = new MediaQuery("(pointer: coarse)", false);

  let data = $state.raw<SetupInput | null>(null);
  let desk = $state<HTMLDivElement>();
  let sheetOpen = $state(false);
  let sidePanel = $state(readSidePanel());
  let submitted = $state("");
  const compact = $derived(docked && !sheetOpen);

  const runner = {
    busy: false,
    log: { step() {}, detail() {} },
    run: <T,>(work: () => T) => work(),
  };
  // The panel runs no command here, but takes the campaign views' runner.
  type Runner = ComponentProps<typeof TaskPageSidePanel>["runner"];

  // The open part's fields, which a double click in the preview leads to.
  let form = $state<SetupForm>();
  let changesPart = $state<ChangesPart>();
  const editor: SetupEditor = new SetupEditor({
    data: () => data,
    canEdit: () => !review,
    taskId: () => "fixture",
    picking: () => false,
    pickStaff: () => {},
    measure: () =>
      changes.at?.at ??
      encoding.place ??
      defs.movements[defs.movementAt(walk.segment?.from ?? 0)]?.at ??
      null,
    opening: () => changes.opening,
    changeDef: () => {
      if (!changes.at) return undefined;
      const def = defs.defAt(changes.at.measure);
      return def && docked ? withoutNames(def) : def;
    },
    level: () => (changes.at ? changes.level : undefined),
    hasStaves: () => changes.change !== null,
    openField: (i, field) =>
      void (changes.at ? changesPart : form)?.edit(i, field),
    music: () => encoding.music,
    tall: () => docked,
    restaffed: (from) => defs.restaff(from),
  });
  const { model, preview, marking, staffList } = editor;
  const defs: DefinitionStarts = new DefinitionStarts(model, {
    pages: () => changes.pages.model.pages,
  });
  const encoding: EncodingStaves = new EncodingStaves(model, defs, staffList, {
    data: () => data,
    preview: () => preview,
    unnamed: () => docked,
    at: () => changes.at?.measure ?? null,
  });
  const encoded = $derived(defs.movement !== null);
  const walk: SetupWalk = new SetupWalk({
    model: () => data?.model ?? null,
    defs: () => defs,
    changes: () => changes,
    editor: () => editor,
    opened: (measure) => {
      encoding.shown = measure;
      encoding.picked = null;
      history.reset();
    },
    closeSheet: () => (sheetOpen = false),
  });
  const changes: ChangesView = new ChangesView(
    {
      segment: () => walk.segment,
      open: () => walk.inChanges,
      canEdit: () => !review,
      docked: () => docked,
      runner,
      taskId: () => "fixture",
    },
    () => defs,
    () => editor,
  );
  const history: SetupHistory = new SetupHistory({
    canEdit: () => !review,
    state: () => defs.snapshot(),
    restore: (state) => editor.restore(() => defs.restore(state)),
    busy: () => staffList.reorder.dragging !== null,
    show: (edit) => void walk.showEdit(edit),
  });
  const nested = $derived(walk.steps.steps.length > 1);
  function show(measure: number) {
    encoding.shown = measure;
    sheetOpen = false;
  }

  onMount(async () => {
    const { score, upload, names } = encodedPiece(count);
    const { record } = alignEncoding({
      current: score,
      upload,
      pins: [],
    });
    const parsed = parseFacsimileMei(score);
    const input = {
      model: parsed,
      imageUrls: await Promise.all(
        parsed.pages.map((page) => drawnPage(page, names)),
      ),
      hasNotation: true,
    };
    const staves: MovementStaves = review
      ? { "measure-1": [null, 1, 3, 2, ...names.slice(5).map((_, i) => i + 5)] }
      : {};
    if (review || from !== "encoding")
      parsed.scoreDef.staves = names.map((label, i) => ({
        ...parsed.scoreDef.staves[0],
        label:
          (review &&
            staves["measure-1"][i] !== null &&
            names[staves["measure-1"][i]!]) ||
          label,
      }));
    data = input;
    changes.load(input);
    defs.load(
      input,
      from === "transcription" ? encodingProposal(upload, record) : null,
      from === "encoding" ? { upload, record, staves } : null,
      true,
    );
    history.reset();
    walk.load({ key: null, stamp: "" });
  });
</script>

<svelte:window
  onpointerdown={changes.pages.closeViewOutside}
  onkeydown={(e) => {
    if (history.keydown(e)) return;
    if (walk.inChanges) changes.pages.keydown(e);
    else if (e.key === "Escape") editor.escape();
  }}
/>

{#snippet nav()}
  <PageNav
    item="measure"
    label={`Measure ${encoding.label}`}
    total={0}
    atStart={!encoding.canStep(-1)}
    atEnd={!encoding.canStep(1)}
    ongo={encoding.step}
  />
{/snippet}
{#snippet setupBar()}
  <SetupToolbar
    {editor}
    coarse={coarseQuery.current}
    {docked}
    history={review ? undefined : history}
    end={encoded ? nav : undefined}
  />
{/snippet}
{#snippet setupSheetBar()}
  <div class="sheetbar">{@render setupBar()}</div>
{/snippet}

{#snippet toolbar(narrow: boolean)}
  {@const { ed, view, coarse, boxName } = changes.pages}
  <ZoneViewerToolbar
    {narrow}
    editor={ed}
    {view}
    total={data?.model.pages.length ?? 0}
    canEdit={!review}
    {coarse}
    {boxName}
    step4={false}
    locked
    onundo={history.undo}
    onredo={history.redo}
    canUndo={history.canUndo}
    canRedo={history.canRedo}
    bind:helpOpen={changes.pages.helpOpen}
    bind:viewOpen={changes.pages.viewOpen}
  />
{/snippet}
{#snippet pageBar()}<div class="sheetbar">
    {@render toolbar(true)}
  </div>{/snippet}

{#if data}
  <div class="workshell sidehost" data-stage={review ? "review" : "pre"}>
    <div class="workmain">
      {#if walk.inChanges}
        <ChangesDesk
          {changes}
          {editor}
          canEdit={!review}
          {docked}
          lit={marking.lit}
          empty={encoding.empty}
          groupsValid={model.groupsValid}
          movementValid={model.meterValid}
          onshowall={model.showAllStaves}
          {toolbar}
        />
      {:else}
        <div class="setupbar" class:bare={docked}>
          <div class="barbox">
            {#if !docked}{@render setupBar()}{/if}
            {#if editor.helpOpen}
              <EditorHelp
                id="setup-help"
                groups={setupHelp({
                  groups: walk.part === "groups",
                  canEdit: !review,
                  coarse: coarseQuery.current,
                  encoded,
                  stavesFixed: from === "transcription",
                })}
                onclose={() => (editor.helpOpen = false)}
              />
            {/if}
          </div>
        </div>
        <div class="desk" bind:this={desk}>
          {#if editor.firstMeasure}
            <SetupSourcePane
              url={data.imageUrls[editor.shownPage]}
              page={data.model.pages[editor.shownPage]}
              shownPage={editor.shownPage}
              firstMeasure={editor.firstMeasure}
              anchorPage={editor.anchorPage}
              measureName={`measure ${encoded ? encoding.label : 1}`}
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
            onclick={editor.sheetClick}
            ondblclick={editor.sheetDblClick}
            label={docked || !encoded
              ? "Preview"
              : "Preview · with the encoding's music"}
            empty={encoding.empty}
            onshowall={model.showAllStaves}
            pickable={editor.pickable}
          />
        </div>
      {/if}
    </div>
    {#snippet parts()}
      <SetupSteps
        parts={walk.parts}
        part={walk.part}
        onpick={(to) =>
          to === "changes"
            ? void walk.goPage(changes.page + 1)
            : walk.goPart(to)}
        {nested}
      />
    {/snippet}
    {#snippet tools()}
      <SegmentStepList
        steps={walk.steps}
        extent={(id) => {
          const s = walk.scopes.find((s) => s.id === id);
          return s && data ? scopeText(s, data.model.pages) : "";
        }}
        content={walk.content}
        noted={[]}
        wrong={walk.wrong}
        wrongText="to correct"
        {docked}
        summary={!sheetOpen}
        onopen={walk.openSegment}
        onlist={(open) => (sheetOpen = open)}
        {parts}
      />
    {/snippet}
    {#snippet selection()}
      {#if walk.inChanges}
        <ChangesPart
          bind:this={changesPart}
          {defs}
          segment={walk.segment?.id ?? ""}
          selected={changes.selected}
          {preview}
          canEdit={!review}
          {docked}
          {compact}
          tapWord={docked ? "Tap" : "Click"}
          onselect={walk.select}
          onstep={changes.step}
          canStep={(dir) =>
            dir < 0 ? changes.pages.sel.hasPrev : changes.pages.sel.hasNext}
          onlist={(open) => (sheetOpen = open)}
          oncompose={() => {}}
          ondeselect={docked && !review
            ? undefined
            : () => changes.pages.ed.select(0, null)}
        />
      {:else if review && encoded && compact}
        <StaffPick
          {model}
          {encoding}
          canEdit={false}
          tapWord="Tap"
          onlist={() => (sheetOpen = true)}
          onedit={() => {}}
        />
      {:else if review}
        <SetupSummary
          step={walk.part === "groups" ? 2 : 1}
          {model}
          {preview}
          {marking}
          picking={false}
          onpickstaff={() => {}}
          onpickgroup={() => {}}
          encoding={encoded ? encoding : null}
          onshow={show}
        />
      {:else}
        <SetupForm
          bind:this={form}
          {model}
          {staffList}
          {marking}
          {preview}
          canEdit={!review}
          stavesFixed={from === "transcription"}
          {docked}
          step={editor.step}
          markable={editor.markable}
          {compact}
          tapWord={docked ? "Tap" : "Click"}
          encoding={encoded ? encoding : null}
          onlist={() => (sheetOpen = true)}
          onshow={show}
        />
      {/if}
    {/snippet}
    {#snippet status()}{/snippet}
    {#snippet addStaff()}
      <AddStaff
        count={model.staves.length}
        editor={staffList}
        stavesFixed={from === "transcription"}
        {encoded}
      />
    {/snippet}
    {#snippet footer()}
      {#if !review}
        <SetupFooter
          {status}
          {model}
          canEdit
          reviewed
          busy={false}
          checking={false}
          next={walk.next}
          pages={walk.pageLine}
          tool={walk.part === "staves" && !docked ? addStaff : undefined}
          onsubmit={() => (submitted = JSON.stringify(defs.values, null, 2))}
          problem={walk.problem?.text ?? null}
          onshow={walk.showProblem}
        />
        {#if submitted}<pre class="submitted">{submitted}</pre>{/if}
      {:else if walk.next}
        <SegmentNext
          segment={walk.next}
          action="Approve"
          until="part and page was shown"
        />
      {:else}
        <button type="button" class="btn btn-primary btn-finish">Approve</button
        >
      {/if}
    {/snippet}
    {#snippet taskBox()}{/snippet}
    <TaskPageSidePanel
      repoId={0}
      tables={{ taskDefs: [], comments: [], logins: {}, canPush: false }}
      taskId="fixture"
      mode={{
        kind: review ? "review" : "edit",
        stage: review ? "review" : "pre",
        heading: review ? "Reviewing the work of volunteer" : "You are editing",
        detail: "",
        lost: false,
      }}
      {review}
      viewer=""
      runner={runner as unknown as Runner}
      bind:panel={sidePanel}
      {taskBox}
      tools={docked && changes.change ? undefined : tools}
      {selection}
      selectionLabel="Setup"
      selectionActive={!review || docked}
      bar={walk.inChanges ? pageBar : setupSheetBar}
      {footer}
      bind:open={sheetOpen}
      oncomment={async () => null}
      onresolve={async () => {}}
    />
  </div>
{/if}

<style>
  .setupbar {
    flex: none;
    padding: 12px 16px 0;
    container-type: inline-size;
  }
  .setupbar.bare {
    padding-top: 0;
  }
  /* The help opens below the toolbar, over the page and the preview. */
  .barbox {
    position: relative;
    z-index: 2;
  }
  .desk {
    flex: 1;
    min-height: 0;
    display: flex;
    padding: 8px 16px 12px;
    box-sizing: border-box;
    overflow: hidden;
  }
  .sheetbar :global(.vtoolbar.narrow) {
    min-height: 32px;
    padding: 6px 3px;
    margin: -6px -3px;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
  }
  .submitted {
    max-height: 200px;
    overflow: auto;
    font-size: 12px;
  }
</style>
