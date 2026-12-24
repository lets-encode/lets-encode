<!--
  Wizard step 3: how the campaign's tasks are reviewed.

  The number of reviews per task sets the review columns of the state table,
  which is why it cannot change once the campaign exists. Self-review lets the
  person who did a task review it and one person give every review of a task.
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
</script>

{#snippet count(n: number, title?: string)}
  <label
    class="chip-switch press-touch count"
    class:on={wizard.reviews === n}
    {title}
  >
    <input
      type="radio"
      class="vh"
      name="reviews"
      checked={wizard.reviews === n}
      onchange={() => (wizard.reviews = n)}
    />
    {n}{#if n === 0}<span class="fortests">For test campaigns</span>{/if}
  </label>
{/snippet}

<WizardCard
  step="tasks"
  heading="Reviews"
  intro="How many reviews each task needs before it is done."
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
  <p class="hint">This cannot be changed later.</p>
  <!-- One height for both, so the choice above keeps its place. -->
  <div class="more">
    {#if wizard.reviews === 0}
      <p class="note">
        Without a review, a task is done as soon as its submission is accepted.
      </p>
    {:else}
      <div class="options">
        <label class="option" class:on={wizard.selfReview}>
          <input type="checkbox" bind:checked={wizard.selfReview} />
          <span class="option-text">
            <span class="option-name">Allow reviewing your own work</span>
            <span class="option-info"
              >For test campaigns. Whoever did a task may also review it, and
              one person may give all its reviews.</span
            >
          </span>
        </label>
      </div>
    {/if}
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
  .count {
    position: relative;
  }
  .count:has(:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .more {
    min-height: 104px;
    margin-top: 20px;
  }
  .more .options,
  .more .note {
    margin: 0;
  }
  .fortests {
    font-weight: 400;
  }
  .option-text {
    flex: 1;
  }
</style>
