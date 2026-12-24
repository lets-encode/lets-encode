<!--
  The score definition editor's action at the side panel's bottom: a summary
  line with the open part's button at its right end, the draft's state, and the
  button that goes on to the next part, page or segment, or, once all were shown,
  "Submit score definition" with the reason the submission is refused.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import type { SetupModel } from "$lib/setup/setup-model.svelte.ts";
  import type { SetupStep } from "$lib/setup/setup-walk.svelte.ts";
  import SegmentNext from "$lib/components/SegmentNext.svelte";
  import WorkspaceFooter from "$lib/components/WorkspaceFooter.svelte";
  import { meterText } from "$lib/setup/setup-text.ts";

  let {
    status,
    model,
    canEdit,
    reviewed,
    busy,
    checking,
    next = null,
    pages = "",
    tool,
    onsubmit,
    problem = null,
    onshow,
  }: {
    /** The host's status: the claim or the draft state and give back. */
    status: Snippet;
    model: SetupModel;
    canEdit: boolean;
    /** The submission is reviewed. */
    reviewed: boolean;
    /** A submission or another command is running. */
    busy: boolean;
    /** The submitted setup is being checked. */
    checking: boolean;
    /** The next part, page or segment not shown yet; null after the last. */
    next?: SetupStep | null;
    /** In the part "Changes", the page shown and the number of changes; ''
        else. */
    pages?: string;
    /** The open part's button, e.g. "Add staff". */
    tool?: Snippet;
    onsubmit: () => void;
    /** Why the submission is refused; null when it is not. */
    problem?: string | null;
    /** Goes to what `problem` is about; absent when it is shown. */
    onshow?: () => void;
  } = $props();

  const activeProblem = $derived(
    problem ??
      (!model.meterValid
        ? "Enter a valid time signature (at least 1 beat per measure)."
        : !model.groupsValid
          ? "Fix the staff groups before submitting."
          : null),
  );
</script>

<WorkspaceFooter
  class="presses-docked setupfoot"
  {status}
  problem={canEdit ? activeProblem : null}
  onshow={problem ? onshow : undefined}
>
  {#snippet summary()}
    <span
      >{#if pages}
        {pages}
      {:else}
        {model.staves.length}
        {model.staves.length === 1 ? "staff" : "staves"}
        · {meterText(model.scoreDef)}
      {/if}</span
    >
    {@render tool?.()}
  {/snippet}
  {#if next}
    <SegmentNext
      segment={next}
      action="Submission"
      until="part and page was shown"
    />
  {:else}
    <button
      type="button"
      class="btn btn-primary btn-pre"
      onclick={onsubmit}
      disabled={busy || !canEdit || !!activeProblem}
      title={activeProblem ??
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
  :global(.setupfoot .wsum) {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  /* A phone's sheet has the page in its toolbar and the counts above. */
  @media (orientation: portrait) and (max-width: 559px) {
    :global(.setupfoot .wsum) {
      display: none;
    }
  }
</style>
