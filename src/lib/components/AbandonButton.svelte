<!--
  "Give back task", or "Give back review", for a claim the viewer holds, confirmed in place: the first
  click turns the button into a question with the two answers beside it.
  Giving back an edit claim deletes the viewer's unsubmitted changes, so its
  confirming button is the danger outline; a review claim (`review`) has none.
-->
<script lang="ts">
  import ConfirmInline from "./ConfirmInline.svelte";

  let {
    disabled = false,
    review = false,
    small = false,
    onabandon,
  }: {
    disabled?: boolean;
    review?: boolean;
    /** The button and its confirmation as small buttons. */
    small?: boolean;
    onabandon: () => void;
  } = $props();

  let asking = $state(false);
  const label = $derived(review ? "Give back review" : "Give back task");
</script>

{#if asking}
  <ConfirmInline
    question={review
      ? "Give back this review?"
      : "Give back this task? All your changes will be deleted."}
    confirm={review ? label : `${label} and delete changes`}
    soft={review}
    {small}
    {disabled}
    onconfirm={() => {
      asking = false;
      onabandon();
    }}
    oncancel={() => (asking = false)}
  />
{:else}
  <button
    type="button"
    class="btn"
    class:btn-small={small}
    {disabled}
    onclick={() => (asking = true)}
    title={review
      ? "Releases your review claim so someone else can review the task."
      : "Releases your claim and deletes your unsubmitted changes. The task is open to others again."}
    >{label}</button
  >
{/if}
