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
  import { UNBOXED, type LayoutStep } from "$lib/zones/layout-steps.svelte.ts";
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
    busy,
    submitBlock,
    onstep,
    onsubmit,
    systems = null,
    segmentation = false,
    repeats = false,
    nextSegment = null,
    onshow,
    sections = true,
    unboxed = false,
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
    /** The measure correction sets movement starts. */
    sections?: boolean;
    /** The pages of the layout task carry no boxes yet. */
    unboxed?: boolean;
  } = $props();

  // What a measure correction corrects, last: the measures and breaks, and
  // in a campaign not divided by segment the sections.
  const breaks = $derived(
    sections ? "measures, breaks and sections" : "measures and breaks",
  );

  const transcription = $derived(transcriber.transcription);
  // The step after the one in view; null at the last and without steps.
  const next = $derived(steps[steps.indexOf(layoutStep) + 1] ?? null);
  const NEXT: Record<number, { label: string; what: string }> = {
    2: {
      label: "grand staves",
      what: "the grand staves, one box around the staves one performer plays together",
    },
    3: {
      label: "measures",
      what: "the measures, their numbers and breaks",
    },
    4: { label: "instruments", what: "the instrument of every staff" },
  };
  // What a submission of a task with layout steps holds.
  const corrected = $derived(
    [
      steps.includes(1) ? "staves, grand staves" : "",
      steps.includes(3)
        ? steps.includes(4)
          ? `measures, breaks${sections ? ", sections" : ""}`
          : breaks
        : "",
      steps.includes(4) ? "instruments" : "",
    ]
      .filter(Boolean)
      .join(", "),
  );
  // The first system's instruments are open: the step's button opens the
  // other systems.
  const toOthers = $derived(
    step4 && systems && !systems.fixed ? systems : null,
  );
</script>

<!-- The button to the next step of a layout task, for the editor and the
     reviewer. -->
{#snippet nextStep()}
  {#if next}
    <button
      type="button"
      class="btn"
      onclick={() => onstep(next)}
      disabled={unboxed}
      title={unboxed
        ? UNBOXED
        : `Go on to step ${steps.indexOf(next) + 1}: ${NEXT[next].what}.${canEdit ? ` Submission is in step ${steps.length}.` : ""}`}
    >
      Next: {NEXT[next].label}
    </button>
  {/if}
{/snippet}

<WorkspaceFooter class="presses-docked">
  <!-- Why Submit is not available yet, while it is the step's button. -->
  {#if toOthers}
    {#if toOthers.block}
      <p class="blockline">{toOthers.block}</p>
    {/if}
  {:else if submitBlock && canEdit && next === null && !nextSegment}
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
    {@render nextStep()}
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
          ? "Submit the division for review. When it is approved, each segment gets its tasks."
          : repeats
            ? "Submit the repeats, endings and signs for review"
            : steps.length
              ? `Submit the corrected ${corrected} for review`
              : `Submit the corrected ${breaks} for review`)}
    >
      {segmentation
        ? "Submit segmentation"
        : repeats
          ? "Submit repeats and endings"
          : steps.length === 1 && step4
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
