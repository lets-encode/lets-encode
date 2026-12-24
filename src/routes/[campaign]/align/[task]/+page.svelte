<!--
  The encoding alignment of a piece that starts from an uploaded encoding:
  which measure of the file each of the piece's corrected measures holds.
  The score viewer (ScorePreview) shows the pages beside the merged score,
  so each measure box stands next to the music it received. The alignment is
  computed (alignEncoding); where it is wrong, the claim holder anchors the
  selected measure to another file measure or to none or adds and removes
  file measures; the measures between fixed links are aligned again. The score
  shown is a preview with every staff of the file: the staves are chosen in the
  score definition task, which writes the encoding's notation. Where a measure
  box is wrong, the pages open for correcting the boxes (AlignBoxes) in place
  of the score; the measures are aligned again when that is done. Opening the
  view claims the task; the submission commits the score with its corrected
  boxes and the alignment record.
-->
<script lang="ts">
  import { tick, untrack } from "svelte";
  import { page } from "$app/state";
  import { auth } from "$lib/auth.svelte.ts";
  import { commands, invoke, type CommentAnchorInput } from "$lib/commands.ts";
  import { recordCampaignTitle } from "$lib/campaign-title.svelte.ts";
  import {
    commentAnchor,
    marksComment,
    type CommentRow,
  } from "$lib/campaign-tables.ts";
  import type { MeasureAnchor } from "$lib/editor-units.ts";
  import { PreTaskSession } from "$lib/pre-task-session.svelte.ts";
  import { PANEL_MIN_TOOLS, readSidePanel } from "$lib/side-panels.ts";
  import { AlignEditor } from "$lib/align/align-editor.svelte.ts";
  import { anchorCell, MAX_ANCHOR_LENGTH } from "$lib/campaign-submit.ts";
  import { omr as omrModels } from "$lib/forge/config.ts";
  import { Corrector } from "$lib/zones/corrector.svelte.ts";
  import { outsideRegions } from "$lib/zones/edit-pages.ts";
  import type { CorrectorInput } from "$lib/zones/host.ts";
  import { alignHelp } from "$lib/zones/editor-help.ts";
  import { pagesWord } from "$lib/zones/submission.ts";
  import AlignBoxes from "$lib/components/align/AlignBoxes.svelte";
  import WorkspaceFooter from "$lib/components/WorkspaceFooter.svelte";
  import ZoneSelection from "$lib/components/zones/ZoneSelection.svelte";
  import ZoneSteps from "$lib/components/zones/ZoneSteps.svelte";
  import ZoneViewerToolbar from "$lib/components/zones/ZoneViewerToolbar.svelte";
  import { isReviewed } from "$lib/campaign-graph.ts";
  import AlignFooter from "$lib/components/align/AlignFooter.svelte";
  import AlignSelection from "$lib/components/align/AlignSelection.svelte";
  import PageState from "$lib/components/PageState.svelte";
  import LoadingOverlay from "$lib/components/LoadingOverlay.svelte";
  import PreTaskBox from "$lib/components/PreTaskBox.svelte";
  import AbandonButton from "$lib/components/AbandonButton.svelte";
  import ClaimFooter from "$lib/components/ClaimFooter.svelte";
  import ReviewActions from "$lib/components/ReviewActions.svelte";
  import RunnerBanner from "$lib/components/RunnerBanner.svelte";
  import SegmentNext from "$lib/components/SegmentNext.svelte";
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
        seen = [];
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
        current: d.campaignScore,
        upload: d.upload,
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
    let p = 0;
    while (z !== null && p < pages.length && z >= pages[p].zones.length)
      z -= pages[p++].zones.length;
    await tick();
    if (z !== null && p < pages.length) {
      c.sel.showMeasure({ p, z });
      await c.sel.focusBox(p, z);
    } else cancelBoxes?.focus();
  }
  // The keyboard focus goes along: from Correct boxes to the measure, or to
  // Cancel without one, and back.
  let cancelBoxes = $state<HTMLButtonElement>();
  let alignSelection = $state<ReturnType<typeof AlignSelection>>();
  async function closeBoxes() {
    boxInput = null;
    await tick();
    alignSelection?.focusBoxes();
  }
  function useBoxes() {
    editor.useBoxes(c.pageModels());
    void closeBoxes();
  }
  const boxBlock = $derived.by(() => {
    if (!boxing) return null;
    const outside = outsideRegions(c.model.pages, "measures");
    return outside.length
      ? `Remove the boxes outside this piece on ${pagesWord(outside)}. "Show the whole page" shows them.`
      : null;
  });

  // The pages in view and those shown since the task was loaded: submission
  // waits until every page with measures has been on screen.
  let inView = $state.raw<number[]>([]);
  let seen = $state.raw<number[]>([]);
  let previewFailed = $state(false);
  $effect(() => {
    void data;
    const shown = inView;
    untrack(() => (seen = [...new Set([...seen, ...shown])]));
  });
  const unseen = $derived(
    aligned
      ? editor
          .boxes()
          .flatMap((page, p) =>
            page.zones.length && !seen.includes(p) ? [p] : [],
          )
      : [],
  );

  // The score viewer.
  let preview = $state<ReturnType<typeof RepoScorePreview>>();
  let scoreW = $state(0);
  // The measures marked in both panes: the layout measures a line of the panel
  // concerns, or those a comment names.
  let anchor = $state<MeasureAnchor | number[] | null>(null);
  const shown = $derived(Array.isArray(anchor) ? anchor : null);

  // Mark the measures of a line and turn to the first; null takes the mark away.
  function showMeasures(measures: number[] | null) {
    anchor = measures;
    if (!measures) return;
    preview?.setZones(true);
    const page = preview?.pageOfMeasure("", measures[0]) ?? -1;
    if (page >= 0) preview?.showPage(page);
  }

  // Mark a comment's measures, select the first and turn to their page, or take
  // the mark away. The box editor selects the measure's box.
  const anchorShown = (comment: CommentRow) =>
    !boxing && !Array.isArray(anchor) && marksComment(anchor, comment);
  function showAnchorFor(comment: CommentRow) {
    if (boxing) {
      c.sel.showAnchorFor(comment);
      return;
    }
    if (anchorShown(comment)) {
      anchor = null;
      return;
    }
    anchor = commentAnchor(comment);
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

  // Other boxes have other places in the score.
  $effect(() => {
    void editor.pages;
    untrack(() => preview?.clearSelection());
  });
  // Undo and redo from the keyboard; the box editor has its own.
  function undoKeys(e: KeyboardEvent) {
    if (
      boxing ||
      !canEdit ||
      e.defaultPrevented ||
      !(e.metaKey || e.ctrlKey) ||
      e.altKey ||
      e.key.toLowerCase() !== "z" ||
      (e.target as Element).closest("input, textarea, [contenteditable]")
    )
      return;
    e.preventDefault();
    if (e.shiftKey) editor.redo();
    else editor.undo();
  }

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
  const measurePick = $derived.by(() => {
    const at = selectedAnchor();
    return at
      ? {
          page: at.page ?? "",
          m1: at.measure_start ?? "",
          m2: at.measure_end ?? "",
        }
      : null;
  });

  let sidePanel = $state(readSidePanel());
  let panelTab = $state<"selection" | "comments">("selection");
  // A comment button counts up to open the panel's comment field.
  let compose = $state(0);
  let sheetOpen = $state(false);
</script>

<svelte:window onkeydown={undoKeys} />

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

<div class="workshell sidehost" data-stage={session.mode?.stage ?? "pre"}>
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
      <!-- In the panel's task box; a closed sheet hides that. -->
      {#if c.view.docked}
        <div class="runrow">
          <TaskRunState task={taskId} repoId={session.campaign.repoId} />
        </div>
      {/if}
      {#if boxing}
        <AlignBoxes corrector={c} {toolbar} />
      {:else if scoreW > 0}
        <RepoScorePreview
          bind:this={preview}
          owner={session.campaign.owner}
          repo={session.campaign.repo}
          fragment={data.fragment}
          mei={editor.preview}
          {anchor}
          selectMarked
          anchored={editor.fixedBoxes}
          initialPane={session.canEdit && scoreW - 32 < 560 ? "facs" : "both"}
          onmeasureselect={(label, index) => {
            editor.selectedMeasure = label;
            editor.selectedAt = index;
          }}
          onunmark={() => (anchor = null)}
          onpagesshown={(pages) => (inView = pages)}
          onfailed={(failed) => (previewFailed = failed)}
          history={canEdit ? editor : null}
          help={alignHelp({ canEdit, coarse: c.coarse })}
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
      <ZoneSteps
        model={c.model}
        steps={[]}
        layoutStep={1}
        onstep={() => {}}
        systems={null}
      />
    {/snippet}

    {#snippet boxFooter()}
      {#snippet cancel()}
        <button
          bind:this={cancelBoxes}
          type="button"
          class="btn"
          onclick={closeBoxes}
          title="Back to the score, with the boxes as they were">Cancel</button
        >
      {/snippet}
      <WorkspaceFooter problem={boxBlock} status={cancel}>
        <button
          type="button"
          class="btn btn-primary btn-pre"
          disabled={boxBlock !== null}
          onclick={useBoxes}
          title="Back to the score: the encoding's measures are placed in these boxes"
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
        />
      {:else}<AlignSelection
          bind:this={alignSelection}
          {editor}
          {canEdit}
          {preview}
          oncomment={auth.user ? () => compose++ : undefined}
          {shown}
          onshow={showMeasures}
          oncorrectboxes={openBoxes}
        />{/if}
    {/snippet}

    {#snippet status()}
      <AbandonButton
        disabled={session.busy}
        onabandon={() => session.abandon("")}
      />
    {/snippet}

    {#snippet footer()}
      <AlignFooter
        {aligned}
        {canEdit}
        reviewed={!session.card || isReviewed(session.card)}
        busy={session.busy}
        {unseen}
        failed={previewFailed}
        onshowpage={(p) => preview?.showPage(p)}
        {status}
        onsubmit={submit}
      />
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

    <!-- Approve's place until every page was shown. -->
    {#snippet reviewNext()}
      <SegmentNext
        segment={{
          label: `page ${unseen[0] + 1}`,
          go: () => preview?.showPage(unseen[0]),
        }}
        action="Approve"
      />
    {/snippet}

    {#snippet reviewFooter()}
      {#if session.card && session.reviewSub !== undefined}
        <ReviewActions
          repoId={session.campaign.repoId}
          task={session.card.task}
          sub={session.reviewSub}
          runner={session.runner}
          prefill={() => measurePick ?? { page: "", m1: "", m2: "" }}
          {measurePick}
          bind:asking={reviewAsking}
          approveBlock={unseen.length && !previewFailed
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

    {#snippet resultNote()}
      <RunnerBanner {runner} surface="inline" />
    {/snippet}

    {#snippet taskBox(headAction: import("svelte").Snippet | undefined)}
      {#if session.card}
        <PreTaskBox
          {session}
          card={session.card}
          tools={resultNote}
          {headAction}
          instruction={boxing
            ? "Give every measure one box; the encoding is then placed in the boxes again."
            : null}
        />
      {/if}
    {/snippet}

    {#if tables}
      <TaskPageSidePanel
        repoId={session.campaign.repoId}
        {tables}
        {taskId}
        mode={session.mode}
        review={data.status === "validation_required"}
        done={data.status === "completed"}
        viewer={session.viewer}
        {runner}
        bind:panel={sidePanel}
        minWidth={PANEL_MIN_TOOLS}
        {taskBox}
        tools={boxing ? tools : undefined}
        {selection}
        selectionLabel="Alignment"
        selectionActive
        selected={boxing
          ? c.sel.selected
          : editor.selectedMeasure !== null &&
            `${editor.selectedAt} ${editor.selectedMeasure}`}
        bar={boxing && c.view.inSheet ? sheetBar : undefined}
        bind:tab={panelTab}
        {compose}
        bind:open={sheetOpen}
        footer={session.footerMode === "edit"
          ? boxing
            ? boxFooter
            : footer
          : session.footerMode === "review"
            ? reviewFooter
            : session.footerMode === "claim"
              ? claimFooter
              : undefined}
        composerHint={selectedAnchor()
          ? `Comment on measure ${editor.selectedMeasure}…`
          : ""}
        {anchorShown}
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
