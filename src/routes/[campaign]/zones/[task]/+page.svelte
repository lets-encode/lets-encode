<script lang="ts">
  import PageState from "$lib/components/PageState.svelte";
  import { onDestroy, tick, untrack, type Snippet } from "svelte";
  import { page } from "$app/state";
  import { recordCampaignTitle } from "$lib/campaign-title.svelte.ts";
  import { auth, forge } from "$lib/auth.svelte.ts";
  import { anchorCell, MAX_ANCHOR_LENGTH } from "$lib/campaign-submit.ts";
  import { correctorServices } from "$lib/corrector-services.ts";
  import type { ForgeClient } from "$lib/forge/types.ts";
  import type { FacsimileTaskData } from "$lib/commands.ts";
  import AbandonButton from "$lib/components/AbandonButton.svelte";
  import ClaimFooter from "$lib/components/ClaimFooter.svelte";
  import { commands, invoke } from "$lib/commands.ts";
  import type { CommandContext, Result } from "$lib/commands.ts";
  import {
    isReviewed,
    isSegmentTask,
    taskDescription,
  } from "$lib/campaign-graph.ts";
  import { planSegmentTasks } from "$lib/campaign-plan.ts";
  import { PANEL_MIN_TOOLS, readSidePanel } from "$lib/side-panels.ts";
  import LoadingOverlay from "$lib/components/LoadingOverlay.svelte";
  import RunnerBanner from "$lib/components/RunnerBanner.svelte";
  import TaskPageSidePanel from "$lib/components/TaskPageSidePanel.svelte";
  import TaskRunState from "$lib/components/TaskRunState.svelte";
  import PreTaskBox from "$lib/components/PreTaskBox.svelte";
  import ReviewActions from "$lib/components/ReviewActions.svelte";
  import DraftBubble from "$lib/components/DraftBubble.svelte";
  import { PreTaskSession } from "$lib/pre-task-session.svelte.ts";
  import { createOmrClient } from "$lib/omr-client.ts";
  import { provider, omr as omrModels } from "$lib/forge/config.ts";
  import { Corrector } from "$lib/zones/corrector.svelte.ts";
  import {
    LAYOUT_TASK_STEPS,
    type LayoutStep,
  } from "$lib/zones/layout-steps.svelte.ts";
  import { usesOmr } from "$lib/campaign-init.ts";
  import { NARROW_TOOL } from "$lib/zones/page-view.svelte.ts";
  import ZoneToolbar from "$lib/components/zones/ZoneToolbar.svelte";
  import ZoneViewerToolbar from "$lib/components/zones/ZoneViewerToolbar.svelte";
  import ZoneDesk from "$lib/components/zones/ZoneDesk.svelte";
  import EncodingBoxes from "$lib/components/zones/EncodingBoxes.svelte";
  import ZoneSteps from "$lib/components/zones/ZoneSteps.svelte";
  import SegmentOutline from "$lib/components/zones/SegmentOutline.svelte";
  import ShortStaves from "$lib/components/zones/ShortStaves.svelte";
  import SegmentNext from "$lib/components/SegmentNext.svelte";
  import SegmentStepList from "$lib/components/SegmentStepList.svelte";
  import {
    pagePart,
    partPage,
    SegmentSteps,
  } from "$lib/segment-steps.svelte.ts";
  import { lookAt, pagesWord } from "$lib/zones/submission.ts";
  import { markNames } from "$lib/zones/measures.ts";
  import { scopeText, segmentAt } from "$lib/zones/segments.ts";
  import ZoneSelection from "$lib/components/zones/ZoneSelection.svelte";
  import ZoneFooter from "$lib/components/zones/ZoneFooter.svelte";
  import ZoneLoupe from "$lib/components/zones/ZoneLoupe.svelte";
  import { toPageModels } from "$lib/zones/edit-pages.ts";
  import { boxPlace, unitPlace } from "$lib/zones/staff-place.ts";
  import type { NamingUnit } from "$lib/instrument-naming.ts";

  // The URL carries the campaign name and task; the repo is resolved from the
  // name (name → stable repo id → current owner/name) — see resolveCampaign.
  const campaign = $derived(page.params.campaign!);
  const taskId = $derived(page.params.task!);

  const session: PreTaskSession = new PreTaskSession(
    () => campaign,
    () => taskId,
    {
      loaded(d) {
        pickedUnit = null;
        segSteps.load({
          steps: (d.segments ?? []).map((s) => ({
            ...s,
            parts: Array.from({ length: s.pages[1] - s.pages[0] + 1 }, (_, i) =>
              pagePart(s.pages[0] + i),
            ),
          })),
          ...session.stepsRecord(),
          noted: requested,
        });
        c.load(d, d.holdsLock && d.status === "encoding_required");
      },
      // A claim of an OMR-prepared piece whose score carries no zones yet
      // continues into layout detection in the same overlay.
      afterClaim(f, d) {
        if (!detection.needsDetection()) return null;
        detection.detectedFor = taskId;
        return detection.detectSteps(servicesFor(f, d));
      },
    },
  );
  const runner = session.runner;
  // The recognition service's calls stop when the page goes away.
  const omrStop = new AbortController();
  onDestroy(() => omrStop.abort());
  const omrClient = () =>
    createOmrClient(provider.brokerUrl, { signal: omrStop.signal });
  const data = $derived(session.data);
  // The correction's network work on this task.
  const servicesFor = (f: ForgeClient, d: FacsimileTaskData) =>
    correctorServices({
      forge: f,
      data: d,
      owner,
      repo,
      repoId,
      taskId,
      omrClient,
    });
  const services = () => {
    const f = forge();
    return f && data ? servicesFor(f, data) : null;
  };
  const tables = $derived(session.tables);
  $effect(() => {
    if (tables) recordCampaignTitle(campaign, tables.title);
  });
  const canEdit: boolean = $derived(session.canEdit);
  const busy = $derived(session.busy);
  const owner = $derived(session.campaign.owner);
  const repo = $derived(session.campaign.repo);
  const repoId = $derived(session.campaign.repoId);
  const viewer = $derived(session.viewer);
  // The task's kind: measure correction, for an OMR-prepared piece the staff
  // layout and the staff naming, the segmentation, which sets the movements and
  // sections on the measures, or the repeats and endings, whose steps are the
  // segments.
  const segments = $derived(data?.segments ?? null);
  const segSteps = new SegmentSteps();
  const segment = $derived(
    segments?.find((s) => s.id === segSteps.current?.id) ?? null,
  );
  const locator = $derived(data?.locator ?? session.card?.locator ?? null);
  const taskTitle = $derived(locator ? taskDescription(locator) : "");
  const layoutSteps: LayoutStep[] = $derived(
    data && usesOmr(data.preparation)
      ? (LAYOUT_TASK_STEPS[data.locator] ?? [])
      : [],
  );
  const omr = $derived(layoutSteps.length > 0);
  const segmentation = $derived(data?.locator === "segmentation");
  const repeats = $derived(data?.locator === "repeats");
  // Measures are selected, not edited: no box is drawn or changed.
  const locked = $derived(segmentation || repeats);
  const marks = $derived(repeats);
  // Docked as a sheet, whether the side panel is open: closed, the outline
  // is one line.
  let sheetOpen = $state(false);
  // The segmentation's list below the selected measure, beside the pages.
  let segmentList = $state<ReturnType<typeof SegmentOutline>>();
  const naming = $derived(layoutSteps.includes(4));
  const c: Corrector = new Corrector({
    data: () => data,
    omr: () => omr,
    naming: () => naming,
    steps: () => layoutSteps,
    segmentation: () => segmentation,
    segments: () => segments,
    segment: () => segment,
    canEdit: () => canEdit,
    runner,
    taskId: () => taskId,
    services,
    layoutModel: omrModels.layoutModel,
  });
  const { steps, model, ed, view, sel, instruments, transcriber, detection } =
    c;
  const coarse = $derived(c.coarse);
  // The pages of the open segment in view; and those not shown yet, 0-based.
  $effect(() => {
    void segSteps.current;
    const shown = view.shownPages.map(pagePart);
    untrack(() => segSteps.show(shown));
  });
  const unseen = $derived(segSteps.missing(segSteps.open).map(partPage));
  const submitBlock = $derived(c.submitBlock ?? lookAt(unseen));
  // The instruments step's two parts, switched in the side panel and from
  // the footer by an editor.
  const systems = $derived(
    canEdit
      ? {
          fixed: instruments.shownNamed.fixed,
          block: instruments.firstBlock,
          onfix: instruments.naming4.fix,
        }
      : null,
  );
  // How many tasks the segments get once the segmentation is accepted, from
  // the plan the coordinator makes then; null without the tables or a plan.
  const segmentTasks = $derived.by(() => {
    if (!segmentation || !tables || !data) return null;
    const { fragment } = data;
    const { rows, validationColumns } = tables;
    const plan = planSegmentTasks(
      tables.taskDefs,
      { header: [], validationColumns, rows },
      tables.locks,
      tables.history,
      fragment,
      model.outline.segments,
      taskId,
    );
    return plan.ok
      ? plan.tasks.filter(
          (r) =>
            r.fragment === fragment &&
            r.subtask_id === "" &&
            isSegmentTask(r.locator),
        ).length
      : null;
  });
  // The segments the change request names, and those with a note in the
  // reviewer's open form.
  const segmentFor = (anchor: { page: string; measure_start: string }) =>
    segments && segmentAt(segments, model.pages, anchor);
  const requested = $derived(
    session.openRequests.flatMap((r) => {
      const found =
        data?.segments && segmentAt(data.segments, data.model.pages, r);
      return found ? [found.id] : [];
    }),
  );
  let writing = $state<string[]>([]);
  const noted = $derived(session.footerMode === "review" ? writing : requested);
  function openSegment(i: number) {
    if (i === segSteps.open) return;
    segSteps.go(i);
    c.segmentOpened();
  }
  const showUnseen = () => view.showPage(unseen[0]);
  const nextSegment = $derived.by(() => {
    const i = segSteps.next;
    return i === null
      ? null
      : { label: segSteps.steps[i].label, go: () => openSegment(i) };
  });
  // Goes to the measure whose ending is refused; undefined while it is
  // selected.
  const showProblem = $derived.by(() => {
    const problem = c.segmentProblem;
    if (!problem) return undefined;
    const { p, z } = problem.measure;
    const { selected } = sel;
    if (
      problem.segment === segSteps.open &&
      selected?.p === p &&
      selected.z === z
    )
      return undefined;
    return async () => {
      openSegment(problem.segment);
      await tick();
      sel.showMeasure({ p, z });
    };
  });
  const wrong = $derived(
    c.segmentProblems.map(({ segment }) => segSteps.steps[segment]?.id),
  );
  // What a review still has to look at before the approval.
  const reviewStep = $derived(
    unseen.length
      ? { label: pagePart(unseen[0]), go: showUnseen }
      : (nextSegment ?? c.reviewNext),
  );
  // What a segment holds, or the pages of it not shown yet, for the step list.
  const marksIn = (id: string) => {
    const left = segSteps.missing(
      segSteps.steps.findIndex((step) => step.id === id),
    );
    if (left.length) return `${pagesWord(left.map(partPage))} not seen yet`;
    const s = segments?.find((s) => s.id === id);
    const n = model.pages
      .flatMap((pg) => pg.zones)
      .slice(s?.from, s?.to)
      .reduce((n, zone) => n + markNames(zone).length, 0);
    return n ? `${n} mark${n === 1 ? "" : "s"}` : "no marks";
  };
  const extentOf = (id: string) => {
    const s = segments?.find((s) => s.id === id);
    return s ? scopeText(s, model.pages) : "";
  };
  // Where a new note of a change request starts: the selected measure, in
  // the repeats and endings else the segment's first.
  function notePlace() {
    const at = sel.reviewPrefill();
    if (segment && !at.m1) {
      const zones = model.pages.flatMap((pg) => pg.zones);
      const first = zones[segment.from];
      at.page = String(segment.pages[0] + 1);
      at.m1 = first.override ?? first.label;
    }
    return {
      ...at,
      m1: anchorCell(at.m1),
      m2: anchorCell(at.m2),
      ...(staffPick && { page: staffPick.page, staff: staffPick.text }),
    };
  }
  // A change request on the staff layout or the staff naming names a staff:
  // the selected box, or the staff a reviewer picked beside the names.
  const onStaves = $derived(layoutSteps.includes(1) || naming);
  let pickedUnit = $state.raw<NamingUnit | null>(null);
  const staffPick = $derived.by(() => {
    if (!onStaves) return null;
    if (steps.step4) {
      if (!pickedUnit) return null;
      const { page } = pickedUnit;
      const pg = instruments.namingModels[page];
      return {
        page: String(page + 1),
        text: unitPlace(instruments.shownNamed, pg, pickedUnit),
      };
    }
    const at = sel.selectedItem;
    if (!at) return null;
    const [pg] = toPageModels([model.pages[at.p]], true);
    return { page: String(at.p + 1), text: boxPlace(pg, steps.tool, at.z) };
  });
  // The selected box's page, and its number where it is a measure.
  const measurePick = $derived.by(() => {
    if (!sel.selected) return null;
    const m = anchorCell(sel.selectedLabel);
    return { page: String(sel.selected.p + 1), m1: m, m2: m };
  });
  const boxName = $derived(c.boxName);
  const setLayoutStep = c.setLayoutStep;
  // The side panel's tab; selecting a box shows its controls.
  let panelTab = $state<"selection" | "comments">("selection");
  // A comment button counts up to open the panel's comment field.
  let compose = $state(0);

  // While the task is held, its boxes are saved as a draft after each pause
  // in editing. A drag in progress (ed.dragging) defers it to the drag's end,
  // so the score is not serialised on every pointer move.
  $effect(() => {
    if (ed.dragging || !session.canEdit || model.pages.length === 0) return;
    session.draft(c.draft());
  });

  const submit = () =>
    run(
      (ctx) =>
        omr
          ? invoke(
              commands.submitOmrLayout,
              { task_id: taskId, ...c.layoutSubmission() },
              ctx,
            )
          : invoke(
              segmentation
                ? commands.submitSegmentation
                : repeats
                  ? commands.submitRepeats
                  : commands.submitZones,
              { task_id: taskId, pages: c.pageModels() },
              ctx,
            ),
      { overviewOnSuccess: true },
    );

  const run = (
    command: (c: CommandContext) => Promise<Result>,
    opts?: { overviewOnSuccess?: boolean },
  ) => session.run(command, opts);

  // ------------------------------------------------------------- comments
  // The side panel beside the tool. Posting and resolving refresh the tables
  // only: a full reload would discard unsubmitted zone edits.
  // It opens no wider than leaves the tool column
  // NARROW_TOOL wide (plus .main's 32px side padding and the panel's 16px
  // outer margin), so a width kept from a wider window does not give a
  // tablet the phone toolbar; a window too narrow for both gets the panel
  // at PANEL_MIN_TOOLS. The kept width itself is unchanged.
  const keptPanel = readSidePanel();
  const besideMax = window.innerWidth - NARROW_TOOL - 48;
  let sidePanel = $state({
    ...keptPanel,
    width: Math.max(PANEL_MIN_TOOLS, Math.min(keptPanel.width, besideMax)),
  });
