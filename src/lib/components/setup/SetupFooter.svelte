<!--
  The score setup's action at the side panel's bottom: the setup's summary
  line, the draft's state, and "Next: groups" in step 1 or "Submit score
  definition" in step 2 or while a change of key and time signature is
  selected (a segment's score definition task), with the reason the
  submission is refused. Where a further change starts in the segment, a
  button that goes to it takes the place of Submit.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import type { ChangeFields } from "$lib/setup/definition-starts.svelte.ts";
  import type { SetupModel } from "$lib/setup/setup-model.svelte.ts";
  import type { SetupRecognition } from "$lib/setup/setup-recognition.svelte.ts";
  import WorkspaceFooter from "$lib/components/WorkspaceFooter.svelte";

  let {
    status,
    model,
    recognition,
    canEdit,
    busy,
    checking,
    step,
    ongo,
    onsubmit,
    change = null,
    next = null,
    onnext,
    problem = null,
    ready = true,
  }: {
    /** The host's status: the claim or the draft state and give back. */
    status: Snippet;
    model: SetupModel;
    recognition: SetupRecognition;
    canEdit: boolean;
    /** A submission or another command is running. */
    busy: boolean;
    /** The submitted setup is being checked. */
    checking: boolean;
    step: 1 | 2;
    ongo: (step: 1 | 2) => void;
    onsubmit: () => void;
    /** The selected change of key and time signature; null for the
        form's definition. */
    change?: ChangeFields | null;
    /** The number of the measure the segment's next score definition starts
        at; null after the last. */
    next?: string | null;
    onnext?: () => void;
    /** Why the submission is refused; null when it is not. */
    problem?: string | null;
    /** Every other value the submission carries is valid. */
    ready?: boolean;
  } = $props();

  const meterText = (m: {
    meterType: string;
    meterCount: string;
    meterUnit: string;
  }) =>
    m.meterType === "numeric"
      ? `${m.meterCount}/${m.meterUnit}`
      : m.meterType === "common"
        ? "common time"
        : "cut time";
  const showGroups = $derived(step === 1 && !change);
  const showSubmit = $derived(!showGroups && next === null);
  const activeProblem = $derived(
    !showSubmit
      ? null
      : !model.meterValid || !ready
        ? "Enter a valid time signature (at least 1 beat per measure)."
        : !model.groupsValid
          ? "Fix the staff groups before submitting."
          : problem,
  );
</script>

<WorkspaceFooter
  class="presses-docked"
  {status}
  problem={canEdit ? activeProblem : null}
>
  {#snippet summary()}
    {#if change}
      measure {change.label} · {meterText(change)}
    {:else}
      {model.staves.length}
      {model.staves.length === 1 ? "staff" : "staves"}
      · {meterText(model)}
    {/if}
  {/snippet}
  {#if showGroups}
    <button
      type="button"
      class="btn"
      onclick={() => ongo(2)}
      title="Go on to step 2: the braces and brackets that join staves. Submission is in step 2."
    >
      Next: groups
    </button>
  {:else if next !== null}
    <button
      type="button"
      class="btn"
      onclick={onnext}
      title="Go on to the change of key or time signature at measure {next}. Submission is at the last score definition of this segment."
    >
      Next: measure {next}
    </button>
  {:else}
    <button
      type="button"
      class="btn btn-primary btn-pre"
      onclick={onsubmit}
      disabled={busy ||
        !canEdit ||
        !!activeProblem ||
        (recognition.omr && !recognition.result)}
      title={activeProblem ??
        (recognition.omr && canEdit && !recognition.result
          ? "The staves have to be transcribed before the score definition can be submitted"
          : "Submit the staves, clefs, key signature and time signature for review")}
    >
      {checking ? "Checking the score…" : "Submit score definition"}
    </button>
  {/if}
</WorkspaceFooter>
