<!--
  Wizard step 3: how the campaign's tasks are reviewed.

  The number of reviews per task sets the review columns of the state table,
  which is why it cannot change once the campaign exists. Self-review lets the
  encoder review their own work and one person give every review of a task.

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
</script>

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
      <button
        type="button"
        class="chip-switch press-touch"
        class:on={wizard.reviews === n}
        role="radio"
        aria-checked={wizard.reviews === n}
        onclick={() => (wizard.reviews = n)}
      >
        {n}
      </button>
    {/each}
  </div>
  <span class="hint">Fixed once the campaign exists.</span>

  <div class="options">
    <label
      class="option"
      class:on={wizard.selfReview}
      title="The encoder of a task may also review it, and one person may give every review of a task."
    >
      <input type="checkbox" bind:checked={wizard.selfReview} />
      <span class="option-text">
        <span class="option-name">Allow reviewing your own encoding</span>
        <span class="option-info">For test campaigns.</span>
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
    gap: 6px;
    margin-top: 10px;
  }
  .option-text {
    flex: 1;
  }
</style>
