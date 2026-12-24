<!--
  A task's box in the side panel (SidePanel.svelte) of the campaign page, the
  review view and the pre-task editors: one continuous card — piece-tinted
  header with the task's name over its piece, status pill, who submitted the
  work and, for the owner, the reviews others hold or gave (folded in the task's
  own view and docked, DOCKED_QUERY). The task's actions are in the panel's
  footer (TaskActions, ReviewActions, ClaimFooter).
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { DOCKED_QUERY } from "$lib/side-panels.ts";
  import Icon from "$lib/components/Icon.svelte";
  import Notice, { splitMessage } from "$lib/components/Notice.svelte";
  import type { CommandRunner } from "$lib/command-runner.svelte.ts";
  import { findRow } from "$lib/campaign-tables.ts";
  import type { LockRow, StateRow } from "$lib/campaign-tables.ts";
  import { handle, preTaskInstruction } from "$lib/campaign-graph.ts";
  import { pendingVerdicts } from "$lib/pending-verdicts.svelte.ts";
  import { REASON_TEXT } from "$lib/coordinator-policy.ts";
  import { encodingClaimOf } from "$lib/campaign-claim.ts";
  import {
    buildRecord,
    cardAction,
    cardPill,
    cardSummary,
    expiresIn,
    timeAgo,
    reviewCount,
    stageOf,
  } from "$lib/campaign-board.ts";
  import type { BoardCard } from "$lib/campaign-board.ts";
  import { reviewWait } from "$lib/work-mode.ts";
  import type { WorkMode } from "$lib/work-mode.ts";
  import TaskHeading from "./TaskHeading.svelte";
  import TaskRunState from "./TaskRunState.svelte";
  import ValidationRecord from "./ValidationRecord.svelte";

  let {
    repoId,
    card,
    pieceName,
    zone = 0,
    locks,
    rows,
    logins,
    viewer,
    canPush,
    runner,
    editorError = null,
    changeRequestUrl,
    mode,
    tools,
    headAction,
    instruction = null,
  }: {
    /** The campaign's repository id; task ids repeat across campaigns. */
    repoId: number;
    card: BoardCard;
    /** The display name of the task's piece. */
    pieceName: string;
    /** The piece's colour slot, 1-based (--zone-N); 0 takes --zone from the
        surrounding side panel. */
    zone?: number;
    locks: LockRow[];
    rows: StateRow[];
    logins: Record<string, string>;
    viewer: string;
    canPush: boolean;
    runner: CommandRunner;
    /** An error from the return from mei-friend; `label` names mei-friend
        when the text is its own message, `confirm` offers the action the
        return did not take. */
    editorError?: {
      label: string;
      text: string;
      confirm?: { label: string; run: () => void };
    } | null;
    /** The web address of the campaign's pull request `number`, for the
        link of a rejected submission. */
    changeRequestUrl?: (number: number) => string;
    /** What the viewer does in the task's own view (the review view or the
        pre-task's editor), where the box sits in it. */
    mode?: WorkMode;
    /** The view's own controls, below the status row. */
    tools?: Snippet;
    /** A control at the heading's right end (the side panel's comments
        button). */
    headAction?: Snippet;
    /** What the view asks of the volunteer now, in place of the task's own
        text. */
    instruction?: string | null;
  } = $props();

  const inView = $derived(mode !== undefined);
  // A submission's run state takes the status pill's place while it shows.
  const runState = $derived(pendingVerdicts.forTask(card.task, repoId));
  /** The viewer's encoding claim on the task, if any. */
  const myEncodingLock = $derived(encodingClaimOf(locks, card.task, viewer));
  const record = $derived(buildRecord(card, viewer, logins));
  /** The viewer may claim a review of the task right now. */
  const claimableReview = $derived(cardAction(card, viewer) === "claim-review");
  /** The viewer holds a review of the task. */
  const myReview = $derived(record.some((r) => r.mine));
  /** Why the viewer's last submission of the task was not made. */
  const notSubmitted = $derived(
    myEncodingLock && !runState
      ? pendingVerdicts.notSubmitted(
          card.task,
          repoId,
          viewer,
          myEncodingLock.timestamp,
          card.rejected,
        )
      : "",
  );
  /** The other reviews held and given, for the owner. */
  const otherReviews = $derived(
    canPush
      ? record.filter(
          (r) => !r.mine && (r.key === "review" || r.key === "pass"),
        )
      : [],
  );
  const compact = new MediaQuery(DOCKED_QUERY, false);
  /** When the viewer's claim on a review of the task expires. */
  const myReviewLock = $derived.by(() => {
    const mine = record.find((r) => r.mine);
    return locks.find(
      (l) =>
        l.task_id === card.task &&
        l.subtask_id === mine?.sub &&
        l.kind === "validation" &&
        l.user_id === viewer,
    );
  });
  const reviewEnds = $derived(
    myReviewLock ? expiresIn(myReviewLock.expires) : "",
  );
  // In the task's own view the panel's first line says that the viewer edits
  // or reviews it.
  const pill = $derived(
    inView && card.worker?.mine
      ? card.worker.expires
      : [
          inView && reviewEnds ? reviewCount(card) : cardPill(card, viewer),
          reviewEnds,
        ]
          .filter(Boolean)
          .join(" · "),
  );
  const pillTitle = $derived.by(() => {
    const ends = (lock: LockRow) =>
      `Your claim ends ${new Date(lock.expires).toLocaleString()}.`;
    if (card.keptFrom)
      return `${card.keptFrom}'s claim ran out with unsubmitted changes. The next claim continues from them.`;
    if (myEncodingLock && card.column === "encoding")
      return `${ends(myEncodingLock)} Submit before then; afterwards the task is open to others.`;
    if (myReviewLock)
      return `${ends(myReviewLock)} Finish the review before then; afterwards it is open to others.`;
    return card.column === "done" ? card.doneLine : undefined;
  });

  // Who submitted the work and when; a review's first line names them already.
  const taskState = $derived(findRow(rows, card.task, ""));
  const submitted = $derived.by(() => {
    if (!taskState?.encoder) return "";
    const ago = timeAgo(taskState.encoded_at);
    return mode?.kind === "review"
      ? ago && `submitted ${ago}`
      : [`submitted by ${handle(logins, taskState.encoder)}`, ago]
          .filter(Boolean)
          .join(" · ");
  });

  // What the task asks of the volunteer, and for the score definition how its
  // view is used: the panel is where a touch screen reads it. In the task's own
  // view a viewer who only reads it has nothing to do; the mode says why.
  const help = $derived.by(() => {
    if (card.column === "done" || mode?.kind === "read") return "";
    if (instruction) return instruction;
    if (card.column === "validation")
      return viewer && !claimableReview && !myReview
        ? `${reviewWait(card)}.`
        : cardSummary(card);
    return card.pre
      ? preTaskInstruction(card.locator, true)
      : cardSummary(card);
  });

  // The stage whose colour the box and its side panel take (ui.css).
  const stage = $derived(mode?.stage ?? stageOf(card));
