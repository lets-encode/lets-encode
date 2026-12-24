<!--
  The measure correction's action at the side panel's bottom: why Submit is
  not available yet, the transcription's state in the instruments step, the
  claim or the draft state and give back, then the next step, the other
  systems after the first system's instruments, or the submission; in the
  segmentation its submission; in the repeats and endings the
  next segment not opened yet or with a page not shown, then the submission,
  below the error of the endings, which is shown at once.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import type { LayoutStep } from "$lib/zones/layout-steps.svelte.ts";
  import type { StaffTranscription } from "$lib/zones/staff-transcription.svelte.ts";
  import SegmentNext from "$lib/components/SegmentNext.svelte";
  import WorkspaceFooter from "$lib/components/WorkspaceFooter.svelte";

  let {
    status,
    transcriber,
    steps,
    layoutStep,
    step4,
    canEdit,
    reviewed,
    busy,
    submitBlock,
    refused = false,
    stepBlock = null,
    onstep,
    onsubmit,
    systems = null,
    segmentation = false,
    repeats = false,
    nextSegment = null,
    onshow,
  }: {
    /** The host's status: the claim or the draft state and give back. */
    status: Snippet;
    transcriber: StaffTranscription;
    /** The task's layout steps (LAYOUT_TASK_STEPS); empty for none. */
    steps: LayoutStep[];
    layoutStep: LayoutStep;
    /** The instruments step is in view. */
    step4: boolean;
    canEdit: boolean;
    /** The submission is reviewed. */
    reviewed: boolean;
    busy: boolean;
    /** Why the task cannot be submitted yet; null when it can. */
    submitBlock: string | null;
    /** `submitBlock` names an error, not what is still to be looked at. */
    refused?: boolean;
    /** Why the next step cannot be opened yet; null when it can. */
    stepBlock?: string | null;
    onstep: (step: LayoutStep) => void;
    onsubmit: () => void;
    /** The instruments step's parts, for an editor: whether the other systems are open, why they cannot be opened yet (null when they can), and the switch between them. */
    systems?: {
      fixed: boolean;
      block: string | null;
      onfix: (fixed: boolean) => void;
    } | null;
    /** The task is a segmentation. */
    segmentation?: boolean;
    /** The task sets the repeats and endings. */
    repeats?: boolean;
    /** In the repeats and endings, the next segment not opened yet; null
        after the last. */
    nextSegment?: { label: string; go: () => void } | null;
    /** Leads to what `submitBlock` or `stepBlock` is about; absent where it is
        shown. */
    onshow?: () => void;
  } = $props();

  const transcription = $derived(transcriber.transcription);
  // The staff boxes are open: the grand staves are the next step.
  const next = $derived(steps.includes(2) && layoutStep === 1);
  const forReview = $derived(reviewed ? " for review" : "");
  // What a submission holds.
  const corrected = $derived(
    steps.includes(1)
      ? "staves, grand staves"
      : steps.includes(4)
        ? "instruments"
        : "measures and breaks",
  );
  // The first system's instruments are open: the step's button opens the
  // other systems.
  const toOthers = $derived(
    step4 && systems && !systems.fixed ? systems : null,
  );
  // Why the row's button is not available yet.
  const block = $derived(
    toOthers
      ? toOthers.block
      : !canEdit
        ? null
        : next
          ? stepBlock
          : submitBlock,
  );
</script>

<WorkspaceFooter
  class="presses-docked"
  {status}
  todo={refused ? null : block}
  problem={refused ? block : null}
  onshow={toOthers || !block ? undefined : onshow}
  {lines}
>
  {#if next}
    <button
      type="button"
      class="btn"
      onclick={() => onstep(2)}
      disabled={canEdit && stepBlock !== null}
      title={(canEdit && stepBlock) ||
        `Go on to step 2: the grand staves, one box around the staves one performer plays together.${canEdit ? " Submission is in step 2." : ""}`}
    >
      Next: grand staves
    </button>
  {:else if nextSegment}
    <SegmentNext segment={nextSegment} action="Submission" />
  {:else if toOthers}
    <button
      type="button"
      class="btn"
      onclick={() => toOthers.onfix(true)}
      disabled={toOthers.block !== null}
      title={toOthers.block ??
        "Go on to the other systems: choose for every staff an instrument of the first system and its parts. Submission is there."}
    >
      Next: other systems
    </button>
  {:else}
    <button
      type="button"
      class="btn btn-primary btn-pre"
      onclick={() => onsubmit()}
      disabled={busy || !canEdit || submitBlock !== null}
      title={submitBlock ??
        (segmentation
          ? `Submit the movements and sections${forReview}. When this is ${reviewed ? "approved" : "accepted"}, the tasks for encoding the segments follow.`
          : repeats
            ? `Submit the barlines, repeats, endings and signs${forReview}`
            : `Submit the corrected ${corrected}${forReview}`)}
    >
      {#if repeats}
        <span class="wlong">Submit repeats and endings</span><span
          class="wshort">Submit</span
        >
      {:else}
        {segmentation
          ? "Submit segmentation"
          : step4
            ? "Submit staff names"
            : "Submit corrections"}
      {/if}
    </button>
  {/if}
</WorkspaceFooter>

{#snippet lines()}
  {#if step4 && canEdit && transcription}
    <p
      class="blockline retryline"
      class:err={transcription.error}
      role="status"
      title="The staves are transcribed while the instruments are named. The transcription is submitted with the corrections."
    >
      <span>{transcription.text}</span>
      {#if transcription.error && transcriber.runningKey === null}
        <button
          type="button"
          class="btn"
          onclick={() => transcriber.transcribe()}
          >{transcriber.recognisedKey === transcriber.staffKey
            ? "Transcribe the failed staves again"
            : "Try again"}</button
        >
      {/if}
    </p>
  {/if}
{/snippet}

<style>
  /* A failed transcription's line, with its retry at the right end. */
  .retryline {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
</style>
