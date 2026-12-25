<!--
  The owner's board lanes: four lanes of task cards (Open, Encoding, Review,
  Done; no Review in a campaign without reviews) in the stage colours;
  stacked in one column when they do not fit side by side, and one lane at a
  time behind lane tabs on a phone-width column. Under the "Open to claim"
  filter an empty board says why.
-->
<script lang="ts">
  import BoardCard from "$lib/components/board/BoardCard.svelte";
  import type { BoardColumn, ColumnKey } from "$lib/campaign-board.ts";
  import type { BoardScope } from "$lib/campaign-page/board-columns.ts";
  import { lanesWidth } from "$lib/side-panels.ts";

  let {
    columns,
    laneTab,
    boardScope,
    allDone,
    repoId,
    viewer,
    logins,
    detailTask,
    completedTask,
    recentlyFinished,
    piecesListed,
    zoneOf,
    reviewExpiry,
    onpicklane,
    onopen,
  }: {
    /** The lanes under the piece and claim filters. */
    columns: BoardColumn[];
    /** The lane the lane tabs show. */
    laneTab: ColumnKey;
    boardScope: BoardScope;
    /** Every task of the campaign is done. */
    allDone: boolean;
    repoId: number;
    viewer: string;
    logins: Record<string, string>;
    /** The task the side panel shows, else null. */
    detailTask: string | null;
    /** The task mei-friend just reported complete, else null. */
    completedTask: string | null;
    /** Tasks the viewer's submissions just moved. */
    recentlyFinished: Set<string>;
    /** Cards name their piece. */
    piecesListed: boolean;
    zoneOf: (task: string) => number;
    reviewExpiry: (task: string, sub: string, user: string) => string;
    onpicklane: (lane: ColumnKey) => void;
    onopen: (task: string) => void;
  } = $props();

  const reviewed = $derived(columns.some((c) => c.key === "validation"));

  // The board column, which the side panel narrows independently of the window.
  let width = $state(0);
  const stacked = $derived(width > 0 && width < lanesWidth(columns.length));

  // The Open lane also holds the tasks that wait for another one.
  const waiting = (col: BoardColumn) =>
    col.cards.filter((c) => c.column === "blocked").length;
</script>

