<!--
  Background rejections. The quiet states of a background run (opening,
  processing, accepted, timeout) render task-anchored (TaskRunState.svelte);
  a REJECTION takes the viewport over with a modal card — the submitted work
  did not land, which must not be missable.
-->
<script lang="ts">
  import { untrack } from "svelte";
  import Icon from "$lib/components/Icon.svelte";
  import { modal } from "$lib/components/LoadingOverlay.svelte";
  import { auth, forge } from "$lib/auth.svelte.ts";
  import { commandContext, viewerId } from "$lib/command-runner.svelte.ts";
  import { reopenLeftClosed } from "$lib/commands/restart.ts";
  import { pendingVerdicts } from "$lib/pending-verdicts.svelte.ts";

  // Submissions this tab was following before a reload are followed again
  // once the session is known, and those a restart left closed are reopened.
  $effect(() => {
    const f = auth.status === "authenticated" ? forge() : null;
    if (!f) return;
    const viewer = viewerId();
    // resume() reads and writes the entries, which must not re-run this effect.
    untrack(() => {
      pendingVerdicts.resume(viewer, (target) => commandContext(f, target));
      void reopenLeftClosed(viewer, (target) => commandContext(f, target));
    });
  });

  // The card's title for one entry: its run failed, its PR never opened, or it
  // was decided against.
  const titleOf = (e: { runFailed: boolean; prNumber: number }) =>
    e.runFailed ? "Not processed" : e.prNumber ? "Rejected" : "Not submitted";

  // A rejection's comment opens with ❌ and "Submission rejected: ", which the
  // card's mark and title say.
  const text = (message: string) => {
    const said = message.replace(/^❌\s*([\w ]+ rejected: )?/u, "");
    return said.charAt(0).toUpperCase() + said.slice(1);
  };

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
        {rejected.every((e) => titleOf(e) === titleOf(rejected[0]))
          ? titleOf(rejected[0])
          : "Failed"}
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
