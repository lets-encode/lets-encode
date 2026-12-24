<!--
  "Give back task", or "Give back review", for a claim the viewer holds, confirmed in place: the first
  click turns the button into a question with the two answers beside it.
  Giving back an edit claim deletes the viewer's unsubmitted changes, so its
  confirming button is the danger outline; a review claim (`review`) has none.
-->
<script lang="ts">
  import { tick } from "svelte";
  import ConfirmInline from "./ConfirmInline.svelte";

  let {
    disabled = false,
    review = false,
    small = false,
    asking = $bindable(false),
    onabandon,
  }: {
    disabled?: boolean;
    review?: boolean;
    /** The button and its confirmation as small buttons. */
    small?: boolean;
    /** The question is open. */
    asking?: boolean;
    onabandon: () => void;
  } = $props();

  const label = $derived(review ? "Give back review" : "Give back task");
  let button = $state<HTMLButtonElement>();
  async function cancel() {
    asking = false;
    await tick();
    button?.focus();
  }
</script>

{#if asking}
  <ConfirmInline
    question={review
      ? "Give back this review?"
      : "Give back this task? Your unsubmitted changes will be deleted."}
    confirm={review ? label : "Give back and delete changes"}
    soft={review}
    {small}
    {disabled}
    onconfirm={() => {
      asking = false;
      onabandon();
    }}
    oncancel={cancel}
  />
{:else}
  <button
    bind:this={button}
    type="button"
    class="btn"
    class:btn-small={small}
    {disabled}
    onclick={() => (asking = true)}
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
