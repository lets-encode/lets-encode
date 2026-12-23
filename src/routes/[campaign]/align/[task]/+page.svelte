<!--
  The encoding alignment of a piece that starts from an uploaded encoding:
  which measure of the file each of the piece's corrected measures holds.
  The score viewer (ScorePreview) shows the pages beside the merged score,
  so each measure box stands next to the music it received. The alignment is
  computed (alignEncoding); where it is wrong, the claim holder chooses the
  file staff of each score staff (step 1, AlignStaves), and fixes the
  selected measure to another file measure or to none or adds and removes
  file measures (step 2); the measures between fixed links are aligned
  again. In a piece divided by segment there is no step 1: the staves are
  chosen in the score definition task, which writes the encoding's notation,
  and the score shown is a preview with every staff of the file. Where a
  measure box is wrong, the pages open for correcting the
  boxes (AlignBoxes) in place of the score; the measures are aligned again
  when that is done. Opening the view claims the task;
  the submission commits the merged score, or by segment the score with its
  corrected boxes, and the alignment record.
-->
<script lang="ts">
  import { tick } from "svelte";
  import { page } from "$app/state";
  import { auth } from "$lib/auth.svelte.ts";
  import { commands, invoke, type CommentAnchorInput } from "$lib/commands.ts";
  import { recordCampaignTitle } from "$lib/campaign-title.svelte.ts";
  import { commentAnchor, type CommentRow } from "$lib/campaign-tables.ts";
  import type { MeasureAnchor } from "$lib/editor-units.ts";
  import { PreTaskSession } from "$lib/pre-task-session.svelte.ts";
  import { readSidePanel } from "$lib/side-panels.ts";
  import { AlignEditor } from "$lib/align/align-editor.svelte.ts";
  import { usesOmr } from "$lib/campaign-init.ts";
  import { anchorCell, MAX_ANCHOR_LENGTH } from "$lib/campaign-submit.ts";
  import { omr as omrModels } from "$lib/forge/config.ts";
  import { Corrector } from "$lib/zones/corrector.svelte.ts";
  import { outsideRegions } from "$lib/zones/edit-pages.ts";
  import type { CorrectorInput } from "$lib/zones/host.ts";
  import { pagesWord } from "$lib/zones/submission.ts";
  import AlignBoxes from "$lib/components/align/AlignBoxes.svelte";
  import WorkspaceFooter from "$lib/components/WorkspaceFooter.svelte";
  import ZoneSelection from "$lib/components/zones/ZoneSelection.svelte";
  import ZoneSteps from "$lib/components/zones/ZoneSteps.svelte";
  import ZoneViewerToolbar from "$lib/components/zones/ZoneViewerToolbar.svelte";
  import AlignFooter from "$lib/components/align/AlignFooter.svelte";
  import AlignSelection from "$lib/components/align/AlignSelection.svelte";
  import AlignSteps from "$lib/components/align/AlignSteps.svelte";
  import PageState from "$lib/components/PageState.svelte";
  import LoadingOverlay from "$lib/components/LoadingOverlay.svelte";
  import PreTaskBox from "$lib/components/PreTaskBox.svelte";
  import PreTaskStatus from "$lib/components/PreTaskStatus.svelte";
  import ReviewActions from "$lib/components/ReviewActions.svelte";
  import RunnerBanner from "$lib/components/RunnerBanner.svelte";
  import RepoScorePreview from "$lib/components/RepoScorePreview.svelte";
  import TaskPageSidePanel from "$lib/components/TaskPageSidePanel.svelte";
  import TaskRunState from "$lib/components/TaskRunState.svelte";
  import DraftBubble from "$lib/components/DraftBubble.svelte";

  const campaign = $derived(page.params.campaign!);
  const taskId = $derived(page.params.task!);

  const session = new PreTaskSession(
    () => campaign,
    () => taskId,
    {
      loaded(d) {
        boxInput = null;
        editor.load(d.alignment, d.model.pages);
      },
    },
  );
  const runner = session.runner;
  const data = $derived(session.data);
  const tables = $derived(session.tables);
  $effect(() => {
    if (tables) recordCampaignTitle(campaign, tables.title);
  });
  const canEdit = $derived(session.canEdit);

  const editor = new AlignEditor({
    source: () => {
      const d = data;
      if (!d?.upload || !d.campaignScore) return null;
      return {
        current: d.campaignScore.mei,
        corrected: d.campaignScore.corrected,
        upload: d.upload,
        preparation: d.preparation,
        division: d.division,
      };
    },
    canEdit: () => canEdit,
  });
  const aligned = $derived(editor.aligned);

  // The boxes being corrected: the pages as the box editor took them; null
  // while the score is shown. A proxy, as the page view tells inputs apart by
  // identity.
  let boxInput = $state<CorrectorInput | null>(null);
  const boxing = $derived(boxInput !== null && canEdit);
  const c = new Corrector({
    data: () => boxInput,
    omr: () => false,
    naming: () => false,
    canEdit: () => boxing,
    runner,
    taskId: () => taskId,
    services: () => null,
    layoutModel: omrModels.layoutModel,
  });
  // The box editor opens at the measure selected on the score.
  async function openBoxes() {
    if (!data) return;
    const pages = editor.boxes();
    let z = editor.selectedBox;
    boxInput = {
      model: { ...data.model, pages },
      imageUrls: data.imageUrls,
      regions: data.regions,
      instruments: null,
    };
    c.load(boxInput, false);
    if (z === null) return;
    let p = 0;
    while (p < pages.length && z >= pages[p].zones.length)
      z -= pages[p++].zones.length;
    await tick();
    if (p < pages.length) c.sel.showMeasure({ p, z });
  }
  function useBoxes() {
    editor.useBoxes(c.pageModels());
    boxInput = null;
  }
  const boxBlock = $derived.by(() => {
    if (!boxing) return null;
    const outside = outsideRegions(c.model.pages, "measures");
    return outside.length
      ? `Remove the boxes outside this piece on ${pagesWord(outside)}. "Show the whole page" shows them.`
      : null;
  });

  // The score viewer.
  let preview = $state<ReturnType<typeof RepoScorePreview>>();
  let scoreW = $state(0);
  // The measures a problem refers to, highlighted in both panes.
  let anchor = $state<MeasureAnchor | null>(null);

  // Highlight the first run of a problem's measures and turn to it.
  function showProblem(measures: number[]) {
    if (!aligned || !measures.length) return;
    let last = measures[0];
    while (measures.includes(last + 1)) last++;
    const label = (i: number) => aligned!.layout[i].label;
    const page = preview?.pageOfMeasure(label(measures[0]), measures[0]) ?? -1;
    anchor = {
      page: page + 1,
      m1: parseInt(label(measures[0]), 10) || 0,
      m2: parseInt(label(last), 10) || 0,
    };
    if (page >= 0) preview?.showPage(page);
  }

  // Highlight a comment's measures and turn to their page.
  function showAnchorFor(c: CommentRow) {
    anchor = commentAnchor(c);
    preview?.setZones(true);
    preview?.showPage(anchor.page - 1);
  }

  // While the task is held, the choices and the boxes as they stand are saved
  // as a draft after each pause in editing; a drag in progress waits.
  $effect(() => {
    if (!canEdit || !aligned || c.ed.dragging) return;
    session.draft(boxing ? editor.editsWith(c.pageModels()) : editor.edits());
  });

  const submit = () =>
    session.run(
      (c) =>
        invoke(
          commands.submitEncodingAlignment,
          { task_id: taskId, ...editor.edits() },
          c,
        ),
      { overviewOnSuccess: true },
    );

  // A selection ends with the score view it was made on: a reload and the
  // correction of the boxes take the view away.
  $effect(() => {
    if (!preview) editor.selectedMeasure = editor.selectedAt = null;
  });
  // The measure selected on the score, as a comment carries it.
  const selectedAnchor = (): CommentAnchorInput | undefined => {
    const label = editor.selectedMeasure;
    if (!label) return undefined;
    const page = preview?.pageOfMeasure(label, editor.selectedAt) ?? -1;
    return page >= 0
      ? {
          page: String(page + 1),
          measure_start: anchorCell(label),
          measure_end: anchorCell(label),
        }
      : undefined;
  };

  let reviewAsking = $state(false);
  const reviewPrefill = () => {
    const at = selectedAnchor();
    return {
      page: at?.page ?? "",
      m1: at?.measure_start ?? "",
      m2: at?.measure_end ?? "",
    };
  };

  let sidePanel = $state(readSidePanel());
  let panelTab = $state<"selection" | "comments">("selection");
  let sheetOpen = $state(false);
