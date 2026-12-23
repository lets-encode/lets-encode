<!--
  The board's pieces as one row above the lanes: "All pieces", then every
  piece with its colour dot and name, with its count of unresolved comments
  or a check once all its tasks are done; its task counts are in the tooltip.
  Selecting one scopes the board to it. The row keeps its height: pieces that
  do not fit are reached by scrolling it sideways.
-->
<script lang="ts">
  import { clipTitle, pieceLabel, pieceZone } from "$lib/campaign-tables.ts";
  import Icon from "$lib/components/Icon.svelte";
  import type { PieceRef } from "$lib/campaign-tables.ts";
  import type {
    PieceProgress,
    RailCounts,
  } from "$lib/campaign-page/board-columns.ts";

  let {
    pieces,
    progress,
    counts,
    attention,
    selected,
    onselect,
  }: {
    pieces: PieceRef[];
    progress: PieceProgress;
    counts: RailCounts;
    /** Fragment path → unresolved fails and comments on its tasks. */
    attention: Map<string, number>;
    /** The piece path the board is scoped to, or "all". */
    selected: "all" | string;
    onselect: (selected: "all" | string) => void;
  } = $props();

  const complete = (path: string) => {
    const p = progress.get(path);
    return !!p && p.total > 0 && p.done === p.total;
  };
  const tooltip = (piece: PieceRef) => {
    const n = counts.get(piece.path);
    const parts = [
      [n?.open, "open"],
      [n?.waiting, "waiting"],
      [n?.encoding, "encoding"],
      [n?.validation, "in review"],
      [progress.get(piece.path)?.done, "done"],
      [attention.get(piece.path), "unresolved"],
    ].flatMap(([count, label]) => (count ? [`${count} ${label}`] : []));
    return [pieceLabel(piece), ...parts].join(" · ");
  };
</script>

<div class="pieces on-tint" role="group" aria-label="Pieces">
  <button
    type="button"
    class="chip-switch"
    class:on={selected === "all"}
    aria-pressed={selected === "all"}
    onclick={() => onselect("all")}>All pieces</button
  >
  {#each pieces as piece, i (piece.path)}
    {@const count = attention.get(piece.path) ?? 0}
    <button
      type="button"
      class="chip-switch"
      class:on={selected === piece.path}
      aria-pressed={selected === piece.path}
      style="--zone: var(--zone-{pieceZone(i)})"
      onclick={() => onselect(piece.path)}
      title={tooltip(piece)}
    >
      <span class="piecedot"></span>
      {clipTitle(pieceLabel(piece))}
      {#if count > 0}
        <span class="attn"><Icon name="comment" size={10} />{count}</span>
      {:else if complete(piece.path)}
        <span class="alldone"><Icon name="check" size={11} /></span>
      {/if}
    </button>
  {/each}
</div>

<style>
  /* The padding leaves the pills' shadows and focus rings inside the
     scrolling row. */
  .pieces {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    gap: 6px;
    padding: 4px;
    margin: -4px;
    overflow-x: auto;
    scrollbar-width: thin;
  }
  .chip-switch {
    flex: none;
  }
  @media (pointer: coarse) {
    .chip-switch {
      min-height: 32px;
    }
  }
  /* The chosen one keeps its paper, with an edge in the piece's colour. */
  .chip-switch.on {
    color: var(--ink);
    background: var(--card);
    box-shadow:
      inset 0 0 0 1.5px var(--zone, var(--ink-soft)),
      var(--shadow-lift);
  }
  /* Unresolved fails and comments, marked by the speech bubble. */
  .attn,
  .alldone {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 11px;
    color: var(--danger);
  }
  .alldone {
    color: var(--ok);
  }
</style>
