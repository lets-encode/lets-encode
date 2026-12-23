<!--
  One discussion comment as a card: avatar, author, elapsed/measure meta, a
  "Change request" label on a fail comment, body, measure anchor and the
  reply/resolve actions. Replies render indented without actions; a comment
  still being sent says so and has none either. Rendered in the side panel's
  comment list.
-->
<script lang="ts">
  import { auth } from "$lib/auth.svelte.ts";
  import { pendingVerdicts } from "$lib/pending-verdicts.svelte.ts";
  import type { CommandRunner } from "$lib/command-runner.svelte.ts";
  import type { CommentRow } from "$lib/campaign-tables.ts";
  import { handle } from "$lib/campaign-graph.ts";
  import { elapsed, initialOf } from "$lib/campaign-board.ts";
  import Icon from "./Icon.svelte";

  let {
    repoId,
    comment,
    logins,
    viewer,
    canPush,
    runner,
    review = false,
    settled = false,
    reply = false,
    inScore = false,
    anchorShown,
    onanchor,
    onreply,
    onresolve,
    replying = false,
    sending,
  }: {
    /** The campaign's repository id; task ids repeat across campaigns. */
    repoId: number;
    comment: CommentRow;
    logins: Record<string, string>;
    viewer: string;
    canPush: boolean;
    runner: CommandRunner;
    /** Tint the card's edge in the review colour instead of encoding blue. */
    review?: boolean;
    /** The task is done: a change request is part of its history, shown as
        an ordinary comment rather than in the fail colour. */
    settled?: boolean;
    /** Render as an indented reply: no pill, no actions. */
    reply?: boolean;
    /** Anchor links read as in-view highlights instead of score links. */
    inScore?: boolean;
    /** Whether the measures the comment names are marked in the score: the
        action then takes the mark away. */
    anchorShown?: (comment: CommentRow) => boolean;
    /** Show the comment's measure range in the score; absent hides the action. */
    onanchor?: (comment: CommentRow) => void;
    /** Start a reply to this comment; absent hides the Reply action. */
    onreply?: (comment: CommentRow) => void;
    onresolve: (comment_id: string) => Promise<unknown>;
    /** The comment field holds a reply to this comment. */
    replying?: boolean;
    /** The submission that posts this comment, which is not in the log yet;
        `stuck` once it takes longer than expected. */
    sending?: { url: string; number: number; stuck: boolean };
  } = $props();

  const login = $derived(handle(logins, comment.author_id));
  // A fail comment is the note of a review that sent the task back.
  const fail = $derived(comment.kind === "fail" && !settled);
  const changeRequest = $derived(comment.kind === "fail");
  const resolved = $derived(comment.resolved === "true");
  const canResolve = $derived(
    viewer !== "" && (canPush || comment.author_id === viewer),
  );

  let resolving = $state(false);
  // Pending from the click until the resolution PR's verdict lands: first the
  // foreground command, then its background entry in the verdict store.
  const resolvePending = $derived(
    resolving ||
      pendingVerdicts.isProcessing(
        { kind: "resolve", task: comment.task_id, comment: comment.comment_id },
        repoId,
      ),
  );

  // A resolution whose verdict did not land within the wait.
  const resolveStuck = $derived(
    pendingVerdicts.timedOut(
      { kind: "resolve", task: comment.task_id, comment: comment.comment_id },
      repoId,
    ),
  );

  async function resolve() {
    resolving = true;
    try {
      await onresolve(comment.comment_id);
    } finally {
      resolving = false;
    }
  }

  const measureLabel = $derived(
    comment.measure_start
      ? `m. ${comment.measure_start}${comment.measure_end && comment.measure_end !== comment.measure_start ? `–${comment.measure_end}` : ""}`
      : comment.page
        ? `page ${comment.page}`
        : "",
  );
  // On or off only for a comment that marks measures; one on a page turns to it.
  const marked = $derived(
    anchorShown && comment.measure_start ? anchorShown(comment) : undefined,
  );
  const anchorLabel = $derived(
    inScore
      ? comment.measure_start
        ? `Show ${measureLabel}${comment.page ? ` on page ${comment.page}` : ""}`
        : `Show on page ${comment.page}`
      : `Show ${measureLabel} in the score`,
  );
</script>

<div
  class="ccard face-tile"
  class:review
  class:reply
  class:resolved
  class:fail
  class:sending
  role={sending ? "status" : undefined}