<!-- A lane's count: its cards, those that wait counted apart. -->
{#snippet count(col: BoardColumn)}
  {@const n = waiting(col)}
  {#if col.cards.length > n || n === 0}{col.cards.length -
      n}{/if}{#if n > 0}{col.cards.length > n ? " · " : ""}{n} waiting{/if}
{/snippet}

<!-- A toggle group: the pressed lane is the one shown. -->
<div class="lanetabs" role="group" aria-label="Lanes">
  {#each columns as col (col.key)}
    <button
      type="button"
      class="lanetab c-{col.key}"
      class:on={laneTab === col.key}
      aria-pressed={laneTab === col.key}
      onclick={() => onpicklane(col.key)}
      >{col.label}
      <span class="lanetab-count">{@render count(col)}</span></button
    >
  {/each}
</div>
{#if boardScope === "open" && columns.every((c) => c.cards.length === 0)}
  <p class="note">
    {allDone
      ? "All tasks of this campaign are done."
      : `No tasks are open right now: every task is claimed,${reviewed ? " in review," : ""} waiting for an earlier task, or done.`}
  </p>
{/if}
<div class="board" class:stacked bind:offsetWidth={width}>
  {#each columns as col (col.key)}
    <div
      class="bcol c-{col.key}"
      class:tabsel={laneTab === col.key}
      class:empty={col.cards.length === 0}
    >
      <div class="bcol-head">
        <h2 class="bcol-name">{col.label}</h2>
        <span class="countpill">{@render count(col)}</span>
      </div>
      <div class="well">
        {#if col.cards.length === 0}
          <p class="note">No tasks</p>
        {/if}
        {#each col.cards as card (card.task)}
          <BoardCard
            {card}
            {repoId}
            {viewer}
            {logins}
            selected={detailTask === card.task}
            {completedTask}
            recentlyFinished={recentlyFinished.has(card.task)}
            pieceListed={piecesListed}
            zone={zoneOf(card.task)}
            {reviewExpiry}
            {onopen}
          />
        {/each}
      </div>
    </div>
  {/each}
</div>

<style>
  /* The split view (a narrow portrait or a short window, the page's
     .boardview.split): the board grows with its cards and the page region
     scrolls. */
  :global(.split) .board,
  :global(.split) .board.stacked {
    flex: none;
    min-height: 0;
    overflow-y: visible;
  }
  :global(.split) .bcol {
    min-height: auto;
  }
  :global(.split) .well {
    overflow-y: visible;
    contain: none;
  }
  .board {
    flex: 1;
    /* Roughly a column head and one card row — the least the board is ever
       shown with, so the dock panels stop growing before crushing it. */
    min-height: 170px;
    display: flex;
    gap: 12px;
  }
  /* Lanes keep a readable width; the board never scrolls sideways, the
     stack below takes over as soon as they no longer fit. */
  .board:not(.stacked) > .bcol {
    min-width: 200px;
  }
  /* A lane is the stage's colour: a solid header bar with white lettering
     over a body in the stage's wash. The three lane tokens are set per
     column key below. */
  /* Lane lettering: the theme's inverted ink on the neutral lane, white on the
     stage colours' deep tones in both themes (as on solid buttons). */
  .bcol {
    --lane-solid: var(--ink-soft);
    --lane-ink: var(--invert-ink);
    --lane-text: var(--ink-soft);
    --lane-bg: var(--bg-tint);
    --lane-line: var(--line);
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--lane-bg);
    border: 1px solid var(--lane-line);
    border-radius: 12px;
    overflow: hidden;
  }
  .bcol-head {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 12px;
    background: var(--lane-solid);
    color: var(--lane-ink);
  }
  /* On the solid bar the count darkens the bar behind it. */
  .bcol:not(.empty) .countpill {
    color: inherit;
    background: color-mix(in srgb, #000 20%, transparent);
  }
  /* An empty lane: its header in the stage's text colour on the lane's wash,
     and a line saying so. */
  .bcol.empty .bcol-head {
    background: none;
    color: var(--lane-text);
    border-bottom: 1px solid var(--lane-line);
  }
  /* The neutral Open lane in dark: a mid slate bar, not the light ink. */
  :global([data-theme="dark"]) .bcol:not(.c-encoding, .c-validation, .c-done),
  :global([data-theme="dark"])
    .lanetab:not(.c-encoding, .c-validation, .c-done) {
    --lane-solid: var(--line-strong);
    --lane-ink: var(--ink);
  }
  .bcol-name {
    margin: 0;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.02em;
  }
  .bcol.c-encoding,
  .lanetab.c-encoding {
    --lane-solid: var(--info-solid);
    --lane-ink: #fff;
    --lane-text: var(--info);
    --lane-bg: var(--info-bg);
    --lane-line: var(--info-line);
  }
  .bcol.c-validation,
  .lanetab.c-validation {
    --lane-solid: var(--warn-solid);
    --lane-ink: #fff;
    --lane-text: var(--warn);
    --lane-bg: var(--warn-bg);
    --lane-line: var(--warn-line);
  }
  .bcol.c-done,
  .lanetab.c-done {
    --lane-solid: var(--ok-solid);
    --lane-ink: #fff;
    --lane-text: var(--ok);
    --lane-bg: var(--ok-bg);
    --lane-line: var(--ok-line);
  }
  .well {
    /* A card's edge badge reaches 8px above the card (BoardCard.svelte). */
    padding: 9px 8px 8px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    /* Sized by its column, never by its cards: a long card list scrolls in
       here instead of growing the board — and the board's own minimum stays
       one card row, however many tasks there are. */
    contain: size;
  }
  /* On a touch screen the cards are larger targets (BoardCard.svelte). */
  @media (pointer: coarse) {
    .well {
      gap: 10px;
    }
  }
  /* Where the lanes do not fit side by side (lanesWidth) they stack in one
     column, each as tall as its cards, and the board scrolls as a whole;
     below 420px of board column one lane shows at a time, chosen by the lane
     tabs, and the tab replaces its head. */
  .lanetabs {
    display: none;
  }
  .board.stacked {
    flex-direction: column;
    min-height: 240px;
    overflow-y: auto;
  }
  .stacked > .bcol {
    flex: none;
    min-width: 0;
    min-height: auto;
  }
  .stacked .well {
    flex: none;
    overflow-y: visible;
    contain: none;
  }
  @container (max-width: 419px) {
    .lanetabs {
      flex: none;
      display: grid;
      grid-auto-flow: column;
      grid-auto-columns: auto;
      gap: 6px;
    }
    .board.stacked {
      min-height: 170px;
    }
    .bcol:not(.tabsel),
    .bcol-head {
      display: none;
    }
  }
  .lanetab {
    --lane-solid: var(--ink-soft);
    --lane-ink: var(--invert-ink);
    --lane-text: var(--ink-soft);
    --lane-bg: var(--bg-tint);
    --lane-line: var(--line);
    min-height: 32px;
    padding: 2px 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 2px 6px;
    font: 700 12px var(--font);
    line-height: 1.15;
    text-align: center;
    color: var(--lane-text);
    background: var(--lane-bg);
    border: 1px solid var(--lane-line);
    border-radius: 10px;
    cursor: pointer;
  }
  .lanetab.on {
    color: var(--lane-ink);
    background: var(--lane-solid);
    border-color: var(--lane-solid);
  }
  .lanetab-count {
    font-size: 11px;
  }
</style>
