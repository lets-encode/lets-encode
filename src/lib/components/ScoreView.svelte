<!--
  The full-page score view: one piece's score takes over the campaign page,
  with the side panel beside it — the ?task= task when one is selected, else
  the campaign. Comment anchors on this piece turn the score to their page
  and highlight their measures; a comment posted while a measure is selected
  carries that measure. The panel shows the selected measure and the
  comments as two tabs; a button in the heading row hides and shows it. The
  view is addressed by the campaign page's ?score= parameter; the back link
  returns to the campaign.
-->
<script module lang="ts">
  // Whether the side panel is hidden; held for the session across views.
  let panelHidden = $state(false);
</script>

<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import { auth } from "$lib/auth.svelte.ts";
  import Icon from "./Icon.svelte";
  import MeasureSelection from "./MeasureSelection.svelte";
  import type { CommentAnchorInput, Result } from "$lib/commands.ts";
  import {
    commentAnchor,
    marksComment,
    pieceLabel,
    clipTitle,
  } from "$lib/campaign-tables.ts";
  import type { MeasureAnchor } from "$lib/editor-units.ts";
  import type { CommandRunner } from "$lib/command-runner.svelte.ts";
  import type { CommentRow, PieceRef } from "$lib/campaign-tables.ts";
  import { anchorCell } from "$lib/campaign-submit.ts";
  import type { BoardCard } from "$lib/campaign-board.ts";
  import { PANEL_MIN_TOOLS, type SidePanelState } from "$lib/side-panels.ts";
  import { MediaQuery } from "svelte/reactivity";
  import { scoreViewHelp } from "$lib/score-view-help.ts";
  import RepoScorePreview from "./RepoScorePreview.svelte";
  import SidePanel from "./SidePanel.svelte";

  let {
    repoId,
    piece,
    campaignTitle,
    owner,
    repo,
    startPage = 0,
    anchor = null,
    card,
    cardOnPiece,
    cardZone = 0,
    taskBox,
    footer,
    banner,
    comments,
    logins,
    viewer,
    canPush,
    runner,
    panel = $bindable(),
    ondeselect,
    onopenanchor,
    oncomment,
    onresolve,
  }: {
    /** The campaign's repository id; task ids repeat across campaigns. */
    repoId: number;
    piece: PieceRef;
    campaignTitle: string;
    owner: string;
    repo: string;
    /** The page the score opens at, 0-based. */
    startPage?: number;
    /** A measure range to open highlighted (from a comment anchor). */
    anchor?: MeasureAnchor | null;
    /** The selected task, or null for the campaign. */
    card: BoardCard | null;
    /** Whether the selected task is a task of this piece. */
    cardOnPiece: boolean;
    cardZone?: number;
    /** The selected task's box. */
    taskBox?: Snippet;
    /** The selected task's actions, in the side panel's footer. */
    footer?: Snippet;
    /** A row at the side panel's top. */
    banner?: Snippet;
    comments: CommentRow[];
    logins: Record<string, string>;
    viewer: string;
    canPush: boolean;
    runner: CommandRunner;
    panel: SidePanelState;
    ondeselect: () => void;
    /** Show an anchor on another piece (the campaign page reopens the view). */
    onopenanchor: (comment: CommentRow) => void;
    oncomment: (
      task: string,
      kind: string,
      body: string,
      parent_id: string,
      anchor?: CommentAnchorInput,
    ) => Promise<Result | null>;
    onresolve: (comment_id: string) => Promise<unknown>;
  } = $props();

  const coarse = new MediaQuery("(pointer: coarse)", false);
  let preview = $state<ReturnType<typeof RepoScorePreview>>();
  // svelte-ignore state_referenced_locally -- an initial value by contract
  let shownAnchor = $state(anchor);

  // The measure selected in the score, and the page it sits on: a comment
  // posted then carries it.
  let selected = $state<{ label: string; page: number } | null>(null);
  function onmeasureselect(label: string | null, at: number | null) {
    selected =
      label === null
        ? null
        : { label, page: preview?.pageOfMeasure(label, at) ?? 0 };
  }
  // The side panel's tab: the selected measure, else the comments.
  let panelTab = $state<"selection" | "comments">("comments");
  // A comment button counts up to open the panel's comment field.
  let compose = $state(0);
  $effect(() => {
    const tab = selected ? "selection" : "comments";
    untrack(() => (panelTab = tab));
  });
  const task = $derived(card?.task ?? "");
  // A campaign comment names this piece with its anchor; a task comment
  // carries the anchor only when the task is on this piece. A reply carries
  // none.
  const selectionAnchor = (): CommentAnchorInput | undefined =>
    selected && (task === "" || cardOnPiece)
      ? {
          page: String(selected.page + 1),
          measure_start: anchorCell(selected.label),
          measure_end: anchorCell(selected.label),
          fragment: task === "" ? piece.path : "",
        }
      : undefined;

  let heading = $state<HTMLHeadingElement>();
  /** Move focus to the view's heading, the piece name. */
  export function focusHeading() {
    heading?.focus();
  }

  /** Turn the open score to a page (0-based), highlighting `range` when
      given; the campaign page calls it for links into the score shown. */
  export function show(page: number | undefined, range: MeasureAnchor | null) {
    if (range) {
      shownAnchor = range;
      preview?.setZones(true);
    }
    if (page !== undefined) preview?.showPage(page);
  }

  const onThisPiece = (c: CommentRow) =>
    c.task_id === "" ? c.fragment === piece.path : cardOnPiece;
  const anchorShown = (c: CommentRow) =>
    onThisPiece(c) && marksComment(shownAnchor, c);
  function showAnchor(c: CommentRow) {
    if (!onThisPiece(c)) {
      onopenanchor(c);
      return;
    }
    if (anchorShown(c)) {
      shownAnchor = null;
      return;
    }
    shownAnchor = commentAnchor(c);
    preview?.setZones(true);
    if (shownAnchor.page) preview?.showPage(shownAnchor.page - 1);
  }
