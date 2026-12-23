<!--
  The wizard's bar at the foot of the area, the same in every step: Back and
  Continue built from the step's handlers at its right end, the step's own
  `footnote` left of them, and above them a line with the reason Continue
  waits. The line keeps its height while empty and the bar grows upwards, so
  the buttons stay where they are; Continue's width is fixed for the same
  reason. A step's own `footer` takes the place of the buttons.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "$lib/components/Icon.svelte";

  let {
    footer,
    footnote,
    nextReason,
    nextDisabled,
    nextSubmits,
    onBack,
    onNext,
    nextLabel,
    nextIcon,
    backDisabled,
    navBlocked,
    finish,
    noteH = $bindable(),
  }: {
    footer: Snippet | undefined;
    footnote: Snippet | undefined;
    nextReason: string | undefined;
    nextDisabled: boolean;
    /** Continue submits the form around the frame. */
    nextSubmits: boolean;
    onBack: (() => void) | undefined;
    onNext: (() => void) | undefined;
    nextLabel: string;
    nextIcon: "arrow-right" | "check" | null;
    backDisabled: boolean;
    navBlocked: string | undefined;
    finish: boolean;
    /** The reason line's height. */
    noteH: number;
  } = $props();
  const reasonId = $props.id();
  const reason = $derived(
    navBlocked ?? (nextDisabled ? nextReason : undefined),
  );
</script>

<div class="bar">
  <p class="reason" id={reasonId} role="status" bind:offsetHeight={noteH}>
    {reason ?? ""}
  </p>
  <div class="row">
    {#if footnote}
      <div class="aside">{@render footnote()}</div>
    {/if}
    {#if footer}
      {@render footer()}
    {:else}
      {#if onBack}
        <button
          type="button"
          class="btn press-touch"
          onclick={onBack}
          disabled={backDisabled || navBlocked !== undefined}
        >
          Back
        </button>
      {/if}
      {#if onNext || nextSubmits}
        <button
          type={nextSubmits ? "submit" : "button"}
          class="btn btn-primary press-touch next"
          class:btn-finish={finish}
          onclick={onNext}
          disabled={nextDisabled || navBlocked !== undefined}
          aria-describedby={reason ? reasonId : undefined}
        >
          {nextLabel}{#if nextIcon}<Icon name={nextIcon} />{/if}
        </button>
      {/if}
    {/if}
  </div>
</div>

<style>
  .bar {
    position: relative;
    flex: none;
    padding: 7px 24px 12px;
    background: color-mix(in srgb, var(--card) 72%, transparent);
    border-top: 1px solid var(--line);
  }
  .reason {
    min-height: 17px;
    margin: 0 0 5px;
    text-align: right;
    text-wrap: pretty;
    font-size: 12.5px;
    line-height: 17px;
    color: var(--ink-soft);
  }
  .row {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 10px;
    min-height: 32px;
  }
  .aside {
    flex: 1;
    min-width: 0;
  }
  /* As wide as its longest label, so Back keeps its place too. */
  .next {
    min-width: 196px;
    justify-content: center;
  }

  /* ---- Smaller windows ---------------------------------------------------- */
  /* Phones, upright or on their side: the reason lies over the foot of the
     area, in full, and takes no height; the card's body scrolls clear of it
     (--note-h, WizardWorkCard). */
  @media (max-width: 599px), (max-height: 500px) {
    .bar {
      padding: 10px 12px 12px;
      background: var(--card);
    }
    .reason {
      position: absolute;
      z-index: 2;
      left: 0;
      right: 0;
      bottom: 100%;
      min-height: 0;
      margin: 0;
      padding: 6px 14px;
      text-align: left;
      background: var(--card);
      border-top: 1px solid var(--line);
    }
    .reason:empty {
      display: none;
    }
  }
  @media (max-height: 500px) {
    .bar {
      padding-block: 8px;
    }
    /* A second line of text overlaps the bar's padding. */
    .aside {
      margin-block: -4px;
    }
  }
  /* Phones: the primary button takes the row's width, and the step's own line
     moves above the buttons. */
  @media (max-width: 599px) {
    .row {
      flex-wrap: wrap;
    }
    .aside {
      flex: 1 1 100%;
    }
    .row > :global(.btn-primary) {
      flex: 1;
    }
  }

  /* A window too short to hold the heading, a usable body and the bar: the
     page scrolls as one, with the bar held at the bottom edge. */
  @media (max-height: 300px) {
    .bar {
      position: sticky;
      bottom: 0;
      z-index: 2;
    }
  }
</style>
