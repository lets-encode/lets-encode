<!--
  The measure correction's action at the side panel's bottom: why Submit is
  not available yet, the transcription's state in the instruments step, the
  claim or the draft state and give back, then the next step, the other
  systems after the first system's instruments, or the submission; in the
  segmentation the submission of the division; in the repeats and endings the
  next segment not opened yet, then the submission, below the error that
  blocks it.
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
    /** Goes to the segment `submitBlock` is about; absent when it is open. */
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
</script>

<WorkspaceFooter class="presses-docked">
  <!-- Why Submit is not available yet, while it is the step's button. -->
  {#if toOthers}
    {#if toOthers.block}
      <p class="blockline">{toOthers.block}</p>
    {/if}
  {:else if submitBlock && canEdit && !next && !nextSegment}
    <p class="blockline showline" class:err={repeats}>
      <span>{submitBlock}</span>
      {#if onshow}
        <button type="button" class="btn btn-small" onclick={onshow}
          >Show</button
        >
      {/if}
    </p>
  {/if}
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
  {@render status()}
  {#if next}
    <button
      type="button"
      class="btn"
      onclick={() => onstep(2)}
      title={`Go on to step 2: the grand staves, one box around the staves one performer plays together.${canEdit ? " Submission is in step 2." : ""}`}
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
          ? `Submit the division${forReview}. When it is ${reviewed ? "approved" : "accepted"}, each segment gets its tasks.`
          : repeats
            ? `Submit the barlines, repeats, endings and signs${forReview}`
            : `Submit the corrected ${corrected}${forReview}`)}
    >
      {segmentation
        ? "Submit segmentation"
        : repeats
          ? "Submit repeats and endings"
          : step4
            ? "Submit staff names"
            : "Submit corrections"}
    </button>
  {/if}
</WorkspaceFooter>

<style>
  /* Give back task and the step's button at the two ends of the footer's row
     (WorkspaceFooter); the draft state shows over the pages (DraftBubble). */
  :global(.wfoot) > .btn {
    margin-left: auto;
  }
  /* A failed transcription's line, with its retry at the right end. */
  .retryline,
  .showline {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
</style>
