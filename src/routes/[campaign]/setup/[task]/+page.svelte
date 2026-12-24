<script lang="ts">
  import { anchorCell } from "$lib/campaign-submit.ts";
  import { isReviewed } from "$lib/campaign-graph.ts";
  import { commentAnchor } from "$lib/campaign-tables.ts";
  import PageState from "$lib/components/PageState.svelte";
  import { page } from "$app/state";
  import type { Snippet } from "svelte";
  import { recordCampaignTitle } from "$lib/campaign-title.svelte.ts";
  import { auth } from "$lib/auth.svelte.ts";
  import AbandonButton from "$lib/components/AbandonButton.svelte";
  import ClaimFooter from "$lib/components/ClaimFooter.svelte";
  import type { CommentRow } from "$lib/campaign-tables.ts";
  import {
    DOCKED_QUERY,
    PANEL_MIN_TOOLS,
    readSidePanel,
  } from "$lib/side-panels.ts";
  import { MediaQuery } from "svelte/reactivity";
  import LoadingOverlay from "$lib/components/LoadingOverlay.svelte";
  import RunnerBanner from "$lib/components/RunnerBanner.svelte";
  import TaskPageSidePanel from "$lib/components/TaskPageSidePanel.svelte";
  import TaskRunState from "$lib/components/TaskRunState.svelte";
  import PreTaskBox from "$lib/components/PreTaskBox.svelte";
  import ReviewActions from "$lib/components/ReviewActions.svelte";
  import DraftBubble from "$lib/components/DraftBubble.svelte";
  import { PreTaskSession } from "$lib/pre-task-session.svelte.ts";
  import type { StaffGroupModel } from "$lib/mei-facsimile.ts";
  import { SetupEditor } from "$lib/setup/setup-editor.svelte.ts";
  import SetupSourcePane from "$lib/components/setup/SetupSourcePane.svelte";
  import SetupPreviewPane from "$lib/components/setup/SetupPreviewPane.svelte";
  import SetupSummary from "$lib/components/setup/SetupSummary.svelte";
  import SetupForm from "$lib/components/setup/SetupForm.svelte";
  import SetupSteps from "$lib/components/setup/SetupSteps.svelte";
  import SetupToolbar from "$lib/components/setup/SetupToolbar.svelte";
  import ChangesDesk from "$lib/components/setup/ChangesDesk.svelte";
  import ChangesPart from "$lib/components/setup/ChangesPart.svelte";
  import ZoneViewerToolbar from "$lib/components/zones/ZoneViewerToolbar.svelte";
  import { ChangesView } from "$lib/setup/changes-view.svelte.ts";
  import AddStaff from "$lib/components/setup/AddStaff.svelte";
  import SetupFooter from "$lib/components/setup/SetupFooter.svelte";
  import { commands, invoke } from "$lib/commands.ts";
  import { DefinitionStarts } from "$lib/setup/definition-starts.svelte.ts";
  import { SetupHistory } from "$lib/setup/setup-history.svelte.ts";
  import { setupHelp } from "$lib/setup/setup-help.ts";
  import EditorHelp from "$lib/components/EditorHelp.svelte";
  import { EncodingStaves } from "$lib/setup/encoding-staves.svelte.ts";
  import PageNav from "$lib/components/PageNav.svelte";
  import StaffPick from "$lib/components/setup/StaffPick.svelte";
  import { withoutNames } from "$lib/setup/score-def.ts";
  import { stavesNamed } from "$lib/setup/setup-text.ts";
  import SegmentNext from "$lib/components/SegmentNext.svelte";
  import SegmentStepList from "$lib/components/SegmentStepList.svelte";
  import { SetupWalk } from "$lib/setup/setup-walk.svelte.ts";
  import { scopeText } from "$lib/zones/segments.ts";

  // The URL carries the campaign name and task; the repo is resolved from the
  // name (name → stable repo id → current owner/name) — see resolveCampaign.
  const campaign = $derived(page.params.campaign!);
  const taskId = $derived(page.params.task!);

  const session: PreTaskSession = new PreTaskSession(
    () => campaign,
    () => taskId,
    {
      loaded(d) {
        // An unsaved task starts from the values of the uploaded encoding or
        // the transcription, also for a person who only reads it; saved work,
        // and submitted work a change request is open for, holds the values
        // entered.
        const fresh =
          d.status === "encoding_required" &&
          !d.workSource &&
          session.openRequests.length === 0;
        changes.load(d);
        defs.load(d, d.proposal, d.encoding, fresh);
        history.reset();
        walk.load({ ...session.stepsRecord(), noted: requested });
        // A request on the staves names no measure.
        if (
          walk.opens &&
          session.openRequests.some(
            (r) => !r.measure_start && walk.segmentFor(r)?.id === openId,
          )
        )
          walk.goPart("staves");
      },
    },
  );
  const runner = session.runner;
  const data = $derived(session.data);
  // The open part's fields, which a double click in the preview leads to.
  let form = $state<SetupForm>();
  let changesPart = $state<ChangesPart>();
  // The setup: its working copy, preview, group marking and staff list.
  const editor: SetupEditor = new SetupEditor({
    data: () => data,
    canEdit: () => canEdit,
    taskId: () => taskId,
    picking: () => reviewAsking,
    pickStaff: (i) => pickStaff(i),
    draft: () => {
      if (session.canEdit && defs.movements.length > 0)
        session.draft({ definitions: defs.draftValues });
    },
    measure: () =>
      changes.at?.at ??
      staves.place ??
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
    music: () => staves.music,
    tall: () => docked,
    restaffed: (from) => defs.restaff(from),
  });
  const { model, preview, marking, staffList } = editor;
  // The changes of key and time signature are held by the measures of the
  // pages.
  const defs: DefinitionStarts = new DefinitionStarts(model, {
    pages: () => changes.pages.model.pages,
  });
  // The staves of the piece's uploaded encoding, checked with the measure
  // shown and its music.
  const staves: EncodingStaves = new EncodingStaves(model, defs, staffList, {
    data: () => data,
    preview: () => preview,
    unnamed: () => docked,
    at: () => changes.at?.measure ?? null,
  });
  const encoded = $derived(defs.movement !== null);
  const encoding = $derived(encoded ? staves : null);
  function showMeasure(i: number) {
    staves.shown = i;
    editor.anchorPage = null;
    sheetOpen = false;
  }
  // The segments as steps with their parts, and what comes next.
  const walk: SetupWalk = new SetupWalk({
    model: () => data?.model ?? null,
    defs: () => defs,
    changes: () => changes,
    editor: () => editor,
    opened: (measure) => {
      staves.shown = measure;
      staves.picked = null;
      // Undo changes nothing of another segment.
      history.reset();
    },
    closeSheet: () => {
      if (docked) sheetOpen = false;
    },
  });
  const { steps: segSteps } = walk;
  const scopes = $derived(walk.scopes);
  const openId = $derived(segSteps.current?.id ?? "");
  const nested = $derived(segSteps.steps.length > 1);
  const part = $derived(walk.part);
  const inChanges = $derived(walk.inChanges);
  const changes: ChangesView = new ChangesView(
    {
      segment: () => walk.segment,
      open: () => walk.inChanges,
      canEdit: () => canEdit,
      docked: () => docked,
      runner: session.runner,
      taskId: () => taskId,
    },
    () => defs,
    () => editor,
  );
  const history: SetupHistory = new SetupHistory({
    canEdit: () => canEdit,
    state: () => defs.snapshot(),
    restore: (state) => editor.restore(() => defs.restore(state)),
    busy: () => staffList.reorder.dragging !== null,
    show: (edit) => {
      panelTab = "selection";
      void walk.showEdit(edit);
    },
  });
  const extentOf = (id: string) => {
    const s = scopes.find((s) => s.id === id);
    return s && data ? scopeText(s, data.model.pages) : "";
  };
  // The segments the change request names, and those with a note in the
  // reviewer's open form.
  const requested = $derived(
    session.openRequests.flatMap((r) => walk.segmentFor(r)?.id ?? []),
  );
  let writing = $state<string[]>([]);
  const noted = $derived(session.footerMode === "review" ? writing : requested);
  const scope = $derived(session.pieceName || campaign);
  const firstMeasure = $derived(editor.firstMeasure);
  const anchorPage = $derived(editor.anchorPage);
  const shownPage = $derived(editor.shownPage);
  const setupStep = $derived(editor.step);
  const markable = $derived(editor.markable);
  const holds = $derived(session.holds);
  // Only the volunteer holding the task edits it; everyone else, and everyone
  // once it is done, sees its values read-only without the editing buttons.
  const canEdit = $derived(session.canEdit);
  const busy = $derived(session.busy);
  const repoId = $derived(session.campaign.repoId);
  const tables = $derived(session.tables);
  $effect(() => {
    if (tables) recordCampaignTitle(campaign, tables.title);
  });
  const viewer = $derived(session.viewer);

  // ------------------------------------------------------------- comments
  // The side panel beside the tool. Posting and resolving refresh the tables
  // only: a full reload would discard unsubmitted form values.
  let sidePanel = $state(readSidePanel());
  // A comment on a measure shows it in the part "Changes", a request on staves
  // shows them in the part that sets them; one on a page alone shows the page
  // whole in the open part until the fit button returns.
  async function showAnchorFor(c: CommentRow) {
    const staves = !c.measure_start && stavesNamed(c.body);
    if (staves) {
      await walk.showStaves(staves, Number(c.page));
      return;
    }
    const id = walk.segmentFor(c)?.id;
    const i = segSteps.steps.findIndex((s) => s.id === id);
    if (i >= 0 && i !== segSteps.open) walk.openSegment(i);
    if (inChanges || c.measure_start) {
      walk.goPart("changes");
      await changes.showAnchorFor(c);
      return;
    }
    const p = commentAnchor(c).page - 1;
    editor.anchorPage =
      data && p >= 0 && p < data.model.pages.length ? p : null;
  }
  // The anchor a change request opens with: the page shown and the selected
  // measure, or the page the movement starts on.
  const reviewPrefill = () => ({
    page: String((changes.at?.at.page ?? shownPage) + 1),
    m1: anchorCell(changes.selected?.label ?? ""),
    m2: "",
  });
  const measurePick = $derived(
    changes.selected && {
      page: String(changes.selected.at.page + 1),
      m1: anchorCell(changes.selected.label),
    },
  );
  // A comment button counts up to open the panel's comment field.
  let compose = $state(0);

  // The divider moves the boundary between the source and the preview; each
  // keeps at least a fifth of the width.
  let desk = $state<HTMLDivElement>();

  // The form sits in the side panel. Docked below the score as a sheet
  // (DOCKED_QUERY) it shows one section at a time, chosen by a switch.
  const dockedQuery = new MediaQuery(DOCKED_QUERY, false);
  const docked = $derived(dockedQuery.current);
  let panelTab = $state<"selection" | "comments">("selection");

  // While a reviewer's change request form is open (ReviewActions), a click
  // on a staff (on the page or in the summary) or on a group in the summary
  // fills its staff field.
  let reviewAsking = $state(false);
  let staffPick = $state<{ text: string } | null>(null);
  function pickStaff(i: number) {
    if (!reviewAsking) return;
    const label = model.staves[i]?.label;
    staffPick = { text: label ? `${i + 1} (${label})` : `${i + 1}` };
  }
  function pickGroup(g: StaffGroupModel) {
    if (!reviewAsking) return;
    staffPick = { text: `${g.start}–${g.end} (${g.symbol})` };
  }
  let submittingDefs = $state(false);
  async function submitDefinitions() {
    submittingDefs = true;
    try {
      await session.run(
        (c) =>
          invoke(
            commands.submitScoreDefinition,
            { task_id: taskId, definitions: defs.values },
            c,
          ),
        { overviewOnSuccess: true },
      );
    } finally {
      submittingDefs = false;
    }
  }

  const coarseQuery = new MediaQuery("(pointer: coarse)", false);
  const tapWord = $derived(coarseQuery.current ? "Tap" : "Click");
  // Docked, the sheet shows the marking line or the open group until it is
  // opened; the list of groups is in the opened sheet.
  let sheetOpen = $state(false);
  const compact = $derived(docked && !sheetOpen);