</script>

<svelte:head>
  <title
    >Encoding alignment · {session.pieceName || campaign} · Let's Encode!</title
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

<div class="workshell sidehost" data-stage="pre">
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
  {:else if data && aligned}
    <div class="workmain scorecol" bind:clientWidth={scoreW}>
      <h1 class="vh">Encoding alignment · {session.pieceName || campaign}</h1>
      <div class="runrow">
        <TaskRunState task={taskId} repoId={session.campaign.repoId} pill />
      </div>
      {#if boxing}
        <AlignBoxes corrector={c} {toolbar} />
      {:else if scoreW > 0}
        <RepoScorePreview
          bind:this={preview}
          owner={session.campaign.owner}
          repo={session.campaign.repo}
          fragment={data.fragment}
          mei={aligned.merged.mei}
          {anchor}
          initialPane={session.canEdit && scoreW - 32 < 560 ? "facs" : "both"}
          onmeasureselect={(label, index) => {
            editor.selectedMeasure = label;
            editor.selectedAt = index;
          }}
        />
      {/if}
      <DraftBubble {session} />
    </div>

    {#snippet toolbar(narrow: boolean)}
      <ZoneViewerToolbar
        {narrow}
        editor={c.ed}
        view={c.view}
        total={c.model.pages.length}
        canEdit
        coarse={c.coarse}
        boxName={c.boxName}
        step4={false}
        bind:helpOpen={c.helpOpen}
        bind:viewOpen={c.viewOpen}
      />
    {/snippet}

    {#snippet sheetBar()}
      <div class="sheetbar">{@render toolbar(true)}</div>
    {/snippet}

    {#snippet tools()}
      {#if boxing}
        <ZoneSteps
          model={c.model}
          steps={[]}
          layoutStep={1}
          instrumentCount={0}
          onstep={() => {}}
          systems={null}
          sections={false}
        />
      {:else if data.division !== "segment"}
        <AlignSteps
          step={editor.step}
          {aligned}
          used={editor.usedStaves.length}
          ongo={(step) => (editor.stepChoice = step)}
        />
      {/if}
    {/snippet}

    {#snippet boxFooter()}
      <WorkspaceFooter problem={boxBlock} {status}>
        <button
          type="button"
          class="btn"
          onclick={() => (boxInput = null)}
          title="Back to the score, with the boxes as they were">Cancel</button
        >
        <button
          type="button"
          class="btn btn-primary btn-pre"
          disabled={boxBlock !== null}
          onclick={useBoxes}
          title="Back to the score: the file's measures are placed in these boxes"
          >Use these boxes</button
        >
      </WorkspaceFooter>
    {/snippet}

    {#snippet selection()}
      {#if boxing}
        <ZoneSelection
          editor={c.ed}
          model={c.model}
          sel={c.sel}
          tool={c.steps.tool}
          step4={false}
          canEdit
          coarse={c.coarse}
          docked={c.view.docked}
          labelMax={MAX_ANCHOR_LENGTH}
          sections={false}
        />
      {:else}<AlignSelection
          {editor}
          {canEdit}
          fixed={usesOmr(data.preparation)}
          {preview}
          oncomment={auth.user ? () => (panelTab = "comments") : undefined}
          onshowproblem={showProblem}
          oncorrectboxes={data.division === "segment" &&
          !usesOmr(data.preparation)
            ? openBoxes
            : undefined}
        />{/if}
    {/snippet}

    {#snippet status()}
      <PreTaskStatus {session} />
    {/snippet}

    {#snippet footer()}
      <AlignFooter
        {aligned}
        {canEdit}
        busy={session.busy}
        {status}
        onsubmit={submit}
      />
    {/snippet}

    {#snippet reviewFooter()}
      {#if session.card && session.reviewSub !== undefined}
        <ReviewActions
          repoId={session.campaign.repoId}
          task={session.card.task}
          sub={session.reviewSub}
          runner={session.runner}
          prefill={reviewPrefill}
          bind:asking={reviewAsking}
          onvalidate={(sub, verdict, comments) =>
            session.validate(sub, verdict, comments)}
          onreviewedit={(sub, comment) => session.reviewEdit(sub, comment)}
          onabandon={(sub) => session.abandon(sub)}
        />
      {/if}
    {/snippet}

    {#snippet resultNote()}
      <RunnerBanner {runner} surface="inline" />
    {/snippet}

    {#snippet taskBox(headAction: import("svelte").Snippet | undefined)}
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
        repoId={session.campaign.repoId}
        {tables}
        {taskId}
        review={data.status === "validation_required"}
        done={data.status === "completed"}
        viewer={session.viewer}
        {runner}
        bind:panel={sidePanel}
        {taskBox}
        tools={boxing || data.division !== "segment" ? tools : undefined}
        {selection}
        selectionLabel="Alignment"
        selectionActive
        selected={boxing ? c.sel.selected : undefined}
        bar={boxing && c.view.inSheet ? sheetBar : undefined}
        bind:tab={panelTab}
        bind:open={sheetOpen}
        footer={session.footerMode === "edit"
          ? boxing
            ? boxFooter
            : footer
          : session.footerMode === "review"
            ? reviewFooter
            : undefined}
        composerHint={selectedAnchor()
          ? `Comment on measure ${editor.selectedMeasure}…`
          : ""}
        onanchor={showAnchorFor}
        oncomment={(task, kind, body, parent_id) =>
          session.postComment(
            task,
            kind,
            body,
            parent_id,
            kind === "comment" ? selectedAnchor() : undefined,
          )}
        onresolve={(id) => session.resolveComment(id)}
      />
    {/if}
  {/if}
</div>

<style>
  /* The score column: the viewer's toolbar and the side panel share their
     top edge, as in the review view. */
  .scorecol {
    position: relative;
    padding: 12px 16px 0;
    box-sizing: border-box;
  }
  /* The box editor's toolbar at the top of the phone sheet, 32px high in the
     layout with its buttons' press areas in the padding. */
  .sheetbar :global(.vtoolbar.narrow) {
    min-height: 32px;
    padding: 6px 3px;
    margin: -6px -3px;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
  }
  /* The run state's pill above the viewer; takes room only while shown. */
  .runrow {
    flex: none;
  }
  .runrow:has(:global(.runstate)) {
    padding-bottom: 12px;
  }
</style>
