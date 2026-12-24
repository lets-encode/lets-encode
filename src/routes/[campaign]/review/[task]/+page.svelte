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
  import type { Snippet } from "svelte";
  import { page } from "$app/state";
  import { recordCampaignTitle } from "$lib/campaign-title.svelte.ts";
  import { goto } from "$app/navigation";
  import { auth, login, forge } from "$lib/auth.svelte.ts";
  import type { ForgeClient } from "$lib/forge/types.ts";
  import {
    CommandRunner,
    readForge,
    viewerId,
    openMeiFriend,
  } from "$lib/command-runner.svelte.ts";
  import { commands, invoke, commentInput } from "$lib/commands.ts";
  import { startAutoRefresh } from "$lib/auto-refresh.ts";
  import { anchorCell } from "$lib/campaign-submit.ts";
  import type {
    CommandContext,
    CommentAnchorInput,
    Result,
    FailComment,
  } from "$lib/commands.ts";
  import { CampaignResolution } from "$lib/campaign-resolution.svelte.ts";
  import { campaignLoadFailure } from "$lib/campaign-resolve.ts";
  import {
    findRow,
    pieceNamesOf,
    piecePreparationsOf,
    commentAnchor,
    marksComment,
  } from "$lib/campaign-tables.ts";
  import type { MeasureAnchor } from "$lib/editor-units.ts";
  import type {
    TaskRow,
    StateRow,
    LockRow,
    HistoryRow,
    CommentRow,
    PieceRef,
  } from "$lib/campaign-tables.ts";
  import { preTaskHref, segmentOfLocator } from "$lib/campaign-graph.ts";
  import { segmentPlace } from "$lib/segment-places.ts";
  import { buildBoard, buildRecord, cardAction } from "$lib/campaign-board.ts";
  import { workMode } from "$lib/work-mode.ts";
  import { liveLocks } from "$lib/campaign-reaper.ts";
  import { pendingVerdicts } from "$lib/pending-verdicts.svelte.ts";
  import { PANEL_MIN_TOOLS, readSidePanel } from "$lib/side-panels.ts";
  import LoadingOverlay from "$lib/components/LoadingOverlay.svelte";
  import PageState from "$lib/components/PageState.svelte";
  import RunnerBanner from "$lib/components/RunnerBanner.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import TaskPageSidePanel from "$lib/components/TaskPageSidePanel.svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { scoreViewHelp } from "$lib/score-view-help.ts";
  import RepoScorePreview from "$lib/components/RepoScorePreview.svelte";
  import TaskBox from "$lib/components/TaskBox.svelte";
  import ClaimFooter from "$lib/components/ClaimFooter.svelte";
  import ReviewActions from "$lib/components/ReviewActions.svelte";
  import Icon from "$lib/components/Icon.svelte";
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

  let loading = $state(false);
  let loaded = $state(false);
  let loadError = $state<string | null>(null);
  let notInitialised = $state(false);
  let canPush = $state(false);
  let taskDefs = $state<TaskRow[]>([]);
  let rows = $state<StateRow[]>([]);
  let validationColumns = $state<string[]>([]);
  let tableLocks = $state<LockRow[]>([]);
  let history = $state<HistoryRow[]>([]);
  let comments = $state<CommentRow[]>([]);
  let pieces = $state<PieceRef[]>([]);
  let logins = $state<Record<string, string>>({});
  let passThreshold = $state(1);
  let allowSelfValidation = $state(false);

  const runner = new CommandRunner();

  // The clock claim expiries count against, a minute at a time.
  let now = $state(Date.now());
  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 60_000);
    return () => clearInterval(timer);
  });
  // A lock past its `expires` stops holding its task on the next tick.
  const locks = $derived(liveLocks(tableLocks, now));

  const board = $derived(
    buildBoard(
      {
        taskDefs,
        rows,
        validationColumns,
        locks,
        passThreshold,
        allowSelfValidation,
      },
      comments,
      history,
      viewer,
      logins,
      pieceNamesOf(pieces),
      undefined,
      piecePreparationsOf(pieces),
    ),
  );
  const card = $derived(
    board.columns.flatMap((c) => c.cards).find((c) => c.task === taskId) ??
      null,
  );
  /** The review slot the viewer holds on the task, if any. */
  const reviewSub = $derived(
    card ? buildRecord(card, viewer).find((r) => r.mine)?.sub : undefined,
  );
  const mode = $derived(
    card
      ? workMode(card, {
          viewer,
          logins,
          encoder: findRow(rows, taskId, "")?.encoder,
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
  const taskDef = $derived(findRow(taskDefs, taskId, ""));
  const fragment = $derived(taskDef?.fragment ?? "");
  /** When the task's encoding was accepted: a new time means a new score. */
  const encodedAt = $derived(findRow(rows, taskId, "")?.encoded_at ?? "");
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

  // The side panel beside the score; the tables it reads are the ones this
  // page already loads.
  let sidePanel = $state(readSidePanel());
  const panelTables = $derived({
    taskDefs,
    comments,
    pieces,
    logins,
    canPush,
  });

  const ctx = (f: ForgeClient): CommandContext =>
    runner.context(f, { repoId, owner, repo, campaign });

  // The default branch's head commit the shown tables were read at; null when
  // it could not be read.
  let headSha: string | null = null;

  // Read the tracking tables for the task's record, discussion and controls.
  // Only the first read shows the loading state; refreshes update in place.
  // A background poll's failed read keeps the shown tables and throws.
  async function load(background = false) {
    const f = readForge();
    // The title is recorded under the name it was read for.
    const name = campaign;
    if (!loaded) loading = true;
    if (!background) loadError = null;
    try {
      const tables = await invoke(commands.readTables, {}, ctx(f));
      headSha = tables.headSha;
      notInitialised = tables.notInitialised;
      recordCampaignTitle(name, tables.title);
      canPush = tables.canPush;
      taskDefs = tables.taskDefs;
      rows = tables.rows;
      validationColumns = tables.validationColumns;
      tableLocks = tables.locks;
      history = tables.history;
      comments = tables.comments;
      pieces = tables.pieces;
      logins = tables.logins;
      passThreshold = tables.passThreshold;
      allowSelfValidation = tables.allowSelfValidation;
      loaded = true;
    } catch (e) {
      if (background) throw e;
      loadError = campaignLoadFailure(e);
    } finally {
      loading = false;
    }
  }

  $effect(() => runner.settle(history));
  $effect(() => {
    if (auth.status !== "loading" && owner && repo && !loaded) load();
  });

  // Other reviewers' verdicts, review edits and comments: the tables are read
  // again whenever the default branch has moved since the last read.
  $effect(() => {
    if (!owner || !repo) return;
    return startAutoRefresh({
      interval: () => (auth.user ? 10_000 : 300_000),
      held: () => !loaded || loading || runner.busy,
      poll: async () => {
        const { sha } = await readForge().getRepoHead(owner, repo);
        if (sha !== headSha) await load(true);
      },
    });
  });

  // Background verdicts on this campaign refresh the tables when they land —
  // unless a command overlay is up, whose own after-refresh will catch the
  // change.
  $effect(() =>
    pendingVerdicts.onSettled((entry) => {
      if (entry.repoId === repoId && !runner.busy && owner && repo) load();
    }),
  );

  // Run a command: show the busy overlay, capture its result banner, then
  // refresh the tables. A verdict returns to the campaign page,
  // where its run state shows on the task.
  async function run(
    command: (c: CommandContext) => Promise<Result>,
    opts: { overviewOnSuccess?: boolean } = {},
  ) {
    const f = forge();
    if (!f) return null;
    return runner.run(
      () => command(ctx(f)),
      async (result) => {
        if (result.error) return;
        if (opts.overviewOnSuccess) {
          if (result.ok && result.outcome !== "pending")
            await goto(`/${campaign}`);
          return;
        }
        // A background command changed nothing yet — the settle listener
        // refreshes when its verdict lands.
        if (result.background) return;
        runner.log.step("Refreshing tables…");
        await load();
      },
    );
  }

  // The panel's first line says that the review is held: no notice besides.
  const claim = async (task_id: string, subtask_id: string) => {
    await run((c) =>
      invoke(commands.claimValidation, { task_id, subtask_id }, c),
    );
    runner.clearSuccess();
  };
  /** The review slot the viewer can claim, if any. */
  const claimableSub = $derived(
    auth.user && card && cardAction(card, viewer) === "claim-review"
      ? card.slots.find((s) => s.claimable)?.sub
      : undefined,
  );

  const validate = (
    task_id: string,
    subtask_id: string,
    verdict: string,
    comments?: FailComment[],
  ) =>
    run(
      (c) =>
        invoke(
          commands.submitValidation,
          { task_id, subtask_id, verdict, ...(comments ? { comments } : {}) },
          c,
        ),
      { overviewOnSuccess: true },
    );

  // Switch the held review to editing, then open the score in mei-friend.
  const reviewEdit = async (
    task_id: string,
    subtask_id: string,
    comment: FailComment,
  ) => {
    const result = await run(async (c) => {
      const edit = await invoke(
        commands.reviewEdit,
        { task_id, subtask_id, comment },
        c,
      );
      if (!edit.ok || edit.outcome === "pending") return edit;
      return invoke(
        commands.openEditor,
        { task_id, campaign, base: location.origin },
        c,
      );
    });
    openMeiFriend(result);
    return result;
  };

  const abandon = (task_id: string, subtask_id: string) =>
    run((c) => invoke(commands.abandon, { task_id, subtask_id }, c), {
      overviewOnSuccess: true,
    });

  const postComment = (
    task_id: string,
    kind: string,
    body: string,
    parent_id: string,
  ) =>
    run((c) =>
      invoke(
        commands.submitComment,
        commentInput(
          task_id,
          kind,
          body,
          parent_id,
          kind === "comment" ? selectedAnchor() : undefined,
        ),
        c,
      ),
    );

  const resolveCommentRow = (comment_id: string) =>
    run((c) => invoke(commands.resolveComment, { comment_id }, c));
</script>

<svelte:head>
  <title>{card ? card.title : "Review"} · Let's Encode!</title>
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
  {:else if !place.resolved || loading}
    <PageState loading="the task" />
  {:else if loadError}
    <PageState error={loadError} onretry={() => load()} />
  {:else if notInitialised}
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
        {locks}
        {rows}
        {logins}
        {viewer}
        {canPush}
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
          onclaim={() => claim(card.task, claimableSub)}
        />
      {/if}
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
          onvalidate={(sub, verdict, comments) =>
            validate(card.task, sub, verdict, comments)}
          onreviewedit={(sub, comment) => reviewEdit(card.task, sub, comment)}
          onabandon={(sub) => abandon(card.task, sub)}
        />
      {/if}
    {/snippet}
    <TaskPageSidePanel
      {repoId}
      tables={panelTables}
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
      oncomment={postComment}
      onresolve={resolveCommentRow}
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
