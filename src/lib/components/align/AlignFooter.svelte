<!--
  The encoding alignment's footer: the measures placed from the file, the
  host's status, and Submit, held while the file is another piece, the merged
  score has a problem or a page was not shown. With uncertain placements or
  empty measures Submit asks first.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { differentReason } from "$lib/encoding-align.ts";
  import type { AlignedEncoding } from "$lib/encoding-merge.ts";
  import { submitQuestion } from "$lib/align/problems.ts";
  import { pagesWord } from "$lib/zones/submission.ts";
  import ConfirmInline from "$lib/components/ConfirmInline.svelte";
  import WorkspaceFooter from "$lib/components/WorkspaceFooter.svelte";

  let {
    aligned,
    canEdit,
    reviewed,
    busy,
    unseen = [],
    status,
    onsubmit,
  }: {
    aligned: AlignedEncoding;
    canEdit: boolean;
    /** The submission is reviewed. */
    reviewed: boolean;
    /** A submission or another command is running. */
    busy: boolean;
    /** The pages with measures that were not shown yet, 0-based. */
    unseen?: number[];
    /** The host's status beside Submit. */
    status: Snippet;
    onsubmit: () => void;
  } = $props();

  const todo = $derived(
    canEdit && unseen.length
      ? `Look at ${pagesWord(unseen)} before submitting.`
      : null,
  );
  // Why the alignment cannot be submitted; null when it can.
  const block = $derived(
    aligned.summary.kind === "different"
      ? differentReason(aligned.summary)
      : aligned.problems.length
        ? "The score has errors, listed in the panel. Correct them before submitting."
        : todo,
  );
  const held = $derived(busy || !canEdit || block !== null);
  const question = $derived(submitQuestion(aligned));
  let asking = $state(false);
  $effect(() => {
    if (held || !question) asking = false;
  });
</script>

{#snippet summary()}
  {aligned.summary.filled} of {aligned.layout.length} measures from the encoding
  {#if aligned.summary.empty}· {aligned.summary.empty} empty{/if}
  {#if aligned.summary.unplaced}· {aligned.summary.unplaced} without a place{/if}
{/snippet}

<WorkspaceFooter {summary} {todo} status={asking ? undefined : status}>
  {#if asking && question}
    <span class="asking">
      <ConfirmInline
        {question}
        confirm="Submit alignment"
        soft
        stacked
        onconfirm={() => {
          asking = false;
          onsubmit();
        }}
        oncancel={() => (asking = false)}
      />
    </span>
  {:else}
    <button
      type="button"
      class="btn btn-primary btn-pre"
      onclick={() => {
        if (question) asking = true;
        else onsubmit();
      }}
      disabled={held}
      title={block ??
        `Submit the measures placed from the encoding${reviewed ? " for review" : ""}`}
    >
      Submit alignment
    </button>
  {/if}
</WorkspaceFooter>

<style>
  .asking {
    flex: 1;
  }
</style>
