<script module lang="ts">
  // The source side's share of the work area's width in each step, kept
  // across tasks for the session, as the wizard keeps its panes' sizes. Step
  // 2 gives the preview, where the groups are marked, most of the width.
  const split = $state<Record<1 | 2, number>>({ 1: 0.5, 2: 0.3 });
</script>

<script lang="ts">
  import { anchorCell } from "$lib/campaign-submit.ts";
  import { usesOmr } from "$lib/campaign-init.ts";
  import { commentAnchor } from "$lib/campaign-tables.ts";
  import PageState from "$lib/components/PageState.svelte";
  import { page } from "$app/state";
  import { onDestroy, type Snippet } from "svelte";
  import { recordCampaignTitle } from "$lib/campaign-title.svelte.ts";
  import { auth, forge } from "$lib/auth.svelte.ts";
  import { setupServices } from "$lib/corrector-services.ts";
  import type { FacsimileTaskData } from "$lib/commands.ts";
  import { provider } from "$lib/forge/config.ts";
  import type { ForgeClient } from "$lib/forge/types.ts";
  import { createOmrClient } from "$lib/omr-client.ts";
  import PreTaskStatus from "$lib/components/PreTaskStatus.svelte";
  import type { CommentRow } from "$lib/campaign-tables.ts";
  import {
    DOCKED_QUERY,
    PANEL_MIN_REVIEW,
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
  import { SetupSubmission } from "$lib/setup-submission.svelte.ts";
  import SetupSourcePane from "$lib/components/setup/SetupSourcePane.svelte";
  import SetupPreviewPane from "$lib/components/setup/SetupPreviewPane.svelte";
  import SetupSummary from "$lib/components/setup/SetupSummary.svelte";
  import SetupForm from "$lib/components/setup/SetupForm.svelte";
  import SetupSteps from "$lib/components/setup/SetupSteps.svelte";
  import SetupFooter from "$lib/components/setup/SetupFooter.svelte";
  import { commands, invoke } from "$lib/commands.ts";
  import { DefinitionStarts } from "$lib/setup/definition-starts.svelte.ts";
  import { EncodingStaves } from "$lib/setup/encoding-staves.svelte.ts";
  import PageNav from "$lib/components/PageNav.svelte";
  import StaffPick from "$lib/components/setup/StaffPick.svelte";
  import { startName } from "$lib/setup/segment-definitions.ts";
  import SegmentNext from "$lib/components/SegmentNext.svelte";
  import SegmentStepList from "$lib/components/SegmentStepList.svelte";
  import { SegmentSteps } from "$lib/segment-steps.svelte.ts";
  import { scopeText, segmentAt, segmentScopes } from "$lib/zones/segments.ts";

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
        // the transcription; saved work, and submitted work a change request
        // is open for, holds the values entered.
        const editing = d.holdsLock && d.status === "encoding_required";
        const fresh =
          editing && !d.workSource && session.openRequests.length === 0;
        const transcribed = usesOmr(d.preparation);
        if (
          !defs.load(
            d,
            editing ? d.proposal : null,
            transcribed,
            d.encoding,
            fresh,
          )
        ) {
          editor.model.load(d);
          return;
        }
        segSteps.load({
          steps: scopes,
          ...session.stepsRecord(),
          noted: requested,
        });
        openStart(segSteps.open);
      },
      // A claim of an OMR piece's setup task continues into the piece's
      // recognition in the same overlay.
      afterClaim(f, d) {
        if (!(d.preparation === "omr" && session.canEdit)) return null;
        editor.recognition.recognisedFor = taskId;
        return editor.recognition.steps(servicesFor(f, d), d);
      },
    },
  );
  const runner = session.runner;
  const data = $derived(session.data);
  // The score definition of a piece divided by segment (`scoredef`) edits
  // every definition of the piece, with the segments one starts in as steps;
  // false for the piece's score setup and before the task is loaded. The
  // loaded hook runs after session.data is set.
  const bySegment = $derived(data?.locator === "scoredef");
  // The recognition service's calls stop when the page goes away.
  const omrStop = new AbortController();
  onDestroy(() => omrStop.abort());
  // The setup's network work on this task.
  const servicesFor = (f: ForgeClient, d: FacsimileTaskData) =>
    setupServices({
      forge: f,
      data: d,
      owner: session.campaign.owner,
      repo: session.campaign.repo,
      repoId: session.campaign.repoId,
      omrClient: () =>
        createOmrClient(provider.brokerUrl, { signal: omrStop.signal }),
    });
  // The setup: its working copy, preview, group marking, staff list and
  // recognition.
  const editor: SetupEditor = new SetupEditor({
    data: () => data,
    canEdit: () => canEdit,
    runner,
    taskId: () => taskId,
    services: () => {
      const f = forge();
      return f && data ? servicesFor(f, data) : null;
    },
    picking: () => reviewAsking,
    pickStaff: (i) => pickStaff(i),
    // A score definition by segment saves the values of its starts.
    draft: () => {
      if (!bySegment) submission.saveDraft();
      else if (session.canEdit && defs.starts.length > 0)
        session.draft({ definitions: defs.draftValues });
    },
    measure: () => staves.place ?? defs.current?.at ?? null,
    changeDef: () => defs.changeDef,
    music: () => staves.music,
    tall: () => docked && encoded,
    restaffed: (from) => defs.restaff(from),
  });
  const { model, preview, marking, staffList, recognition } = editor;
  const defs = new DefinitionStarts(model, () => bySegment);
  // The staves of the piece's uploaded encoding, checked with the measure
  // shown and its music.
  const staves: EncodingStaves = new EncodingStaves(model, defs, staffList, {
    data: () => data,
    unnamed: () => docked,
  });
  const encoded = $derived(defs.movement !== null);
  const encoding = $derived(encoded ? staves : null);
  function showMeasure(i: number) {
    staves.shown = i;
    editor.anchorPage = null;
    sheetOpen = false;
  }
  // The segments a definition starts in, and the open one.
  const segSteps = new SegmentSteps();
  const scopes = $derived(
    data ? segmentScopes(defs.segments, data.model.pages) : [],
  );
  const openId = $derived(segSteps.current?.id ?? "");
  // The starts of the open segment, by their indexes, and their entries in
  // the list of its parts.
  const startsHere = $derived(defs.startsIn(openId));
  const startEntries = $derived(
    startsHere.map((i) => ({
      name: startName(defs.starts[i]),
      short: `Measure ${defs.starts[i].label}`,
      kind: defs.starts[i].kind,
    })),
  );
  const nested = $derived(segSteps.steps.length > 1);
  function pickStart(i: number) {
    defs.select(i);
    staves.shown = defs.starts[i].measure;
    staves.picked = null;
    editor.anchorPage = null;
    editor.goStep(1);
  }
  // The first definition of segment `i`.
  function openStart(i: number) {
    const [first] = defs.startsIn(segSteps.steps[i]?.id ?? "");
    if (first !== undefined) pickStart(first);
  }
  function openSegment(i: number) {
    segSteps.go(i);
    openStart(i);
  }
  const nextSegment = $derived.by(() => {
    const i = segSteps.next;
    return i === null
      ? null
      : { label: segSteps.steps[i].label, go: () => openSegment(i) };
  });
  // The next definition of the open segment, by its index.
  const nextHere = $derived(startsHere[startsHere.indexOf(defs.selected) + 1]);
  // Goes to the definition the submission is refused for; undefined while it
  // is shown.
  const showProblem = $derived.by(() => {
    const at = defs.problem?.at;
    if (at === undefined || at === defs.selected) return undefined;
    return () => {
      segSteps.go(
        segSteps.steps.findIndex((s) => s.id === defs.starts[at].segment),
      );
      pickStart(at);
    };
  });
  const extentOf = (id: string) => {
    const s = scopes.find((s) => s.id === id);
    return s && data ? scopeText(s, data.model.pages) : "";
  };
  // The segments the change request names, and those with a note in the
  // reviewer's open form.
  const segmentFor = (anchor: { page: string; measure_start: string }) =>
    data && segmentAt(scopes, data.model.pages, anchor);
  const requested = $derived(
    session.openRequests.flatMap((r) => segmentFor(r)?.id ?? []),
  );
  let writing = $state<string[]>([]);
  const noted = $derived(session.footerMode === "review" ? writing : requested);
  const scope = $derived(session.pieceName || campaign);
  const firstMeasure = $derived(editor.firstMeasure);
  const anchorPage = $derived(editor.anchorPage);
  const shownPage = $derived(editor.shownPage);
  const setupStep = $derived(editor.step);
  const markable = $derived(editor.markable);
  const goStep = editor.goStep;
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
  // A comment anchor shows its page whole until the fit button returns.
  function showAnchorFor(c: CommentRow) {
    const id = segmentFor(c)?.id;
    const i = segSteps.steps.findIndex((s) => s.id === id);
    if (i >= 0 && i !== segSteps.open) openSegment(i);
    const p = commentAnchor(c).page - 1;
    editor.anchorPage =
      data && p >= 0 && p < data.model.pages.length ? p : null;
  }
  // The anchor a change request opens with: the page shown, and the measure
  // the selected definition starts at.
  const reviewPrefill = () => ({
    page: String((defs.current?.at.page ?? shownPage) + 1),
    m1: anchorCell(defs.current?.label ?? ""),
    m2: "",
  });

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
  const submission = new SetupSubmission(
    session,
    () => taskId,
    model,
    recognition,
  );
  // A score definition by segment submits the values of its starts.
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
  // The staff picked in the preview of a docked view.
  const pickable = $derived(
    docked && encoded && !defs.change && editor.step === 1,
  );
  $effect(() => {
    preview.pickedStaff = pickable ? staves.picked : null;
  });
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === "Escape" && marking.markFrom !== null) marking.clearMark();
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
  data-stage="pre"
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
      <div class="runrow"><TaskRunState task={taskId} {repoId} pill /></div>
      {#if encoded && !docked}
        <div class="measurenav">{@render measureNav()}</div>
      {/if}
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
              : defs.current
                ? `measure ${defs.current.label}`
                : undefined}
            onfit={() => (editor.anchorPage = null)}
            align={preview.align}
            {desk}
            bind:split={() => split[setupStep], (v) => (split[setupStep] = v)}
            bind:facsW={preview.facsW}
            bind:facsH={preview.facsH}
          />
        {/if}
        <SetupPreviewPane
          {preview}
          meterValid={defs.change ? defs.change.meterValid : model.meterValid}
          groupsValid={model.groupsValid}
          {markable}
          picking={reviewAsking}
          lit={marking.lit}
          onpointerdown={(e) => marking.sheetDown(e)}
          onpointermove={(e) => marking.sheetMove(e)}
          onclick={(e) => {
            if (!pickable || reviewAsking) return marking.sheetClick(e);
            const i = preview.staffAt(e.clientY);
            staves.picked = i === staves.picked ? null : i;
          }}
          label={encoded
            ? docked
              ? "Preview"
              : "Preview · with the encoding's music"
            : undefined}
          empty={staves.empty}
          tall={docked && encoded}
          {pickable}
        />
      </div>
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

    {#snippet measureBar()}
      <div class="measurenav">{@render measureNav()}</div>
    {/snippet}

    <!-- The setup form, in the side panel's Setup tab. -->
    {#snippet setupForm()}
      {#if !holds && !defs.change && encoding && compact && !reviewAsking}
        <StaffPick
          {model}
          {encoding}
          canEdit={false}
          {tapWord}
          onlist={() => (sheetOpen = true)}
          onedit={() => {}}
        />
      {:else if !holds && !defs.change}
        <SetupSummary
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
          {model}
          {staffList}
          {marking}
          {preview}
          {canEdit}
          stavesFixed={data?.stavesFixed}
          {docked}
          step={setupStep}
          ongo={goStep}
          {markable}
          {compact}
          {tapWord}
          change={defs.change}
          stepsAbove={bySegment}
          {encoding}
          onlist={() => (sheetOpen = true)}
          onshow={showMeasure}
        />
      {/if}
    {/snippet}

    <!-- The definitions of the open segment. -->
    {#snippet parts()}
      <SetupSteps
        step={setupStep}
        staves={model.staves.length}
        groups={model.groups.length}
        ongo={goStep}
        starts={startEntries}
        selected={startsHere.indexOf(defs.selected)}
        onpick={(i) => pickStart(startsHere[i])}
        showSteps={canEdit}
        {docked}
        {nested}
      />
    {/snippet}

    <!-- The task tools: the segments as steps or the setup's steps, and
         transcribing failed staves again (an OMR-prepared piece). -->
    {#snippet tools()}
      {#if bySegment}
        <SegmentStepList
          steps={segSteps}
          extent={extentOf}
          content={defs.summary}
          {noted}
          {docked}
          summary={!sheetOpen}
          onopen={openSegment}
          onlist={(open) => (sheetOpen = open)}
          {parts}
        />
      {:else if !docked}<SetupSteps
          step={setupStep}
          staves={model.staves.length}
          groups={model.groups.length}
          ongo={goStep}
          showSteps={canEdit}
        />{/if}
      {#if recognition.omr && canEdit && recognition.result && recognition.result.failed.length > 0}
        <button
          type="button"
          class="btn btn-small"
          onclick={() => recognition.recognise()}
          disabled={busy}
          title="Run the staff model again on the {recognition.result.failed
            .length} staves it could not transcribe"
        >
          Transcribe failed staves again
        </button>
      {/if}
    {/snippet}

    <!-- The task's action at the panel's bottom. -->
    {#snippet status()}
      <PreTaskStatus {session} />
    {/snippet}

    {#snippet footer()}
      <SetupFooter
        {status}
        {model}
        {recognition}
        {canEdit}
        {busy}
        checking={(submission.submitting || submittingDefs) &&
          runner.busy &&
          !runner.overlay}
        step={setupStep}
        ongo={goStep}
        onsubmit={bySegment ? submitDefinitions : submission.submit}
        change={defs.change}
        next={defs.starts[nextHere]?.label ?? null}
        onnext={() => pickStart(nextHere)}
        nextSegment={canEdit ? nextSegment : null}
        problem={defs.problem?.text ?? null}
        onshow={showProblem}
      />
    {/snippet}

    <!-- Approve's place until every segment was opened: the next one. -->
    {#snippet reviewNext()}
      {#if nextSegment}
        <SegmentNext segment={nextSegment} action="Approve" />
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
          measures={false}
          staffs
          {staffPick}
          bind:asking={reviewAsking}
          places={segSteps.steps}
          place={openId}
          bind:noted={writing}
          approveBlock={nextSegment
            ? "Open every segment before approving."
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
          {campaign}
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
        review={data?.status === "validation_required"}
        done={data?.status === "completed"}
        {viewer}
        {runner}
        bind:panel={sidePanel}
        minWidth={session.reviewSub !== undefined
          ? PANEL_MIN_REVIEW
          : undefined}
        {taskBox}
        tools={canEdit || nested || startEntries.length > 1 ? tools : undefined}
        requestHere={nested ? (r) => segmentFor(r)?.id === openId : undefined}
        selection={setupForm}
        selectionLabel="Setup"
        selectionActive={canEdit || (docked && encoded)}
        bar={encoded ? measureBar : undefined}
        bind:tab={panelTab}
        bind:open={sheetOpen}
        footer={session.footerMode === "edit"
          ? footer
          : session.footerMode === "review"
            ? reviewFooter
            : undefined}
        onanchor={showAnchorFor}
        oncomment={(...args) => session.postComment(...args)}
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
  /* The source's first measure on the left, the preview of the setup
     beside it, both at the work area's full height, the divider (.pane-grip
     in ui.css) between them. */
  /* The measure shown, above the page and the preview, or at the top of the
     docked sheet. */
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
  @media (orientation: portrait) and (max-width: 1100px) {
    .desk {
      padding: 8px;
    }
  }
  /* Banner styles are shared app-wide in ui.css. */
</style>