</script>

<!-- The selected measure, in the side panel's Selection tab. -->
{#snippet measureSelection()}
  <MeasureSelection
    label={selected?.label ?? null}
    page={selected?.page ?? -1}
    {preview}
    oncomment={auth.user && selectionAnchor() ? () => compose++ : undefined}
    empty="Select a measure on the score to comment on it."
  />
{/snippet}

<div class="scoreview">
  <div class="shead">
    <h1
      class="sectitle sname"
      bind:this={heading}
      tabindex="-1"
      title={pieceLabel(piece)}
    >
      {clipTitle(pieceLabel(piece))}
    </h1>
    {#if campaignTitle !== pieceLabel(piece)}
      <span class="scamp">{campaignTitle}</span>
    {/if}
    <button
      type="button"
      class="btn panelbtn on-tint"
      aria-expanded={!panelHidden}
      onclick={() => (panelHidden = !panelHidden)}
      title={panelHidden
        ? "Show the task and comments panel"
        : "Hide the task and comments panel"}
      ><Icon name="side-panel" />{panelHidden
        ? "Show panel"
        : "Hide panel"}</button
    >
  </div>
  <div class="srow sidehost">
    <div class="smain">
      <RepoScorePreview
        bind:this={preview}
        {owner}
        {repo}
        fragment={piece.path}
        {startPage}
        anchor={shownAnchor}
        selectMarked
        help={scoreViewHelp({
          reviewing: false,
          segment: false,
          coarse: coarse.current,
        })}
        {onmeasureselect}
        onunmark={() => (shownAnchor = null)}
      />
    </div>
    <!-- Hidden, the panel stays mounted so a comment draft and the tab are
         kept. -->
    <div class="panelslot" class:hidden={panelHidden}>
      <SidePanel
        {task}
        {repoId}
        zone={card ? cardZone : 0}
        review={card?.column === "validation"}
        {comments}
        {logins}
        {viewer}
        {canPush}
        {runner}
        bind:panel
        minWidth={PANEL_MIN_TOOLS}
        inScore
        composerHint={selectionAnchor() && selected
          ? `Comment on measure ${selected.label}…`
          : ""}
        {banner}
        taskBox={card ? taskBox : undefined}
        {footer}
        selection={measureSelection}
        bind:tab={panelTab}
        {compose}
        ondeselect={card ? ondeselect : undefined}
        {anchorShown}
        onanchor={showAnchor}
        oncomment={(kind, body, parent_id) =>
          oncomment(
            task,
            kind,
            body,
            parent_id,
            kind === "comment" ? selectionAnchor() : undefined,
          )}
        {onresolve}
      />
    </div>
  </div>
</div>

<style>
  .scoreview {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 18px 32px 8px;
  }
  .shead {
    flex: none;
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .sname {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .scamp {
    font-size: 12.5px;
    color: var(--ink-faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* A phone has room for the piece's name only; the back link leads to the
     campaign. */
  @media (max-width: 560px) {
    .scamp {
      display: none;
    }
  }
  .panelbtn {
    flex: none;
    margin-left: auto;
  }
  /* The slot leaves the panel to lay itself out in the row. */
  .panelslot {
    display: contents;
  }
  .panelslot.hidden {
    display: none;
  }
  .srow {
    flex: 1;
    min-height: 0;
    display: flex;
    gap: 14px;
  }
  .smain {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  /* Docked panel (DOCKED_QUERY in side-panels.ts): the panel spans the
     window's width under the score. */
  @media (orientation: portrait) and (max-width: 1100px) {
    .scoreview {
      padding: 10px 0 0;
      gap: 8px;
    }
    .shead,
    .smain {
      padding: 0 12px;
    }
  }
</style>