</script>

<svelte:window
  onpointerdown={changes.pages.closeViewOutside}
  onkeydown={(e) => {
    if (history.keydown(e)) return;
    if (inChanges) changes.pages.keydown(e);
    else if (e.key === "Escape") editor.escape();
  }}
/>

<svelte:head>
  <title>Score definition · {scope} · Let's Encode!</title>
</svelte:head>

{#if runner.busy && runner.overlay}
  <LoadingOverlay
    log={runner.log}
    finished={runner.held}
    error={runner.result?.error}
    outcome={runner.result?.outcome}
    message={runner.result?.message}
    onContinue={() => runner.dismiss()}
  />
{/if}

<!-- On touch screens a long press opens no context menu (Android's save
     image menu) outside text fields and comment text. -->
<div
  class="workshell corrector sidehost"
  data-stage={session.mode?.stage ?? "pre"}
  role="presentation"
  oncontextmenu={(e) => {
    if (
      coarseQuery.current &&
      !(e.target as Element).closest(
        "input, textarea, [contenteditable], .cbody",
      )
    )
      e.preventDefault();
  }}
>
  {#if session.campaign.error}
    <PageState
      error={session.campaign.error}
      onretry={() => session.campaign.retry()}
    />
  {:else if session.campaign.notFound}
    <PageState missingCampaign={campaign} />
  {:else if auth.status === "loading" || !session.campaign.resolved}
    <PageState loading="the campaign" />
  {:else if !auth.user}
    <PageState loggedOut />
  {:else if session.loading}
    <PageState loading="the score" />
  {:else if session.loadError}
    <PageState error={session.loadError} onretry={() => session.load()} />
  {:else if data}
    <!-- The work area: the source's first measure beside the preview of
         the setup, split by a divider that moves the boundary. A piece
         without page images has the preview alone. -->
    <div class="workmain">
      <h1 class="vh">Score definition · {scope}</h1>
      <!-- In the panel's task box; a closed sheet hides that. -->
      {#if docked}
        <div class="runrow"><TaskRunState task={taskId} {repoId} /></div>
      {/if}
      {#if inChanges}
        <ChangesDesk
          {changes}
          {editor}
          {canEdit}
          {docked}
          lit={marking.lit}
          empty={staves.empty}
          groupsValid={model.groupsValid}
          movementValid={model.meterValid}
          onshowall={model.showAllStaves}
          {toolbar}
        />
      {:else}
        <!-- In a sheet the toolbar stands there, and only the help here. -->
        <div class="setupbar" class:bare={docked}>
          <div class="barbox">
            {#if !docked}{@render setupBar()}{/if}
            {#if editor.helpOpen}
              <EditorHelp
                id="setup-help"
                groups={setupHelp({
                  groups: part === "groups",
                  canEdit,
                  coarse: coarseQuery.current,
                  encoded,
                  stavesFixed: !!data.stavesFixed,
                })}
                onclose={() => (editor.helpOpen = false)}
              />
            {/if}
          </div>
        </div>
        <div class="desk" bind:this={desk}>
          {#if firstMeasure && data.imageUrls[shownPage]}
            <SetupSourcePane
              url={data.imageUrls[shownPage]}
              page={data.model.pages[shownPage]}
              {shownPage}
              {firstMeasure}
              {anchorPage}
              measureName={encoded
                ? `measure ${staves.label}`
                : `measure ${defs.movements[defs.movementAt(walk.segment?.from ?? 0)]?.label ?? 1}`}
              {preview}
              {desk}
            />
          {/if}
          <SetupPreviewPane
            {preview}
            meterValid={model.meterValid}
            groupsValid={model.groupsValid}
            {markable}
            picking={reviewAsking}
            lit={marking.lit}
            onpointerdown={(e) => marking.sheetDown(e)}
            onpointermove={(e) => marking.sheetMove(e)}
            onclick={editor.sheetClick}
            ondblclick={editor.sheetDblClick}
            label={encoded
              ? docked
                ? "Preview"
                : "Preview · with the encoding's music"
              : undefined}
            empty={staves.empty}
            onshowall={model.showAllStaves}
            pickable={editor.pickable}
          />
        </div>
      {/if}
      <DraftBubble {session} />
    </div>

    <!-- The measure shown on the page and in the preview, and its
         neighbours. -->
    {#snippet measureNav()}
      <PageNav
        item="measure"
        label={`Measure ${staves.label}`}
        total={0}
        atStart={!staves.canStep(-1)}
        atEnd={!staves.canStep(1)}
        ongo={(dir) => {
          editor.anchorPage = null;
          staves.step(dir);
        }}
      />
    {/snippet}

    <!-- The toolbar of the parts "Staves" and "Groups": above the source and
         the preview, or on a phone at the top of the sheet. -->
    {#snippet setupBar()}
      <SetupToolbar
        {editor}
        coarse={coarseQuery.current}
        {docked}
        history={canEdit ? history : undefined}
        end={encoded ? measureNav : undefined}
      />
    {/snippet}
    {#snippet setupSheetBar()}
      <div class="sheetbar">{@render setupBar()}</div>
    {/snippet}

    <!-- The page toolbar of the part "Changes": above the pages, or on a phone
         at the top of the sheet. -->
    {#snippet toolbar(narrow: boolean)}
      {@const { ed, view, coarse, boxName } = changes.pages}
      <ZoneViewerToolbar
        {narrow}
        editor={ed}
        {view}
        total={data?.model.pages.length ?? 0}
        {canEdit}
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

    {#snippet pageBar()}
      <div class="sheetbar">{@render toolbar(true)}</div>
    {/snippet}

    <!-- The open part, in the side panel's Setup tab. -->
    {#snippet setupForm()}
      {#if inChanges}
        <ChangesPart
          bind:this={changesPart}
          {defs}
          segment={openId}
          selected={changes.selected}
          {preview}
          {canEdit}
          {docked}
          {compact}
          {tapWord}
          onselect={walk.select}
          onstep={changes.step}
          canStep={(dir) =>
            dir < 0 ? changes.pages.sel.hasPrev : changes.pages.sel.hasNext}
          onlist={(open) => (sheetOpen = open)}
          oncompose={auth.user ? () => compose++ : undefined}
          ondeselect={docked && canEdit
            ? undefined
            : () => changes.pages.ed.select(0, null)}
        />
      {:else if !holds && encoding && compact && !reviewAsking}
        <StaffPick
          {model}
          {encoding}
          canEdit={false}
          {tapWord}
          onlist={() => (sheetOpen = true)}
          onedit={() => {}}
        />
      {:else if !holds}
        <SetupSummary
          step={part === "groups" ? 2 : 1}
          {model}
          {preview}
          {marking}
          picking={reviewAsking}
          onpickstaff={pickStaff}
          onpickgroup={pickGroup}
          {encoding}
          onshow={showMeasure}
        />
      {:else}
        <SetupForm
          bind:this={form}
          {model}
          {staffList}
          {marking}
          {preview}
          {canEdit}
          stavesFixed={data?.stavesFixed}
          {docked}
          step={setupStep}
          {markable}
          {compact}
          {tapWord}
          {encoding}
          onlist={() => (sheetOpen = true)}
          onshow={showMeasure}
        />
      {/if}
    {/snippet}

    <!-- The parts of the open segment. -->
    {#snippet parts()}
      <SetupSteps
        parts={walk.parts}
        {part}
        onpick={(to) =>
          to === "changes"
            ? void walk.goPage(changes.page + 1)
            : walk.goPart(to)}
        {nested}
      />
    {/snippet}

    <!-- The task tools: the segments as steps. -->
    {#snippet tools()}
      <SegmentStepList
        steps={segSteps}
        extent={extentOf}
        content={walk.content}
        {noted}
        wrong={walk.wrong}
        wrongText="to correct"
        {docked}
        summary={!sheetOpen}
        onopen={walk.openSegment}
        onlist={(open) => (sheetOpen = open)}
        {parts}
      />
    {/snippet}

    <!-- The task's action at the panel's bottom. -->
    {#snippet status()}
      <AbandonButton
        disabled={session.busy}
        onabandon={() => session.abandon("")}
      />
    {/snippet}

    {#snippet addStaff()}
      <AddStaff
        count={model.staves.length}
        editor={staffList}
        stavesFixed={data?.stavesFixed}
        encoded={!!encoding}
        onopen={() => (panelTab = "selection")}
      />
    {/snippet}

    {#snippet footer()}
      <SetupFooter
        {status}
        {model}
        {canEdit}
        reviewed={!session.card || isReviewed(session.card)}
        {busy}
        checking={submittingDefs && runner.busy && !runner.overlay}
        next={walk.next}
        pages={walk.pageLine}
        tool={part === "staves" && canEdit && !docked ? addStaff : undefined}
        onsubmit={submitDefinitions}
        problem={walk.problem?.text ?? null}
        onshow={walk.showProblem}
      />
    {/snippet}

    <!-- Approve's place until every page was shown: the next part or page. -->
    {#snippet reviewNext()}
      {#if walk.next}
        <SegmentNext
          segment={walk.next}
          action="Approve"
          until="part and page was shown"
        />
      {/if}
    {/snippet}

    <!-- Before a claim. -->
    {#snippet claimFooter()}
      {#if session.card}
        <ClaimFooter
          card={session.card}
          review={session.claimable !== ""}
          disabled={session.busy}
          onclaim={session.claimOpen}
        />
      {/if}
    {/snippet}

    <!-- The viewer's verdict and Give back task, at the panel's bottom. -->
    {#snippet reviewFooter()}
      {#if session.card && session.reviewSub !== undefined}
        <ReviewActions
          {repoId}
          task={session.card.task}
          sub={session.reviewSub}
          runner={session.runner}
          prefill={reviewPrefill}
          measures={inChanges}
          staffs={!inChanges}
          {staffPick}
          {measurePick}
          bind:asking={reviewAsking}
          places={segSteps.steps}
          place={openId}
          bind:noted={writing}
          approveBlock={walk.next
            ? "Look at every page before approving."
            : null}
          instead={reviewNext}
          onvalidate={(sub, verdict, comments) =>
            session.validate(sub, verdict, comments)}
          onreviewedit={(sub, comment) => session.reviewEdit(sub, comment)}
          onabandon={(sub) => session.abandon(sub)}
        />
      {/if}
    {/snippet}

    <!-- The last command's result, in the task box. -->
    {#snippet resultNote()}
      <RunnerBanner {runner} surface="inline" />
    {/snippet}

    {#snippet taskBox(headAction: Snippet | undefined)}
      {#if session.card}
        <PreTaskBox
          {session}
          card={session.card}
          tools={resultNote}
          {headAction}
        />
      {/if}
    {/snippet}

    {#if tables}
      <TaskPageSidePanel
        {repoId}
        {tables}
        {taskId}
        mode={session.mode}
        review={data?.status === "validation_required"}
        done={data?.status === "completed"}
        {viewer}
        {runner}
        bind:panel={sidePanel}
        minWidth={PANEL_MIN_TOOLS}
        {taskBox}
        tools={docked && changes.change ? undefined : tools}
        requestHere={nested
          ? (r) => walk.segmentFor(r)?.id === openId
          : undefined}
        selection={setupForm}
        selectionLabel="Setup"
        selectionActive={canEdit || inChanges || (docked && encoded)}
        selected={changes.pages.sel.selected}
        {compose}
        composerHint={changes.selected
          ? `Comment on measure ${changes.selected.label}…`
          : ""}
        bar={inChanges ? pageBar : setupSheetBar}
        bind:tab={panelTab}
        bind:open={sheetOpen}
        footer={session.footerMode === "edit"
          ? footer
          : session.footerMode === "review"
            ? reviewFooter
            : session.footerMode === "claim"
              ? claimFooter
              : undefined}
        onanchor={showAnchorFor}
        oncomment={(task, kind, body, parent_id) =>
          session.postComment(
            task,
            kind,
            body,
            parent_id,
            kind === "comment" && changes.selected
              ? changes.pages.sel.commentAnchor()
              : undefined,
          )}
        onresolve={(id) => session.resolveComment(id)}
      />
    {/if}
  {/if}
</div>

<style>
  /* The whole tool (.workshell, ui.css): the form and its preview on the
     desk, with the comments panel — carrying the task box — beside it. The
     app's navigation bar and footer come from the layout, as on every other
     page. */
  /* The run state's pill above the work area; takes room only while shown. */
  .runrow {
    flex: none;
  }
  .runrow:has(:global(.runstate)) {
    padding: 12px 16px 0;
  }
  /* The toolbar where that of the part "Changes" stands (ChangesDesk). */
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
  /* The page toolbar at the top of the sheet, as in the measure correction:
     its padding holds the buttons' 44px press areas. */
  .sheetbar :global(.vtoolbar.narrow) {
    min-height: 32px;
    padding: 6px 3px;
    margin: -6px -3px;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
  }
  /* The source's first measure on the left, the preview of the setup
     beside it, both at the work area's full height, the divider (.pane-grip
     in ui.css) between them. */
  .desk {
    flex: 1;
    min-height: 0;
    display: flex;
    padding: 8px 16px 12px;
    box-sizing: border-box;
    overflow: hidden;
  }
  @media (orientation: portrait) and (max-width: 1100px) {
    .desk {
      padding: 8px;
    }
  }
  /* Banner styles are shared app-wide in ui.css. */
</style>
