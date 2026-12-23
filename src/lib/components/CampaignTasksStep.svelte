<!--
  Wizard step 3: how the campaign's tasks are reviewed.

  The number of reviews per task sets the review columns of the state table,
  which is why it cannot change once the campaign exists. Self-review lets the
  encoder review their own work and one person give every review of a task.
  With 0 reviews, for test campaigns, an accepted submission completes its task.

  The values go into config.yaml when the campaign is created
  (campaign-finish.svelte.ts).
-->
<script lang="ts">
  import {
    MAX_REVIEWS,
    wizard,
    nextStep,
    previousStep,
  } from "$lib/wizard.svelte.ts";
  import WizardCard from "./WizardCard.svelte";

  const counts = Array.from({ length: MAX_REVIEWS }, (_, i) => i + 1);
  const unreviewed = $derived(wizard.reviews === 0);
</script>

{#snippet count(n: number, title?: string)}
  <button
    type="button"
    class="chip-switch press-touch"
    class:on={wizard.reviews === n}
    role="radio"
    aria-checked={wizard.reviews === n}
    {title}
    onclick={() => (wizard.reviews = n)}
  >
    {n}{#if n === 0}<span class="fortests">For test campaigns</span>{/if}
  </button>
{/snippet}

<WizardCard
  step="tasks"
  heading="Set up the tasks"
  intro="How many reviews each task gets."
  status={`${wizard.reviews} review${wizard.reviews === 1 ? "" : "s"}`}
  onBack={previousStep}
  onNext={nextStep}
>
  <span class="field group" id="reviews-label">Reviews per task</span>
  <div class="counts" role="radiogroup" aria-labelledby="reviews-label">
    {#each counts as n (n)}
      {@render count(n)}
    {/each}
    {@render count(
      0,
      "A task is done as soon as its submission is accepted, and the tasks after it open.",
    )}
  </div>
  <span class="hint"
    >{unreviewed
      ? "Without a review, a task is done as soon as its submission is accepted. "
      : ""}Fixed once the campaign exists.</span
  >

  <div class="options">
    <label
      class="option"
      class:on={wizard.selfReview && !unreviewed}
      class:off={unreviewed}
      title={unreviewed
        ? "With 0 reviews there is nothing to review."
        : "The encoder of a task may also review it, and one person may give every review of a task."}
    >
      <input
        type="checkbox"
        bind:checked={
          () => wizard.selfReview && !unreviewed,
          (on) => (wizard.selfReview = on)
        }
        disabled={unreviewed}
      />
      <span class="option-text">
        <span class="option-name">Allow reviewing your own encoding</span>
        <span class="option-info"
          >{unreviewed
            ? "Not available with 0 reviews."
            : "For test campaigns."}</span
        >
      </span>
    </label>
  </div>
</WizardCard>

<style>
  .group {
    margin-top: 24px;
  }
  .counts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 10px;
  }
  .fortests {
    font-weight: 400;
  }
  .option-text {
    flex: 1;
  }
  .option.off {
    cursor: default;
    background: var(--bg-inset);
    border-color: var(--line);
  }
  .off .option-name {
    color: var(--ink-soft);
  }
</style>
