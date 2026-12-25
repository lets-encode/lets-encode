<!--
  The review view: a full-screen surface for validating an encoding task. The
  score fills the window, facsimile and rendered encoding side by side, and
  the side panel on the right carries the task box — the campaign page's
  TaskBox with the Approve and Request changes buttons — above the selected
  measure and the task's comments, as two tabs. Clicking a measure in either
  pane highlights it in both, prefills the fail form's anchor and anchors a
  new comment. A segment's task opens at the segment's first page with the
  measures outside the segment veiled. Pre-tasks are reviewed in their own
  editors, not here.
-->
<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import { auth, login } from "$lib/auth.svelte.ts";
  import type { ForgeClient } from "$lib/forge/types.ts";
  import {
    CommandRunner,
    readForge,
    viewerId,
    openMeiFriend,
  } from "$lib/command-runner.svelte.ts";
  import { commands, invoke } from "$lib/commands.ts";
  import { anchorCell } from "$lib/campaign-submit.ts";
  import type {
    CommandContext,
    CommentAnchorInput,
    FailComment,
    Result,
  } from "$lib/commands.ts";
  import { CampaignResolution } from "$lib/campaign-resolution.svelte.ts";
  import {
    CampaignData,
    TableSync,
  } from "$lib/campaign-page/campaign-data.svelte.ts";
  import { BoardModel } from "$lib/campaign-page/board-model.svelte.ts";
  import { TaskCommands } from "$lib/task-commands.ts";
  import {
    findRow,
    commentAnchor,
    marksComment,
  } from "$lib/campaign-tables.ts";
  import type { MeasureAnchor } from "$lib/editor-units.ts";
  import type { CommentRow } from "$lib/campaign-tables.ts";
  import { preTaskHref, segmentOfLocator } from "$lib/campaign-graph.ts";
  import { pagesToShow, segmentPlace } from "$lib/segment-places.ts";
  import { buildRecord, cardAction } from "$lib/campaign-board.ts";
  import { workMode } from "$lib/work-mode.ts";
  import { pendingVerdicts } from "$lib/pending-verdicts.svelte.ts";
  import { PANEL_MIN_TOOLS, readSidePanel } from "$lib/side-panels.ts";
  import LoadingOverlay from "$lib/components/LoadingOverlay.svelte";
  import PageState from "$lib/components/PageState.svelte";
  import RunnerBanner from "$lib/components/RunnerBanner.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import RefreshNotice from "$lib/components/RefreshNotice.svelte";
  import TaskPageSidePanel from "$lib/components/TaskPageSidePanel.svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { scoreViewHelp } from "$lib/score-view-help.ts";
  import RepoScorePreview from "$lib/components/RepoScorePreview.svelte";
  import TaskBox from "$lib/components/TaskBox.svelte";
  import ClaimFooter from "$lib/components/ClaimFooter.svelte";
  import ReviewActions from "$lib/components/ReviewActions.svelte";
  import SegmentNext from "$lib/components/SegmentNext.svelte";
  import MeasureSelection from "$lib/components/MeasureSelection.svelte";

  // The URL carries the campaign name and task; the repo is resolved from the
  // name (name → stable repo id → current owner/name) — see resolveCampaign.
  const campaign = $derived(page.params.campaign!);
  const taskId = $derived(page.params.task!);
  const place = new CampaignResolution(() => campaign);
  const owner = $derived(place.owner);
  const repo = $derived(place.repo);
  const repoId = $derived(place.repoId);
  // The acting user's stable numeric id; login is display-only.
  const viewer = $derived(viewerId());

  const runner = new CommandRunner();
  const ctx = (f: ForgeClient): CommandContext =>
    runner.context(f, { repoId, owner, repo, campaign });

  // The tables of the campaign page, kept current as there.
  const data = new CampaignData(() => campaign, ctx);
  const sync = new TableSync(data, runner, {
    owner: () => owner,
    repo: () => repo,
    repoId: () => repoId,
  });
  const model = new BoardModel(
    data,
    () => viewer,
    () => repoId,
  );
  const reload = async () => {
    runner.log.step("Refreshing tables…");
    await data.load();
  };
  const actions = new TaskCommands(runner, {
    campaign: () => campaign,
    task: () => taskId,
    ctx,
    reload,
    reloadComments: reload,
  });

  const card = $derived(model.allCards.find((c) => c.task === taskId) ?? null);
  /** The review slot the viewer holds on the task, if any. */
  const reviewSub = $derived(
    card ? buildRecord(card, viewer).find((r) => r.mine)?.sub : undefined,
  );
  const mode = $derived(
    card
      ? workMode(card, {
          viewer,
          logins: data.logins,
          encoder: findRow(data.rows, taskId, "")?.encoder,
        })
      : null,
  );
  // A pre-task is reviewed in its own editor; its review address leads there.
  $effect(() => {
    if (card?.pre)
      goto(preTaskHref(campaign, card.locator, card.task), {
        replaceState: true,
      });
  });
  const taskDef = $derived(findRow(data.taskDefs, taskId, ""));
  const fragment = $derived(taskDef?.fragment ?? "");
  /** When the task's encoding was accepted: a new time means a new score. */
  const encodedAt = $derived(findRow(data.rows, taskId, "")?.encoded_at ?? "");
  /** The larger segment a segment task covers; null for any other task. */
  const segmentId = $derived(segmentOfLocator(taskDef?.locator ?? ""));
  // A segment task's score, read here for the segment's pages and measures
  // and handed to the viewer, which then reads it no more: null while it is
  // read, "" when it could not be (the viewer then reads it and reports why).
  // A score read again keeps the one shown until it is there.
  let segmentMei = $state<string | null>(null);
  let segmentRead = "";
  let segmentPath = "";
  $effect(() => {
    if (segmentId === null || !fragment || !owner || !repo) return;
    const path = `${owner}/${repo}/${fragment}`;
    const key = `${path}@${encodedAt}`;
    if (segmentRead === key) return;
    segmentRead = key;
    if (segmentPath !== path) segmentMei = null;
    segmentPath = path;
    readForge()
      .getRepoFile(owner, repo, fragment)
      .then((mei) => {
        if (segmentRead === key) segmentMei = mei ?? "";
      })
      .catch(() => {
        if (segmentRead === key) segmentMei = "";
      });
  });
  const segment = $derived(
    segmentId !== null && segmentMei
      ? segmentPlace(segmentMei, segmentId)
      : null,
  );
  const startPage = $derived(Math.max(0, (segment?.pages[0]?.page ?? 1) - 1));
  /** The measures of the segment, shown; every other measure is veiled. */
  const focus = $derived(
    segment ? segment.pages.flatMap((p) => p.measures) : null,
  );

  // The pages in view and those shown of this version of the score: Approve
  // waits until every page of the segment, or of a piece without segments, was
  // on screen.
  let inView = $state.raw<{ pages: number[]; total: number }>({
    pages: [],
    total: 0,
  });
  let seen = $state.raw<number[]>([]);
  let previewFailed = $state(false);
  $effect(() => {
    void [taskId, encodedAt];
    seen = [];
  });
  $effect(() => {
    void [taskId, encodedAt];
    const { pages } = inView;
    untrack(() => (seen = [...new Set([...seen, ...pages])]));
  });
  const unseen = $derived(pagesToShow(segment, inView.total, seen));

  // The score viewer, bound for the anchor jump and the fail-form prefill.
  const coarse = new MediaQuery("(pointer: coarse)", false);
  let preview = $state<ReturnType<typeof RepoScorePreview>>();
  // The measure selected in the viewer, reported back for the fail form.
  let selected = $state<{ label: string; at: number | null } | null>(null);
  /** The page the selected measure lies on, 0-based; -1 when not known. */
  const selectedPage = (): number =>
    selected ? (preview?.pageOfMeasure(selected.label, selected.at) ?? -1) : -1;
  // The measure range a fail comment refers to, highlighted in both panes.
  let anchor = $state<MeasureAnchor | null>(null);
  const anchorShown = (c: CommentRow) => marksComment(anchor, c);
  function showAnchorFor(c: CommentRow) {
    if (anchorShown(c)) {
      anchor = null;
      return;
    }
    anchor = commentAnchor(c);
    preview?.setZones(true);
    preview?.showPage(anchor.page - 1);
  }
  // The side panel's tab.
  let panelTab = $state<"selection" | "comments">("selection");
  // A comment button counts up to open the panel's comment field.
  let compose = $state(0);
  // A new comment carries the selected measure as its anchor.
  const selectedAnchor = (): CommentAnchorInput | undefined =>
    selected
      ? {
          page: String(selectedPage() + 1),
          measure_start: anchorCell(selected.label),
          measure_end: anchorCell(selected.label),
        }
      : undefined;
  // A fresh fail form opens anchored to what the viewer is looking at.
  const prefill = () => {
    const at = selectedPage();
    return {
      page: String((at >= 0 ? at : (preview?.currentPage() ?? 0)) + 1),
      m1: anchorCell(selected?.label ?? ""),
      m2: anchorCell(selected?.label ?? ""),
    };
  };

  // The selected measure, for the form while it is open.
  const measurePick = $derived(selected ? prefill() : null);

  let sidePanel = $state(readSidePanel());

  /** The review slot the viewer can claim, if any. */
  const claimableSub = $derived(
    auth.user && card && cardAction(card, viewer) === "claim-review"
      ? card.slots.find((s) => s.claimable)?.sub
      : undefined,
  );

  // Switch the held review to editing, then open the score in mei-friend. For
  // the form the request is sent once the review was switched, whether or not
  // the score then opens.
  const reviewEdit = async (subtask_id: string, comment: FailComment) => {
    const task_id = taskId;
    let switched: Result | null = null;
    const result = await actions.run(async (c) => {
      const edit = await invoke(
        commands.reviewEdit,
        { task_id, subtask_id, comment },
        c,
      );
      if (!edit.ok || edit.outcome === "pending") return edit;
      switched = edit;
      return invoke(
        commands.openEditor,
        { task_id, campaign, base: location.origin },
        c,
      );
    });
    openMeiFriend(result);
    return switched ?? result;
  };
