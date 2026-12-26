<!--
  "Give back task", or "Give back review", for a claim the viewer holds, confirmed in place: the first
  click turns the button into a question with the two answers beside it.
  Giving back an edit claim deletes the viewer's unsubmitted changes, so its
  question says so and its confirming button is the danger outline, unless
  `unsubmitted` answers that there are none; a review claim (`review`) has none.
-->
<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import ConfirmInline from "./ConfirmInline.svelte";

  let {
    disabled = false,
    review = false,
    small = false,
    asking = $bindable(false),
    unsubmitted,
    onabandon,
  }: {
    disabled?: boolean;
    review?: boolean;
    /** The button and its confirmation as small buttons. */
    small?: boolean;
    /** The question is open. */
    asking?: boolean;
    /** Whether the viewer has unsubmitted changes on the task. Left out, or
        when it fails, they may have some. */
    unsubmitted?: () => Promise<boolean>;
    onabandon: () => void;
  } = $props();

  const label = $derived(review ? "Give back review" : "Give back task");
  let button = $state<HTMLButtonElement>();
  let checking = $state(false);
  // Giving back loses changes, as far as is known.
  let loses = $state(true);
  let gone = false;
  onDestroy(() => (gone = true));
  // Another command, such as the submission, ends the question, also one whose
  // answer is still being checked.
  $effect(() => {
    if (disabled) asking = false;
  });

  async function check() {
    checking = true;
    loses = !unsubmitted || (await unsubmitted().catch(() => true));
    checking = false;
  }
  // While GitHub answers, the buttons are not disabled but do nothing, since a
  // disabled one loses the keyboard focus.
  async function ask() {
    if (checking) return;
    if (!review) await check();
    if (!gone && !disabled) asking = true;
  }
  // Changes made since the question was asked, here or in another tab, change
  // the question instead of being deleted.
  async function confirmed() {
    if (checking) return;
    if (!review && !loses) {
      await check();
      if (gone || loses || !asking) return;
    }
    asking = false;
    onabandon();
  }
  async function cancel() {
    asking = false;
    await tick();
    button?.focus();
  }
</script>

{#if asking}
  <!-- A question that turned into the warning is asked anew, on Cancel. -->
  {#key loses}
    <ConfirmInline
      question={review
        ? "Give back this review?"
        : loses
          ? "Give back this task? Your unsubmitted changes will be deleted."
          : "Give back this task?"}
      confirm={review || !loses ? label : "Give back and delete changes"}
      soft={review || !loses}
      {small}
      yields
      {disabled}
      waiting={checking}
      onconfirm={confirmed}
      oncancel={cancel}
    />
  {/key}
{:else}
  <button
    bind:this={button}
    type="button"
    class="btn"
    class:btn-small={small}
    {disabled}
    aria-disabled={checking}
    onclick={ask}
    title={review
      ? "Releases your review claim so someone else can review the task."
      : "Releases your claim and deletes your unsubmitted changes. The task is open to others again."}
    aria-label={label}
    ><!-- A review's row leaves the second word out where it is too narrow for
         it (ReviewActions). --><span
      >Give back<span class="giveback-what">{review ? " review" : " task"}</span
      ></span
    ></button
  >
{/if}