</script>

<svelte:head>
  <title
    >{taskTitle ? `${taskTitle} · ` : ""}{session.pieceName || campaign} · Let's Encode!</title
  >
</svelte:head>

<svelte:window onpointerdown={c.closeViewOutside} onkeydown={c.keydown} />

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
      coarse &&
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
    <PageState loading="the facsimile" />
  {:else if session.loadError}
    <PageState error={session.loadError} onretry={() => session.load()} />
  {:else if data}
    <div class="workmain main">
      <h1 class="vh">{taskTitle} · {session.pieceName || campaign}</h1>
      <ZoneToolbar
        {view}
        bar={toolbar}
        step4={steps.step4}
        {canEdit}
        {coarse}
        {boxName}
        omr={layoutSteps.includes(1)}
        {segmentation}
        {repeats}
        bind:helpOpen={c.helpOpen}
        bind:viewOpen={c.viewOpen}
      />
      <!-- In the panel's task box; a closed sheet hides that. -->
      {#if view.docked}
        <div class="runrow"><TaskRunState task={taskId} {repoId} /></div>
      {/if}

      <ZoneDesk
        editor={ed}
        {model}
        {view}
        {sel}
        {instruments}
        tool={steps.tool}
        step4={steps.step4}
        {canEdit}
        {coarse}
        {locked}
        {segmentation}
        {marks}
        measuresBehind={!layoutSteps.includes(3)}
        picked={pickedUnit}
        onpick={session.footerMode === "review"
          ? (unit) => (pickedUnit = unit)
          : undefined}
      />
      <DraftBubble {session} />
    </div>

    <!-- The page toolbar: above or below the pages, or at the top of the
         side panel docked as a sheet on a phone (inSheet). -->
    {#snippet toolbar(narrow: boolean)}
      <ZoneViewerToolbar
        {narrow}
        editor={ed}
        {view}
        total={model.pages.length}
        {canEdit}
        {coarse}
        {boxName}
        step4={steps.step4}
        {locked}
        onundo={sel.undo}
        onredo={sel.redo}
        bind:helpOpen={c.helpOpen}
        bind:viewOpen={c.viewOpen}
      />
    {/snippet}

    {#snippet sheetBar()}
      <div class="sheetbar">
        {@render toolbar(true)}
      </div>
    {/snippet}

    <!-- The marks of the open segment: below the selected measure, whose
         controls keep their place while the list grows; in a sheet below the
         segment's step. -->
    {#snippet marksList()}
      <SegmentOutline
        {model}
        {sel}
        {canEdit}
        summary={view.docked && !sheetOpen}
        onlist={() => (sheetOpen = true)}
        repeats
        several={segSteps.steps.length > 1}
        nested={segSteps.steps.length > 1 && view.docked}
      />
    {/snippet}

    <!-- What the pages of the measure correction and the staff layout offer or
         warn of; it comes and goes with the boxes. -->
    {#snippet boxNotes()}
      {#if canEdit}<EncodingBoxes editor={ed} {model} {view} />{/if}
      {#if layoutSteps.includes(1) && steps.layoutStep === 1}
        <ShortStaves editor={ed} {model} {view} {canEdit} />
      {/if}
    {/snippet}

    <!-- The task tools in the side panel: the segments (a segmentation), the
         segments as steps (the repeats and endings), the layout steps (an
         OMR-prepared piece) or the counts. Beside the pages they keep their
         height, and what grows with the work stands below the selection. -->
    {#snippet tools()}
      {#if repeats}
        <SegmentStepList
          steps={segSteps}
          extent={extentOf}
          content={marksIn}
          {noted}
          {wrong}
          checked={false}
          docked={view.docked}
          summary={!sheetOpen}
          onopen={openSegment}
          onlist={(open) => (sheetOpen = open)}
          parts={view.docked ? marksList : undefined}
        />
      {:else if segmentation}
        <SegmentOutline
          {model}
          {sel}
          {canEdit}
          line={!view.docked}
          summary={!sheetOpen}
          onlist={() =>
            view.docked ? (sheetOpen = true) : segmentList?.show()}
          tasks={segmentTasks}
        />
      {:else}<ZoneSteps
          {model}
          steps={layoutSteps}
          layoutStep={steps.layoutStep}
          shown={c.shownSteps}
          wrong={c.wrongSteps}
          onstep={setLayoutStep}
          {systems}
        />
        {#if view.docked}{@render boxNotes()}{/if}{/if}
    {/snippet}

    {#snippet selection()}
      <ZoneSelection
        editor={ed}
        {model}
        {sel}
        tool={steps.tool}
        step4={steps.step4}
        {canEdit}
        naming={{
          fixed: instruments.shownNamed.fixed,
          marked: instruments.marked,
          confirmAll: instruments.naming4.confirmAll,
        }}
        {coarse}
        docked={view.docked}
        labelMax={MAX_ANCHOR_LENGTH}
        oncompose={auth.user ? () => compose++ : undefined}
        {segmentation}
        {repeats}
        several={segSteps.steps.length > 1}
      />
      {#if !view.docked}
        <div class="sellists">
          {#if repeats}{@render marksList()}
          {:else if segmentation}
            <SegmentOutline
              bind:this={segmentList}
              {model}
              {sel}
              {canEdit}
              summary={false}
              below
            />
          {:else}{@render boxNotes()}{/if}
        </div>
      {/if}
    {/snippet}

    {#snippet status()}
      <AbandonButton
        disabled={session.busy}
        onabandon={() => session.abandon("")}
      />
    {/snippet}

    <!-- The task's action at the panel's bottom: the claim or the draft
         state and give back, then the next step or the submission. -->
    {#snippet footer()}
      <ZoneFooter
        {status}
        {transcriber}
        steps={layoutSteps}
        layoutStep={steps.layoutStep}
        step4={steps.step4}
        {canEdit}
        reviewed={!session.card || isReviewed(session.card)}
        {busy}
        {submitBlock}
        stepBlock={c.stepBlock}
        onstep={setLayoutStep}
        onsubmit={submit}
        {systems}
        {segmentation}
        {repeats}
        nextSegment={canEdit ? nextSegment : null}
        refused={!!c.segmentProblem}
        onshow={c.segmentProblem
          ? showProblem
          : unseen.length
            ? showUnseen
            : c.showPending}
      />
    {/snippet}

    <!-- Approve's place until every page was shown: the next page, step or
         segment. -->
    {#snippet reviewNext()}
      {#if reviewStep}
        <SegmentNext segment={reviewStep} action="Approve" />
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
          approveBlock={reviewStep
            ? "Look at every page before approving."
            : null}
          instead={reviewNext}
          task={session.card.task}
          sub={session.reviewSub}
          runner={session.runner}
          prefill={notePlace}
          measures={!onStaves}
          staffs={onStaves}
          staffHint={naming
            ? "Click a staff or its name to fill this in."
            : "Click a staff or grand staff on the page to fill this in."}
          {staffPick}
          {measurePick}
          places={segSteps.steps}
          place={segment?.id}
          bind:noted={writing}
          onvalidate={(sub, verdict, comments) =>
            session.validate(sub, verdict, comments)}
          onreviewedit={async (sub, comment) => {
            steps.editFrom = steps.layoutStep;
            const result = await session.reviewEdit(sub, comment);
            if (!result || result.error) steps.editFrom = null;
            return result;
          }}
          onabandon={(sub) => session.abandon(sub)}
        />
      {/if}
    {/snippet}

    <!-- The last command's result, in the task box. A failed detection is
         offered again only while the score has no boxes, which it would
         replace. -->
    {#snippet resultNote()}
      <RunnerBanner
        {runner}
        surface="inline"
        retryable={detection.needsDetection()}
      />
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
        {tools}
        {selection}
        selectionLabel="Selection"
        selectionActive={!!sel.selectedItem}
        selected={sel.selected}
        bind:tab={panelTab}
        {compose}
        requestHere={segment
          ? (r) => segmentFor(r)?.id === segment.id
          : undefined}
        footer={session.footerMode === "edit"
          ? footer
          : session.footerMode === "review"
            ? reviewFooter
            : session.footerMode === "claim"
              ? claimFooter
              : undefined}
        bar={view.inSheet ? sheetBar : undefined}
        bind:open={sheetOpen}
        composerHint={sel.selectedLabel
          ? `Comment on measure ${sel.selectedLabel}…`
          : ""}
        onanchor={async (comment) => {
          const id = segmentFor(comment)?.id;
          const i = segSteps.steps.findIndex((s) => s.id === id);
          if (i >= 0) openSegment(i);
          await tick();
          sel.showAnchorFor(comment);
        }}
        oncomment={(task, kind, body, parent_id) =>
          session.postComment(
            task,
            kind,
            body,
            parent_id,
            kind === "comment" ? sel.commentAnchor() : undefined,
          )}
        onresolve={(id) => session.resolveComment(id)}
      />
    {/if}

    <ZoneLoupe editor={ed} {model} canvasW={view.canvasW} tool={steps.tool} />
  {/if}
</div>

<style>
  /* The whole tool (.workshell, ui.css): the desk the page sheets float on
     (the only scrolling region), with the side panel — carrying the task
     box — beside it. The app's navigation bar and footer come from the
     layout, as on every other page. */
  /* A phone sheet: less space around the steps and the selection's heading. */
  @media (orientation: portrait) and (max-width: 559px) {
    .corrector :global(.sptools) {
      padding-block: 6px;
    }
    .corrector :global(.spsel) {
      padding-block: 8px 10px;
    }
  }
  /* Nothing is listed. */
  .corrector :global(.sellists:not(:has(> *))) {
    display: none;
  }
  /* Banner styles are shared app-wide in ui.css. */
  /* The desk column beside the sidebar: the paging and zoom toolbar on top,
     result banners over the desk. */
  /* The tool column: its toolbar's top edge and the side panel's are one
     line, 12px below the navigation bar. */
  .main {
    padding: 12px 16px 0;
    box-sizing: border-box;
    container-type: inline-size;
  }
  /* The run state's pill above the work area; takes room only while shown. */
  .runrow {
    flex: none;
  }
  .runrow:has(:global(.runstate)) {
    padding: 8px 0 0;
  }
  /* Its padding holds the buttons' 44px press areas; the negative margin
     keeps the row 32px in the layout. */
  .sheetbar :global(.vtoolbar.narrow) {
    min-height: 32px;
    padding: 6px 3px;
    margin: -6px -3px;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
  }
  .sheetbar :global(.vtoolbar.narrow.drawing) {
    background: var(--st-wash);
    border: 1px solid var(--st);
    border-radius: 12px;
  }
</style>
