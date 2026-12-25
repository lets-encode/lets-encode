<!--
  The work card's footer, the same in every step: Back and Continue built from
  the step's handlers at its right end, the step's own `footnote` left of them,
  and above them a line with the reason Continue waits. The line keeps its
  height while empty and the footer grows upwards, so the buttons stay where
  they are; Continue's width is fixed for the same reason. A step's own `footer`
  takes the place of the buttons.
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

<div class="footer">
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
  .footer {
    position: relative;
    flex: none;
    padding: 9px var(--pad-x) 18px;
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
  /* A second line of text overlaps the footer's padding. */
  .aside {
    flex: 1;
    min-width: 0;
    margin-block: -4px;
  }
  /* As wide as its longest label, so Back keeps its place too. */
  .next {
    min-width: 196px;
    justify-content: center;
  }

  /* ---- Smaller windows ---------------------------------------------------- */
  /* Phones, upright or on their side: the reason lies over the foot of the
     body, in full, and takes no height; the body scrolls clear of it
     (--note-h, WizardWorkCard). */
  @media (max-width: 599px), (max-height: 500px) {
    .footer {
      padding-block: 10px 12px;
    }
    .reason {
      position: absolute;
      z-index: 2;
      left: 0;
      right: 0;
      bottom: 100%;
      min-height: 0;
      margin: 0;
      padding: 6px var(--pad-x);
      text-align: left;
      background: var(--card);
      border-top: 1px solid var(--line);
    }
    .reason:empty {
      display: none;
    }
  }
  @media (max-height: 500px) {
    .footer {
      padding-block: 8px;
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
      margin-block: 0;
    }
    .row > :global(.btn-primary) {
      flex: 1;
    }
  }

  /* A window too short to hold the heading, a usable body and the footer:
     the page scrolls as one, with the footer held at the bottom edge. */
  @media (max-height: 300px) {
    .footer {
      position: sticky;
      bottom: 0;
      z-index: 2;
      background: var(--card);
      border-radius: 0 0 14px 14px;
    }
  }
</style>
