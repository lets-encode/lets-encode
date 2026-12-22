<script module lang="ts">
  // The source side's share of the work area's width in each step, kept
  // across tasks for the session, as the wizard keeps its panes' sizes. Step
  // 2 gives the preview, where the groups are marked, most of the width.
  const split = $state<Record<1 | 2, number>>({ 1: 0.5, 2: 0.3 });
</script>

<script lang="ts">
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
  import { scoreDefTaskSegment, taskScope } from "$lib/campaign-graph.ts";
  import { DefinitionStarts } from "$lib/setup/definition-starts.svelte.ts";
  import { startName } from "$lib/setup/segment-definitions.ts";

  // The URL carries the campaign name and task; the repo is resolved from the
  // name (name → stable repo id → current owner/name) — see resolveCampaign.
  const campaign = $derived(page.params.campaign!);
  const taskId = $derived(page.params.task!);

  const session: PreTaskSession = new PreTaskSession(
    () => campaign,
    () => taskId,
    {
      loaded(d) {
        // An unsaved task starts from the uploaded encoding's values.
        const starting =
          d.holdsLock && d.status === "encoding_required" && !d.workSource;
        editor.model.load(d, defs.load(d, starting ? d.proposal : null));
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
  // A segment's score definition task (`scoredef-<segment id>`) edits the
  // definitions that start in the segment; null for the piece's score
  // setup and before the task is loaded. The loaded hook runs after
  // session.data is set.
  const segmentId = $derived(data ? scoreDefTaskSegment(data) : null);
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
    // A segment's score definition task saves the values of its starts.
    draft: () => {
      if (segmentId === null) submission.saveDraft();
      else if (session.canEdit && defs.starts.length > 0)
        session.draft({ definitions: defs.values });
    },
    measure: () => defs.current?.at ?? null,
    changeDef: () => defs.changeDef,
  });
  const { model, preview, marking, staffList, recognition } = editor;
  const defs = new DefinitionStarts(model, () =>
    data && segmentId !== null
      ? { segment: segmentId, name: taskScope(data.locator) }
      : null,
  );
  // The step list's entries for a segment's definition starts.
  const startEntries = $derived(
    defs.starts.map((s) => ({ name: startName(s), kind: s.kind })),
  );
  function pickStart(i: number) {
    defs.selected = i;
    editor.anchorPage = null;
    marking.clearMark();
  }
  // The heading's scope: the segment's name, else the piece's.
  const scope = $derived(
    segmentId === null ? session.pieceName || campaign : defs.name,
  );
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
    const p = commentAnchor(c).page - 1;
    editor.anchorPage =
      data && p >= 0 && p < data.model.pages.length ? p : null;
  }
  // The anchor a change request opens with: the page shown.
  const reviewPrefill = () => ({ page: String(shownPage + 1), m1: "", m2: "" });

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
  // A segment's score definition task submits the values of its starts.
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
  onkeydown={(e) => {
    if (e.key === "Escape" && marking.markFrom !== null) marking.clearMark();
  }}
/>

<svelte:head>
  <title
    >Score definition · {scope}{segmentId !== null && session.pieceName
      ? ` · ${session.pieceName}`
      : ""} · Let's Encode!</title
  >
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
      <div class="desk" bind:this={desk}>
        {#if firstMeasure && data.imageUrls[shownPage]}
          <SetupSourcePane
            url={data.imageUrls[shownPage]}
            page={data.model.pages[shownPage]}
            {shownPage}
            {firstMeasure}
            {anchorPage}
            measureName={defs.current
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
          groupsValid={defs.change && !defs.holdsMovement
            ? true
            : model.groupsValid}
          {markable}
          picking={reviewAsking}
          lit={marking.lit}
          onpointerdown={(e) => marking.sheetDown(e)}
          onpointermove={(e) => marking.sheetMove(e)}
          onclick={(e) => marking.sheetClick(e)}
        />
      </div>
      <DraftBubble {session} />
    </div>

    <!-- The setup form, in the side panel's Setup tab. -->
    {#snippet setupForm()}
      {#if !holds && !defs.change}
        {#if docked && startEntries.length > 1}<SetupSteps
            step={setupStep}
            staves={model.staves.length}
            groups={model.groups.length}
            ongo={goStep}
            starts={startEntries}
            selected={defs.selected}
            onpick={pickStart}
            showSteps={false}
          />{/if}
        <SetupSummary
          {model}
          {preview}
          {marking}
          picking={reviewAsking}
          onpickstaff={pickStaff}
          onpickgroup={pickGroup}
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
          starts={startEntries}
          selected={defs.selected}
          onpick={pickStart}
        />
      {/if}
    {/snippet}

    <!-- The task tools: the setup's steps, and transcribing failed
         staves again (an OMR-prepared piece). -->
    {#snippet tools()}
      {#if !docked}<SetupSteps
          step={setupStep}
          staves={model.staves.length}
          groups={model.groups.length}
          ongo={goStep}
          starts={startEntries}
          selected={defs.selected}
          onpick={pickStart}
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
        onsubmit={segmentId === null ? submission.submit : submitDefinitions}
        change={defs.change}
        next={defs.starts[defs.selected + 1]?.label ?? null}
        onnext={() => pickStart(defs.selected + 1)}
        problem={defs.problem}
        ready={defs.ready}
      />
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
          onvalidate={(sub, verdict, comment) =>
            session.validate(sub, verdict, comment)}
          onreviewedit={(sub, comment) => session.reviewEdit(sub, comment)}
          onabandon={(sub) => session.abandon(sub)}
        />
      {/if}
    {/snippet}

    <!-- The last command's result, in the task box. -->
    {#snippet resultNote()}
      <RunnerBanner {runner} surface="inline" />
    {/snippet}

    <!-- A segment's task box is named as the heading above: by the
         segment's label where it has one. -->
    {#snippet taskBox(headAction: Snippet | undefined)}
      {#if session.card}
        <PreTaskBox
          {session}
          {campaign}
          card={segmentId === null ? session.card : { ...session.card, scope }}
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
        tools={canEdit || startEntries.length > 1 ? tools : undefined}
        selection={setupForm}
        selectionLabel="Setup"
        selectionActive={canEdit}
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