>
  <div class="chead">
    <span class="avatar">{initialOf(login)}</span>
    <span class="cwho">{login}</span>
    <span class="cmeta">
      {#if sending?.stuck}
        · <a href={sending.url} target="_blank" rel="noreferrer"
          >#{sending.number}</a
        > is still being processed
      {:else if sending}
        <span class="spinner" aria-hidden="true"></span> sending…
      {:else if reply}
        · {elapsed(comment.timestamp)} · ↳ reply
      {:else}
        · {elapsed(comment.timestamp)}{measureLabel
          ? ` · ${measureLabel}`
          : ""}{resolved ? " · resolved" : ""}
      {/if}
    </span>
    {#if changeRequest}
      <span class="ckind" class:settled>Change request</span>
    {/if}
  </div>
  <span class="cbody">{comment.body}</span>
  {#if !reply && !sending && ((measureLabel && onanchor) || (onreply && auth.user) || (!resolved && canResolve))}
    <div class="cacts">
      {#if measureLabel && onanchor}
        <button
          type="button"
          class="anchor"
          class:on={marked}
          aria-pressed={marked}
          title={marked ? "Remove the red mark from the score" : undefined}
          onclick={() => onanchor(comment)}
        >
          {anchorLabel}
        </button>
      {/if}
      <!-- A thread being resolved takes no new replies. -->
      {#if onreply && auth.user && !resolvePending && !resolveStuck}
        <button
          type="button"
          class="btn btn-small"
          onclick={() => onreply(comment)}
        >
          <Icon name="reply" />Reply
        </button>
      {/if}
      {#if !resolved && canResolve}
        {#if resolvePending}
          <span class="resolving">
            <span class="spinner" aria-hidden="true"></span>
            Resolving…
          </span>
        {:else if resolveStuck}
          <span class="resolving"
            >Resolution <a
              href={resolveStuck.prUrl}
              target="_blank"
              rel="noreferrer">#{resolveStuck.prNumber}</a
            > is still being processed</span
          >
        {:else}
          <button
            type="button"
            class="btn btn-small"
            onclick={resolve}
            disabled={runner.busy || replying}
            title={replying
              ? "Send or cancel your reply to resolve this comment."
              : undefined}
          >
            <Icon name="check" />Resolve
          </button>
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  .ccard {
    display: flex;
    flex-direction: column;
    gap: 3px;
    border-left: 3px solid var(--info);
    padding: 6px 10px;
  }
  .ccard.review {
    border-left-color: var(--warn);
  }
  .ccard.fail {
    border-left-color: var(--danger-solid);
  }
  .ckind {
    margin-left: auto;
    flex: none;
    font-size: 11px;
    font-weight: 600;
    color: var(--danger);
  }
  .ckind.settled {
    color: var(--ink-faint);
  }
  .ccard.reply {
    margin-left: 14px;
  }
  /* Resolved: a grey edge and soft text, no fading, so it stays readable. */
  .ccard.resolved {
    border-left-color: var(--line-strong);
    box-shadow: none;
  }
  /* On its way into the log. */
  .ccard.sending {
    border-left-color: var(--line-strong);
    background: var(--bg-alt);
    box-shadow: none;
  }
  .ccard.sending .cmeta {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .ccard:is(.resolved, .sending) :is(.cwho, .cbody) {
    color: var(--ink-soft);
  }
  .chead {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }
  .cwho {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--ink);
  }
  .cmeta {
    font-size: 11px;
    color: var(--ink-faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cbody {
    font-size: 13px;
    color: var(--ink);
    line-height: 1.45;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  /* The anchor is 24px tall to tap, 32px on a touch screen. */
  .anchor {
    min-height: 24px;
    display: inline-flex;
    align-items: center;
  }
  @media (pointer: coarse) {
    .anchor {
      min-height: 32px;
    }
  }
  .anchor {
    margin-right: auto;
    font-size: 12px;
    font-weight: 600;
    color: var(--info);
    cursor: pointer;
    background: none;
    border: none;
    padding: 0;
    text-align: left;
    font-family: inherit;
  }
  /* Its text stays in place under the fill. */
  .anchor.on {
    color: var(--st-on);
    background: var(--st-tint);
    border-radius: var(--radius-pill);
    padding: 0 10px;
    margin-left: -10px;
  }
  /* The actions sit on the card's paper in the soft fill. */
  .cacts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: 3px;
    --btn-bg: var(--soft);
    --btn-shadow: none;
    --btn-bg-hover: var(--soft-hover);
  }
  .resolving {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    font-weight: 600;
    color: var(--ink-faint);
  }
</style>