</script>

<svelte:head>
  <title>{card ? card.title : "Review"} · Let's Encode!</title>
</svelte:head>

<LoadingOverlay {runner} />

<!-- The last command's result, in the task box. -->
{#snippet resultBanner()}
  <RunnerBanner {runner} surface="inline" />
{/snippet}

<div class="review sidehost" data-stage={mode?.stage ?? "review"}>
  {#if auth.status === "loading"}
    <PageState loading="the task" />
  {:else if place.error}
    <PageState error={place.error} onretry={() => place.retry()} />
  {:else if place.notFound}
    <PageState missingCampaign={campaign} />
  {:else if !place.resolved || data.loading}
    <PageState loading="the task" />
  {:else if data.loadError}
    <PageState error={data.loadError} onretry={() => data.load()} />
  {:else if data.notInitialised}
    <PageState noTables {campaign} />
  {:else if !card || !taskDef}
    <PageState missingTask={taskId} {campaign} />
  {:else if card.pre}
    <!-- Replaced by the pre-task's own editor (the redirect above). -->
  {:else}
    {#snippet taskBox(headAction: Snippet | undefined)}
      <TaskBox
        {repoId}
        {card}
        pieceName={card.piece}
        locks={data.locks}
        rows={data.rows}
        logins={data.logins}
        {viewer}
        canPush={data.canPush}
        {runner}
        mode={mode ?? undefined}
        tools={resultBanner}
        changeRequestUrl={(n) =>
          readForge().changeRequestWebUrl(owner, repo, n)}
        {headAction}
      />
    {/snippet}
    <div class="scorecol">
      <h1 class="vh">{card.title}</h1>
      {#if !auth.user}
        <Notice
          tone="warn"
          icon="eye"
          title={auth.expired
            ? "Your GitHub login has expired"
            : "You are not logged in"}
          detail="Log in to review this task."
          action={{ label: "Log in with GitHub", run: () => login() }}
        />
      {/if}
      <RefreshNotice status={sync.refreshStatus} bar={false} />
      {#if fragment}
        {#if segmentId !== null && segmentMei === null}
          <p class="msg muted">Loading the score…</p>
        {:else}
          <RepoScorePreview
            bind:this={preview}
            {owner}
            {repo}
            {fragment}
            mei={segmentMei || null}
            revision={encodedAt}
            {startPage}
            {anchor}
            selectMarked
            help={scoreViewHelp({
              reviewing: mode?.kind === "review",
              segment: focus !== null,
              coarse: coarse.current,
            })}
            {focus}
            initialPane="both"
            onmeasureselect={(label, at) =>
              (selected = label === null ? null : { label, at })}
            onunmark={() => (anchor = null)}
            onpagesshown={(pages, total) => (inView = { pages, total })}
            onfailed={(failed) => (previewFailed = failed)}
          />
        {/if}
      {:else}
        <p class="msg perr">
          No score file is recorded for {card.task}.
        </p>
      {/if}
    </div>
    <!-- The selected measure, in the side panel's Selection tab. -->
    {#snippet measureSelection()}
      <MeasureSelection
        label={selected?.label ?? null}
        page={selectedPage()}
        {preview}
        oncomment={auth.user ? () => compose++ : undefined}
        empty={mode?.kind === "review"
          ? "Select a measure on the score to comment on it or to name it in a change request."
          : auth.user
            ? "Select a measure on the score to comment on it."
            : "Select a measure on the score to see it on the page."}
      />
    {/snippet}
    <!-- Before a claim. -->
    {#snippet claimFooter()}
      {#if claimableSub !== undefined}
        <ClaimFooter
          {card}
          review
          disabled={runner.busy ||
            pendingVerdicts.taskProcessing(card.task, repoId)}
          onclaim={() => actions.claimReview(claimableSub)}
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
    <!-- The viewer's verdict and Give back task, at the panel's bottom. -->
    {#snippet reviewFooter()}
      {#if reviewSub !== undefined}
        <ReviewActions
          {repoId}
          task={card.task}
          sub={reviewSub}
          {runner}
          {prefill}
          {measurePick}
          approveBlock={fragment &&
          !previewFailed &&
          (!inView.total || unseen.length)
            ? "Look at every page before approving."
            : null}
          instead={unseen.length ? reviewNext : undefined}
          onvalidate={actions.validate}
          onreviewedit={reviewEdit}
          onabandon={actions.abandon}
        />
      {/if}
    {/snippet}
    <TaskPageSidePanel
      {repoId}
      tables={data}
      {taskId}
      {viewer}
      {runner}
      bind:panel={sidePanel}
      minWidth={PANEL_MIN_TOOLS}
      {mode}
      review={card.column === "validation"}
      done={card.column === "done"}
      {taskBox}
      selection={measureSelection}
      selectionLabel="Selection"
      selectionActive={!!selected}
      {selected}
      footer={reviewSub !== undefined
        ? reviewFooter
        : claimableSub !== undefined
          ? claimFooter
          : undefined}
      bind:tab={panelTab}
      {compose}
      composerHint={selected ? `Comment on measure ${selected.label}…` : ""}
      {anchorShown}
      onanchor={showAnchorFor}
      oncomment={(task, kind, body, parent_id) =>
        actions.postComment(
          task,
          kind,
          body,
          parent_id,
          kind === "comment" ? selectedAnchor() : undefined,
        )}
      onresolve={actions.resolveComment}
    />
  {/if}
</div>

<style>
  .msg {
    margin: 24px auto;
    max-width: 640px;
    /* .review is a flex row; keep the message at content height. */
    align-self: flex-start;
  }
  .perr {
    padding: 14px;
    font-size: 12px;
    color: var(--danger);
  }

  /* The whole view: the score with the side panel beside it, filling the
     window under the navigation bar. */
  .review {
    flex: 1;
    min-height: 0;
    display: flex;
    background: var(--bg);
  }
  /* The side panel brings no outer spacing of its own; the score view's
     host row provides it there. Docked below the score it spans the width. */
  .review > :global(.spwrap:not(.docked)) {
    margin: 12px 16px 4px 0;
  }
  /* The score column: the preview's toolbar and the side panel share their
     top edge, 12px below the navigation bar. */
  .scorecol {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 12px 16px 0;
    box-sizing: border-box;
  }
</style>
