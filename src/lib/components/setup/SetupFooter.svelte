<!--
  The score setup's action at the side panel's bottom: the setup's summary
  line, the draft's state, and "Next: groups" in step 1 or "Submit score definition" in
  step 2 or while a change of key and time signature is selected (a
  segment's score definition task), with the reason the submission is
  refused.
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
</script>

<WorkspaceFooter class="presses-docked" {status}>
  {#snippet summary()}
    {#if change}
      measure {change.label} · {meterText(change)}
    {:else}
      {model.staves.length} stave{model.staves.length === 1 ? "" : "s"}
      · {meterText(model)}
    {/if}
  {/snippet}
  {#if problem && canEdit}<p class="blockline">{problem}</p>{/if}
  {#if step === 1 && !change}
    <button
      type="button"
      class="btn"
      onclick={() => ongo(2)}
      title="Go on to step 2: the braces and brackets that join staves. Submission is in step 2."
    >
      Next: groups
    </button>
  {:else}
    <button
      type="button"
      class="btn btn-primary btn-pre"
      onclick={onsubmit}
      disabled={busy ||
        !canEdit ||
        !model.meterValid ||
        !model.groupsValid ||
        !ready ||
        !!problem ||
        (recognition.omr && !recognition.result)}
      title={problem ??
        (recognition.omr && canEdit && !recognition.result
          ? "The staves have to be transcribed before the score definition can be submitted"
          : "Submit the staves, clefs, key signature and time signature for review")}
    >
      {checking ? "Checking the score…" : "Submit score definition"}
    </button>
  {/if}
</WorkspaceFooter>

<style>
  /* Why Submit is refused, on a line of its own above the row. */
  .blockline {
    flex-basis: 100%;
    margin: 0;
    font-size: 12px;
    line-height: 1.4;
    color: var(--danger);
  }
</style>
