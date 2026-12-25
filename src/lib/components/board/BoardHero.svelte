<!--
  The owner's board header: the campaign's title, the View score button, and
  one line with the progress, the count of tasks that need attention and the
  board filter; the attention count unfolds the tasks behind it.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import ProgressBar from "$lib/components/ProgressBar.svelte";
  import ScopeToggle from "$lib/components/board/ScopeToggle.svelte";
  import type { Board, BoardCard } from "$lib/campaign-board.ts";
  import type { BoardScope } from "$lib/campaign-page/board-columns.ts";

  let {
    name,
    canViewScore,
    scoreHint,
    viewScoreButton = $bindable(),
    board,
    attentionCards,
    showAttention = $bindable(),
    scope = $bindable(),
    reviewed,
    onviewscore,
    onopen,
  }: {
    /** The campaign's title, else its repository name. */
    name: string;
    canViewScore: boolean;
    scoreHint: string;
    viewScoreButton?: HTMLButtonElement;
    board: Board;
    attentionCards: BoardCard[];
    showAttention: boolean;
    scope: BoardScope;
    /** The campaign's tasks get reviews. */
    reviewed: boolean;
    onviewscore: () => void;
    onopen: (task: string) => void;
  } = $props();
</script>

<div class="hero">
  <div class="hero-line">
    <h1 class="pagehead" title={name}>{name}</h1>
    <div class="hero-acts">
      {#if canViewScore}
        <button
          type="button"
          class="btn scorebtn on-tint"
          bind:this={viewScoreButton}
          onclick={onviewscore}
          title={scoreHint}>View score</button
        >
      {/if}
    </div>
  </div>
  <!-- One line: the progress, which gives way in a phone-width column, and
       what needs attention. -->
  <div class="hero-stats face-panel" class:quiet={board.attention === 0}>
    <span class="heroprogress">
      <ProgressBar done={board.done} total={board.total} />
    </span>
    {#if board.growing}
      <span class="stat grows">the segmentation adds more tasks</span>
    {/if}
    {#if board.attention > 0}
      <button
        type="button"
        class="stat statbtn"
        onclick={() => (showAttention = !showAttention)}
        aria-expanded={showAttention}
        title="Show the tasks with unresolved change requests or comments."
        ><b>{board.attention}</b> need{board.attention === 1 ? "s" : ""} attention
        <Icon
          name={showAttention ? "chevron-down" : "chevron-right"}
          size={12}
        /></button
      >
    {/if}
    <ScopeToggle bind:scope {reviewed} />
  </div>
  {#if showAttention && attentionCards.length > 0}
    <div class="attnbox">
      {#each attentionCards as card (card.task)}
        <button
          type="button"
          class="attnrow face-tile"
          onclick={() => onopen(card.task)}
          title="Open this task"
        >
          <span class="attntitle">{card.title}</span>
          <span class="attnspacer"></span>
          {#if card.counts.fails > 0 && card.column !== "done"}
            <span class="chip chip-fail"
              >{card.counts.fails} change request{card.counts.fails === 1
                ? ""
                : "s"}</span
            >
          {/if}
          {#if card.counts.comments > 0}
            <span class="chip chip-note"
              >{card.counts.comments} comment{card.counts.comments === 1
                ? ""
                : "s"}</span
            >
          {/if}
          <span class="chev"><Icon name="chevron-right" /></span>
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .hero {
    flex: none;
    padding: 18px 32px 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  /* The title and the actions share one line. A title longer than the room
     left is cut short; the full title is its tooltip. */
  .hero-line {
    display: flex;
    align-items: center;
    gap: 10px 14px;
    min-width: 0;
  }
  .hero-line h1 {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hero-acts {
    flex: none;
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .hero-stats {
    display: flex;
    gap: 10px;
    align-items: center;
    padding: 5px 6px 5px 16px;
  }
  /* The board filter is ScopeToggle's root. */
  .hero-stats > *,
  .hero-stats > :global(.seg) {
    white-space: nowrap;
  }
  .hero-stats :global(.seg) {
    margin-left: auto;
  }
  /* The first to give way as the line narrows. */
  @container (max-width: 900px) {
    .hero-stats .grows {
      display: none;
    }
  }
  .heroprogress {
    flex: 0 1 420px;
    min-width: 0;
    --track-w: 420px;
  }
  .stat {
    font-size: 13px;
    color: var(--ink-soft);
  }
  .stat b {
    font-weight: 600;
  }
  .statbtn {
    font: inherit;
    font-size: 13px;
    color: var(--danger);
    background: none;
    border: 0;
    padding: 5px 0;
    margin: -5px 0;
    cursor: pointer;
    text-decoration: underline;
  }
  /* The tasks behind the attention count, unfolded from the stat. */
  .attnbox {
    display: flex;
    flex-direction: column;
    gap: 8px;
    background: var(--danger-wash);
    border: 1px solid var(--danger-line);
    border-radius: 12px;
    padding: 10px 14px;
  }
  .attnrow {
    display: flex;
    align-items: center;
    gap: 10px;
    font-family: inherit;
    font-size: 13px;
    text-align: left;
    padding: 10px 14px;
    cursor: pointer;
  }
  @media (hover: hover) {
    .attnrow:hover {
      border-color: var(--accent);
    }
  }
  .attntitle {
    font-weight: 600;
  }
  .attnspacer {
    flex: 1;
  }
  @container view (max-width: 700px) {
    .hero-stats > :global(.seg),
    .hero-stats.quiet {
      display: none;
    }
  }
  /* A narrow view column (a phone): the title is smaller, the side margins
     shrink. */
  @container (max-width: 700px) {
    .hero {
      padding: 10px 16px 8px;
      gap: 8px;
    }
    .hero-line {
      gap: 8px 10px;
    }
    /* The title takes two lines at most. */
    .hero-line h1 {
      display: -webkit-box;
      -webkit-line-clamp: 2;
      line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      overflow-wrap: anywhere;
      white-space: normal;
    }
    /* The stats reduce to the attention count when there is one and the
       filter, on one plain line without the card. */
    .hero-stats {
      flex-wrap: wrap;
      gap: 6px 10px;
      padding: 0;
      background: none;
      border: 0;
      box-shadow: none;
    }
    .heroprogress {
      display: none;
    }
  }
</style>