</script>

<div
  class="taskcard on-tint"
  data-stage={stage}
  style={zone ? `--zone: var(--zone-${zone})` : ""}
>
  <div class="tsphead">
    <TaskHeading
      description={card.description}
      scope={card.scope}
      piece={pieceName}
      task={canPush ? card.task : ""}
    />
    {@render headAction?.()}
  </div>
  <div class="statusrow">
    <TaskRunState task={card.task} {repoId} />
    {#if !runState}
      <span class="chip" title={pillTitle}>{pill}</span>
    {/if}
    {#if submitted}<span class="submitted">{submitted}</span>{/if}
    {#if help}
      <p class="help" class:inview={inView}>{help}</p>
    {/if}
  </div>
  {#if notSubmitted}
    <Notice
      tone="err"
      surface="inline"
      title="Not submitted"
      detail={notSubmitted}
    />
  {:else if card.rejected && !runState}
    {@const { pr, reason } = card.rejected}
    {@const why = REASON_TEXT[reason] ?? reason}
    {#snippet rejectedTitle()}
      Submission {#if changeRequestUrl && pr}<a
          href={changeRequestUrl(Number(pr))}
          target="_blank"
          rel="noreferrer">#{pr}</a
        >{:else if pr}#{pr}{/if} rejected
    {/snippet}
    <Notice
      tone="err"
      surface="inline"
      title={rejectedTitle}
      detail={`${why.charAt(0).toUpperCase()}${why.slice(1)}.`}
    />
  {/if}
  {#if editorError}
    {@const text = editorError.label
      ? { title: editorError.label, detail: editorError.text }
      : splitMessage(editorError.text)}
    <Notice
      tone="err"
      surface="inline"
      title={text.title}
      detail={text.detail}
      action={editorError.confirm
        ? {
            label: editorError.confirm.label,
            run: editorError.confirm.run,
            disabled: runner.busy,
          }
        : undefined}
    />
  {/if}
  {@render tools?.()}
  {#if otherReviews.length}
    {#snippet reviews()}
      <ValidationRecord
        task={card.task}
        rows={otherReviews}
        numbered={card.slots.length > 1}
        {locks}
      />
    {/snippet}
    {#if inView || compact.current}
      <details class="more">
        <summary><span>Reviews</span><Icon name="chevron-down" /></summary>
        <div class="section">{@render reviews()}</div>
      </details>
    {:else}
      <div class="section">
        <span class="seclbl">Reviews</span>
        {@render reviews()}
      </div>
    {/if}
  {/if}
</div>

<style>
  /* The box is the top of its side panel's sheet (SidePanel): the heading
     and status in the stage's wash, the reviews on slate below, each section under a hairline. Buttons sit on paper. */
  .taskcard {
    overflow-x: hidden;
  }
  /* The heading's width is a container (taskhead), so a control at its
     right end can drop its label where the heading is narrow. */
  .tsphead {
    container: taskhead / inline-size;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    background: var(--st-wash);
    padding: 10px 16px 4px;
  }
  .tsphead > :global(.taskheading) {
    flex: 1;
  }
  .statusrow {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    padding: 6px 16px 14px;
    background: var(--st-wash);
  }
  .submitted {
    font-size: 12px;
    color: var(--ink-soft);
  }
  .help {
    flex-basis: 100%;
    margin: 0;
    font-size: 12px;
    line-height: 1.45;
    color: var(--ink-soft);
  }
  /* In the task's own view beside the pages it has room for two lines also
     where it takes one, so the controls below keep their place while the
     panel's width changes. */
  .help.inview {
    min-height: 2.9em;
  }
  @media (orientation: portrait) and (max-width: 1100px) {
    .help.inview {
      min-height: 0;
    }
  }
  .more .section {
    padding-top: 0;
    border-top: 0;
  }
  .section {
    padding: 12px 16px;
    background: var(--band);
    border-top: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .more {
    background: var(--band);
    border-top: 1px solid var(--line);
  }
  .more summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 36px;
    padding: 0 16px;
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-soft);
    cursor: pointer;
    list-style: none;
  }
  .more summary::-webkit-details-marker {
    display: none;
  }
  .more summary :global(svg) {
    transition: transform var(--dur-short) var(--ease);
  }
  .more[open] summary :global(svg) {
    transform: rotate(180deg);
  }
  @media (prefers-reduced-motion: reduce) {
    .more summary :global(svg) {
      transition: none;
    }
  }
  .seclbl {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-soft);
  }
</style>
