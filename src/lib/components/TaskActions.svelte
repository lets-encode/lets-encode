<!--
  What the viewer can do next with a task (cardAction): claim it, continue the
  claim they hold or give it back, claim or continue a review, or view a
  finished task. The campaign page puts it into the side panel's
  footer and leaves it out for a task the viewer cannot act on.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import { auth } from "$lib/auth.svelte.ts";
  import type { CommandRunner } from "$lib/command-runner.svelte.ts";
  import {
    reviewHref,
    reviewViewHref,
    taskAction,
    taskActionHref,
    workPlace,
    type TaskAction,
  } from "$lib/campaign-graph.ts";
  import { cardAction } from "$lib/campaign-board.ts";
  import type { BoardCard } from "$lib/campaign-board.ts";
  import { pendingVerdicts } from "$lib/pending-verdicts.svelte.ts";
  import AbandonButton from "./AbandonButton.svelte";

  let {
    repoId,
    card,
    campaign,
    viewer,
    runner,
    onclaim,
    oneditor,
    unsubmitted,
    onabandon,
  }: {
    /** The campaign's repository id; task ids repeat across campaigns. */
    repoId: number;
    card: BoardCard;
    campaign: string;
    viewer: string;
    runner: CommandRunner;
    onclaim: (task_id: string, subtask_id: string) => Promise<unknown>;
    /** Claim or open the task in mei-friend. */
    oneditor: (task_id: string) => Promise<void>;
    /** Whether the viewer has unsubmitted changes on a task worked on in the
        app; mei-friend keeps some that only it knows. */
    unsubmitted: (task_id: string) => Promise<boolean>;
    /** Give back the viewer's claim: the task's ('' subtask) or a review. */
    onabandon: (task_id: string, subtask_id: string) => Promise<unknown>;
  } = $props();

  // The task whose question of giving back is open; meanwhile the question has
  // the footer to itself.
  let askingFor = $state("");
  const mode = $derived(cardAction(card, viewer));
  const act = $derived(mode && taskAction(card, mode));
  const asking = $derived(
    askingFor === card.task &&
      (mode === "continue" || mode === "continue-review"),
  );
  // A question left for another task is asked anew.
  $effect(() => {
    if (!asking) askingFor = "";
  });
  // Every action holds while a submission on the task is processed.
  const held = $derived(
    runner.busy || pendingVerdicts.taskProcessing(card.task, repoId),
  );
  const claimableSub = $derived(card.slots.find((s) => s.claimable)?.sub ?? "");
  const myReviewSub = $derived(
    card.slots.find((s) => s.key === "review" && s.user === viewer)?.sub ?? "",
  );
</script>

<!-- A main button's label: in full, or without the place where the row is too
     narrow for it. The button's aria-label carries the full label. -->
{#snippet label(a: TaskAction)}<span class="actlong">{a.label}</span><span
    class="actshort">{a.short}</span
  >{/snippet}

{#snippet main(a: TaskAction)}
  {#if a.target === "mei-friend" || mode === "claim-review"}
    <button
      aria-label={a.label}
      type="button"
      class="btn press-touch btn-primary btn-{a.stage}"
      onclick={() =>
        mode === "claim-review"
          ? onclaim(card.task, claimableSub)
          : oneditor(card.task)}
      disabled={held || !auth.user}
      title={auth.user ? a.title : "Log in with GitHub to claim a task."}
      >{@render label(a)}{#if a.target === "mei-friend"}<Icon
          name="external"
        />{/if}</button
    >
  {:else}
    <a
      aria-label={a.label}
      class="btn press-touch btn-primary btn-{a.stage}"
      href={held ? undefined : (taskActionHref(campaign, card, a) ?? undefined)}
      aria-disabled={held}
      title={a.title}>{@render label(a)}</a
    >
  {/if}
{/snippet}

<div class="taskactions">
  {#if act}
    {#if mode === "continue" || mode === "continue-review"}
      <!-- An open question belongs to its task. -->
      {#key card.task}
        <AbandonButton
          small
          bind:asking={
            () => askingFor === card.task,
            (open) => (askingFor = open ? card.task : "")
          }
          review={mode === "continue-review"}
          disabled={held}
          unsubmitted={card.pre ? () => unsubmitted(card.task) : undefined}
          onabandon={() =>
            onabandon(card.task, mode === "continue-review" ? myReviewSub : "")}
        />
      {/key}
    {:else if mode === "claim-review" && !card.pre}
      <a
        class="btn btn-small press-touch"
        href={reviewViewHref(campaign, card.task)}
        title="Open the full-screen review view: score and facsimile side by side, with the Approve and Request changes buttons."
        >Open review</a
      >
    {/if}
    {#if !asking}{@render main(act)}{/if}
  {:else if card.column === "done"}
    <a
      class="btn press-touch view"
      href={reviewHref(campaign, card.locator, card.task)}
      title={card.pre
        ? `Open the accepted work in the ${workPlace(card.locator)}, read-only.`
        : "Open the accepted encoding beside the pages, read-only."}
      >View {card.pre ? workPlace(card.locator) : "encoding"}</a
    >
  {/if}
</div>

<style>
  /* The secondary button keeps its width on the left; the primary fills the
     rest of the row on the right. */
  .taskactions {
    container: taskactions / inline-size;
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .taskactions .btn {
    flex: none;
  }
  .taskactions .btn-primary {
    flex: 1 1 0;
  }
  .taskactions .view {
    margin-left: auto;
  }
  /* The question across the row, its buttons at the right end, where the
     primary was. */
  .taskactions > :global(.ask) {
    flex: 1;
  }
  .taskactions > :global(.ask .btns) {
    justify-content: flex-end;
    margin-left: auto;
  }
  .actshort {
    display: none;
  }
  /* Narrower than the longest pair of labels ("Give back task" and "Continue
     in encoding alignment", 348px), or than the longest label alone ("Claim &
     open encoding alignment", 264px), the main button shows its short label;
     its aria-label keeps the full one. */
  @container taskactions (max-width: 347px) {
    .btn-primary:not(:only-child) .actlong {
      display: none;
    }
    .btn-primary:not(:only-child) .actshort {
      display: inline;
    }
  }
  @container taskactions (max-width: 263px) {
    .btn-primary .actlong {
      display: none;
    }
    .btn-primary .actshort {
      display: inline;
    }
  }
</style>
