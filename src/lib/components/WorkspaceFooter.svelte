<!--
  A task workspace's footer at the side panel's bottom (.wfoot): a grid of two
  columns that does not wrap, the host's status (Give back task) at the left and
  the task's forward button at the right end. Above it, each on a line of its
  own, the task's summary, what is to be done before the submission and why it
  is refused, with Show where the host can lead there, or a button that puts it
  right. A question asked in the
  status takes a row of its own, so the forward button keeps its place. The
  line is announced when it changes. Where Show goes away with the keyboard on
  it, the focus goes to what it showed. A label too long for the narrowest panel
  has a short form (.wlong, .wshort).
-->
<script lang="ts">
  import { tick, type Snippet } from "svelte";
  import { placeShown } from "$lib/keep-focus.ts";

  let {
    summary,
    todo = null,
    problem = null,
    onshow,
    showLabel = "Show",
    showTitle,
    lines,
    status,
    children,
    class: extra = "",
  }: {
    /** The task's counts, on a line of their own above the row. */
    summary?: Snippet;
    /** What is to be done before the submission, on a line of its own; null for
        nothing. */
    todo?: string | null;
    /** Why the submission is refused, on a line of its own above the
        buttons; null when it is not. */
    problem?: string | null;
    /** Leads to what `todo` or `problem` is about; absent where it is shown. */
    onshow?: () => void;
    /** The label and the tooltip of a button that does something else about it. */
    showLabel?: string;
    showTitle?: string;
    /** Further lines of the task above the buttons. */
    lines?: Snippet;
    /** The host's status, left of the forward button. */
    status?: Snippet;
    /** The task's forward button. */
    children: Snippet;
    /** Classes the task adds to the row. */
    class?: string;
  } = $props();

  // Show was pressed with the keyboard and still has the focus. When it goes
  // away the focus goes to what it showed, never to a button that submits, which
  // a held Enter would press.
  let pressed = false;
  $effect(() => {
    if ((onshow && (problem ?? todo)) || !pressed) return;
    pressed = false;
    if (document.activeElement === document.body)
      placeShown(problem !== null)?.focus();
  });
  // The focus moved on; a button taken away can lose it as well.
  async function left(button: HTMLButtonElement) {
    await tick();
    if (button.isConnected) pressed = false;
  }
</script>

<div class="wfoot {extra}">
  {#if summary}<span class="abcount wsum">{@render summary()}</span>{/if}
  <div class="wline" role="status">
    {#if problem ?? todo}
      <p class="blockline showline" class:err={problem}>
        <span>{problem ?? todo}</span>
        {#if onshow}
          <button
            type="button"
            class="btn btn-small"
            title={showTitle}
            onkeydown={(e) => e.repeat && e.preventDefault()}
            onclick={(e) => {
              // Another action can take the button's place: a double click or a
              // held Enter does the first alone.
              if (e.detail > 1) return;
              pressed = e.detail === 0;
              onshow();
            }}
            onblur={(e) => left(e.currentTarget)}>{showLabel}</button
          >
        {/if}
      </p>
    {/if}
  </div>
  {@render lines?.()}
  {#if status}<span class="wstatus">{@render status()}</span>{/if}
  <span class="wmain">{@render children()}</span>
</div>

<style>
  .wfoot {
    container: wfoot / inline-size;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: center;
    gap: 8px;
  }
  /* The announced region is always there, and takes no row while empty. */
  .wline {
    display: contents;
  }
  .wsum,
  .wline > .blockline,
  .wfoot > :global(.blockline) {
    grid-column: 1 / -1;
  }
  .wstatus {
    display: flex;
    white-space: nowrap;
  }
  /* A question and its answers, above the forward button. */
  .wstatus:has(:global(.ask)) {
    grid-column: 1 / -1;
    white-space: normal;
  }
  .wmain {
    grid-column: 2;
    display: flex;
    justify-content: flex-end;
    min-width: 0;
    white-space: nowrap;
  }
  /* A question in the forward button's place takes the whole row. */
  .wmain:has(:global(.ask)) {
    grid-column: 1 / -1;
    justify-content: flex-start;
    white-space: normal;
  }
  .showline {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .wfoot :global(.wshort) {
    display: none;
  }
  @container wfoot (max-width: 330px) {
    .wfoot :global(.wlong) {
      display: none;
    }
    .wfoot :global(.wshort) {
      display: inline;
    }
  }
  .abcount {
    font-size: 12.5px;
    color: var(--ink-faint);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
</style>
