<!--
  Background rejections. The quiet states of a background run (opening,
  processing, accepted, timeout) render task-anchored (TaskRunState.svelte);
  a REJECTION takes the viewport over with a modal card — the submitted work
  did not land, which must not be missable.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import { modal } from "$lib/components/LoadingOverlay.svelte";
  import { auth, forge } from "$lib/auth.svelte.ts";
  import { commandContext, viewerId } from "$lib/command-runner.svelte.ts";
  import { pendingVerdicts } from "$lib/pending-verdicts.svelte.ts";

  // Submissions this tab was following before a reload are followed again
  // once the session is known.
  $effect(() => {
    const f = auth.status === "authenticated" ? forge() : null;
    if (f)
      pendingVerdicts.resume(viewerId(), (target) => commandContext(f, target));
  });

  // A failure: the run failed or the PR never opened, so no verdict was
  // reached.
  const failed = (e: { runFailed: boolean; prNumber: number }) =>
    e.runFailed || !e.prNumber;

  // The verdict comments open with their own ✅/❌; the card carries a state
  // mark, so the duplicate symbol is dropped from the text.
  const text = (message: string) => message.replace(/^[✅❌]\s*/, "");

  const rejected = $derived(
    pendingVerdicts.entries.filter((e) => e.state === "rejected"),
  );
</script>

{#if rejected.length}
  <dialog
    class="overlay"
    role="alertdialog"
    aria-labelledby="pending-verdicts-title"
    {@attach modal}
  >
    <div class="overlay-card">
      <div class="fail-mark" aria-hidden="true">
        <Icon name="warning" size={22} />
      </div>
      <p class="overlay-title failed" id="pending-verdicts-title">
        {rejected.every((e) => e.runFailed)
          ? "Not processed"
          : rejected.some(failed)
            ? "Failed"
            : "Rejected"}
      </p>
      {#each rejected as entry (entry.id)}
        <div class="failure">
          <p class="failure-label">{entry.label}</p>
          <p class="failure-message">
            {text(entry.message)}
            {#if entry.prNumber}
              <a href={entry.prUrl} target="_blank" rel="noreferrer"
                >submission #{entry.prNumber}</a
              >
            {/if}
          </p>
        </div>
      {/each}
      <!-- showModal() focuses the dialog's autofocus element. -->
      <!-- svelte-ignore a11y_autofocus -->
      <button
        type="button"
        class="btn btn-primary"
        autofocus
        onclick={() => rejected.forEach((e) => pendingVerdicts.dismiss(e.id))}
      >
        Continue
      </button>
    </div>
  </dialog>
{/if}

<style>
  .failure {
    align-self: stretch;
    padding: 10px 12px;
    background: var(--danger-wash);
    border: 1px solid var(--danger-line);
    border-radius: 10px;
    text-align: left;
  }
  .failure-label {
    margin: 0 0 2px;
    font-weight: 600;
    font-size: 13.5px;
  }
  .failure-message {
    margin: 0;
    color: var(--danger);
    font-size: 13.5px;
    overflow-wrap: anywhere;
  }
</style>
