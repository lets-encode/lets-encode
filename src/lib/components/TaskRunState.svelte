<!--
  The task-anchored view of a background GitHub run: while a submission opened for
  this task is being processed, the task's kanban card, its panel and the
  editor views show it as a pill that settles in place when the
  verdict lands. Rejections additionally take the viewport over
  (PendingVerdicts.svelte).
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import {
    acceptedNote,
    pendingVerdicts,
  } from "$lib/pending-verdicts.svelte.ts";

  let {
    repoId,
    task,
    short = false,
    large = false,
  }: {
    /** The campaign's repository id; task ids repeat across campaigns. */
    repoId: number;
    /** The task id whose run state renders, e.g. "T0002". */
    task: string;
    /** Name the submission by its number alone, e.g. "processing #29…". */
    short?: boolean;
    /** Render at the next-task card's text size. */
    large?: boolean;
  } = $props();

  const entry = $derived(pendingVerdicts.forTask(task, repoId));
  // What the acceptance says besides.
  const note = $derived(
    entry?.state === "accepted" ? acceptedNote(entry.message) : "",
  );
  const sub = $derived(short ? "" : "submission ");
</script>

<!-- A live region that is always present, so a run state appearing in it
     is announced; empty, it takes no room. -->
<div class="live" class:vh={!entry} aria-live="polite">
  {#if entry}
    <div
      class="runstate {entry.state}"
      class:large
      title={short && entry.prNumber
        ? `submission #${entry.prNumber}`
        : undefined}
    >
      {#if entry.state === "opening"}
        <span class="spinner" aria-hidden="true"></span>
        <span>{short ? "opening…" : "opening the submission…"}</span>
      {:else if entry.state === "processing"}
        <span class="spinner" aria-hidden="true"></span>
        <span
          >processing
          <a
            href={entry.prUrl}
            target="_blank"
            rel="noreferrer"
            onclick={(e) => e.stopPropagation()}>{sub}#{entry.prNumber}</a
          >…</span
        >
      {:else if entry.state === "accepted"}
        <span class="mark" aria-hidden="true"
          ><Icon name="check" size={12} /></span
        >
        <span
          >{sub}#{entry.prNumber} accepted{#if note}.
            <span class="outside">{note}</span>{/if}</span
        >
      {:else if entry.state === "timeout"}
        <span class="mark" aria-hidden="true">…</span>
        <span
          ><a
            href={entry.prUrl}
            target="_blank"
            rel="noreferrer"
            onclick={(e) => e.stopPropagation()}>{sub}#{entry.prNumber}</a
          >{short ? " still processing" : " is still being processed"}</span
        >
      {:else}
        <span class="mark" aria-hidden="true"
          ><Icon name="warning" size={12} /></span
        >
        <span
          >{entry.runFailed
            ? `run for ${sub}#${entry.prNumber} failed`
            : entry.prNumber
              ? `${sub}#${entry.prNumber} rejected`
              : "submission failed"}</span
        >
      {/if}
    </div>
  {/if}
</div>

<style>
  .runstate {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 3px 10px;
    /* Full pill on one line; a rounded box where the text wraps. */
    border-radius: var(--radius-panel);
    font-size: 11.5px;
    font-weight: 600;
    line-height: 1.25;
    width: fit-content;
    max-width: 100%;
    box-sizing: border-box;
    color: var(--ink-soft);
    background: var(--card);
    border: 1px solid var(--line);
  }
  .runstate .spinner {
    border-color: color-mix(in srgb, var(--st) 30%, var(--card));
    border-top-color: var(--st);
  }
  .runstate.large {
    font-size: 13px;
  }
  .runstate a {
    color: var(--link);
  }
  .runstate.accepted {
    color: var(--ok);
    background: var(--ok-bg);
    border-color: var(--ok-line);
  }
  .runstate.timeout {
    color: var(--warn);
    background: var(--warn-bg);
    border-color: var(--warn-line);
  }
  .runstate.rejected {
    color: var(--danger);
    background: var(--danger-bg);
    border-color: var(--danger-line);
  }
  .outside {
    color: var(--ink);
  }
  .mark {
    flex: none;
  }
</style>
