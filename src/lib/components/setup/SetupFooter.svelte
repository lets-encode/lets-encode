<!--
  The score definition editor's action at the side panel's bottom: what the
  movement holds, the draft's state, and the button that goes on to the next page,
  or, once all were shown, "Submit score definition" with the reason
  the submission is refused.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import type { ScoreFix, ScoreStep } from "$lib/setup/score-walk.svelte.ts";
  import SegmentNext from "$lib/components/SegmentNext.svelte";
  import WorkspaceFooter from "$lib/components/WorkspaceFooter.svelte";

  let {
    status,
    canEdit,
    reviewed,
    busy,
    checking,
    next,
    counts,
    onsubmit,
    problem,
    solve,
  }: {
    /** The host's status: the claim or the draft state and give back. */
    status: Snippet;
    canEdit: boolean;
    /** The submission is reviewed. */
    reviewed: boolean;
    /** A submission or another command is running. */
    busy: boolean;
    /** The submitted setup is being checked. */
    checking: boolean;
    /** The next page or movement not shown yet; null after the last. */
    next: ScoreStep | null;
    /** What the movement holds: "18 staves · 4 groups · 2 changes". */
    counts: string;
    onsubmit: () => void;
    /** Why the submission is refused; null when it is not. */
    problem: string | null;
    /** The button beside `problem`: goes to it or puts it right. */
    solve?: ScoreFix;
  } = $props();
</script>

<WorkspaceFooter
  class="presses-docked setupfoot"
  {status}
  problem={canEdit ? problem : null}
  onshow={solve?.go}
  showLabel={solve?.label}
  showTitle={solve?.title}
>
  {#snippet summary()}<span>{counts}</span>{/snippet}
  {#if next}
    <SegmentNext segment={next} action="Submission" />
  {:else}
    <button
      type="button"
      class="btn btn-primary btn-pre"
      onclick={onsubmit}
      disabled={busy || !canEdit || !!problem}
      title={problem ??
        `Submit the staves, clefs, key signature and time signature${reviewed ? " for review" : ""}`}
    >
      {#if checking}
        Checking the score…
      {:else}
        <span class="wlong">Submit score definition</span><span class="wshort"
          >Submit</span
        >
      {/if}
    </button>
  {/if}
</WorkspaceFooter>

<style>
  /* A phone's closed sheet keeps its height for the page and the score. */
  @media (orientation: portrait) and (max-width: 559px) {
    :global(.setupfoot .wsum) {
      display: none;
    }
  }
</style>
