<!--
  The instigator's piece rail: "All pieces" plus one bordered card per piece —
  the name with an unresolved-comment count, and its task counts per board
  category as labelled cells. Compact (`chips`), the rail is a "Pieces"
  label and a strip of dots above the board: a ring for "All pieces" and one
  dot per piece in its colour, a red mark for unresolved comments, "All
  pieces" with the open count beside the strip while no piece is selected,
  and each dot's name and counts in its tooltip.
  Selecting a card or dot scopes the board to that piece.
-->
<script lang="ts">
  import { clipTitle, pieceLabel, pieceZone } from "$lib/campaign-tables.ts";
  import Icon from "$lib/components/Icon.svelte";
  import type { PieceRef } from "$lib/campaign-tables.ts";

  let {
    pieces,
    progress,
    counts,
    attention,
    openCount,
    selected,
    chips,
    reviewed,
    onselect,
  }: {
    pieces: PieceRef[];
    /** Fragment path → tasks done / tasks total. */
    progress: Map<string, { done: number; total: number }>;
    /** Fragment path → not-done tasks per board category. */
    counts: Map<string, { open: number; encoding: number; validation: number }>;
    /** Fragment path → unresolved fails and comments on its tasks. */
    attention: Map<string, number>;
    /** Tasks in the board's Open column across the campaign, open and
        waiting alike, for the "All pieces" row. */
    openCount: number;
    /** The piece path the board is scoped to, or "all". */
    selected: "all" | string;
    /** A strip of dots above the board; the page decides from the board
        row's width. */
    chips: boolean;
    /** The campaign's tasks get reviews. */
    reviewed: boolean;
    onselect: (selected: "all" | string) => void;
  } = $props();

  const complete = (path: string) => {
    const p = progress.get(path);
    return !!p && p.total > 0 && p.done === p.total;
  };
  // The board categories, in the board's column order; review only where the
  // tasks get reviews.
  const cells = (path: string) => {
    const n = counts.get(path);
    return [
      { key: "open", label: "open", n: n?.open ?? 0 },
      { key: "encoding", label: "encoding", n: n?.encoding ?? 0 },
      ...(reviewed
        ? [{ key: "validation", label: "review", n: n?.validation ?? 0 }]
        : []),
      { key: "done", label: "done", n: progress.get(path)?.done ?? 0 },
    ];
  };
  const tooltip = (piece: PieceRef) => {
    const parts = cells(piece.path).map((c) => `${c.n} ${c.label}`);
    const a = attention.get(piece.path) ?? 0;
    if (a > 0) parts.push(`${a} unresolved`);
    return `${pieceLabel(piece)} · ${parts.join(" · ")}`;
  };
</script>

{#if chips}
  <div class="dotrow">
    <span class="dotsname" id="piece-dots-label">Pieces</span>
    <div class="dots" role="group" aria-labelledby="piece-dots-label">
      <button
        type="button"
        class="dotbtn all"
        aria-pressed={selected === "all"}
        aria-label="All pieces · {openCount} open"
        title="All pieces · {openCount} open"
        onclick={() => onselect("all")}
        ><span class="piecedot dot"></span></button
      >
      {#each pieces as piece, i (piece.path)}
        <button
          type="button"
          class="dotbtn"
          style="--zone: var(--zone-{pieceZone(i)})"
          aria-pressed={selected === piece.path}
          aria-label={tooltip(piece)}
          title={tooltip(piece)}
          onclick={() => onselect(piece.path)}
          ><span class="piecedot dot"
          ></span>{#if (attention.get(piece.path) ?? 0) > 0}<span
              class="statusdot attnmark"
            ></span>{/if}</button
        >
      {/each}
    </div>
    <!-- A selected piece is named by the strip the page shows below. -->
    {#if !pieces.some((p) => p.path === selected)}
      <span class="dotlabel">All pieces · {openCount} open</span>
    {/if}
  </div>
{:else}
  <div class="rail">
    <button
      type="button"
      class="railrow all"
      class:selected={selected === "all"}
      aria-pressed={selected === "all"}
      onclick={() => onselect("all")}
      title="All pieces · {openCount} open"
    >
      <span class="piecedot dot"></span>
      <span class="railname">All pieces</span>
      <span class="countpill openpill">{openCount} open</span>
    </button>
    {#each pieces as piece, index (piece.path)}
      {@const count = attention.get(piece.path) ?? 0}
      <button
        type="button"
        class="railrow"
        class:selected={selected === piece.path}
        aria-pressed={selected === piece.path}
        style="--zone: var(--zone-{pieceZone(index)})"
        onclick={() => onselect(piece.path)}
        title={tooltip(piece)}
      >
        <span class="railtop">
          <span class="piecedot dot"></span>
          <span class="railname">{clipTitle(pieceLabel(piece))}</span>
          {#if count > 0}
            <span class="attn"> <Icon name="comment" size={10} />{count}</span>
          {:else if complete(piece.path)}
            <span class="alldone"><Icon name="check" size={11} /></span>
          {/if}
        </span>
        <span class="railgrid">
          {#each cells(piece.path) as cell (cell.key)}
            <span class="rc rc-{cell.key}" class:zero={cell.n === 0}
              ><b>{cell.n}</b> {cell.label}</span
            >
          {/each}
        </span>
      </button>
    {/each}
  </div>
{/if}

<style>
  .rail {
    flex: none;
    width: 168px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    background: var(--bg-inset);
    box-shadow: var(--shadow-inset);
    border-radius: 12px;
    padding: 8px;
    align-self: flex-start;
    max-height: 100%;
    overflow-y: auto;
    box-sizing: border-box;
  }
  .railrow {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 9px;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: var(--card);
    cursor: pointer;
    font-family: inherit;
    text-align: left;
    transition: border-color var(--dur-short) var(--ease);
  }
  .railrow.all {
    flex-direction: row;
    align-items: center;
    padding: 6px 9px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ink-soft);
  }
  @media (hover: hover) {
    .railrow:hover {
      border-color: var(--line-input);
    }
  }
  .railrow.selected {
    border-color: var(--zone, var(--line-strong));
    box-shadow:
      0 0 0 1px var(--zone, var(--line-strong)),
      var(--shadow-sm);
  }
  .openpill {
    margin-left: auto;
  }
  .railtop {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .all .dot {
    display: none;
  }
  .railname {
    flex: 1;
    min-width: 0;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ink-soft);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .railrow.selected .railname {
    color: var(--ink);
  }
  /* Counts as "N label" cells in two columns, coloured like the board's
     column heads. */
  .railgrid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 3px 6px;
    font-size: 11px;
    font-weight: 500;
    white-space: nowrap;
  }
  .rc b {
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .rc-open {
    color: var(--ink-soft);
  }
  .rc-encoding {
    color: var(--info);
  }
  .rc-validation {
    color: var(--warn);
  }
  .rc-done {
    color: var(--ok);
  }
  .rc.zero {
    color: var(--ink-faint);
    opacity: 0.6;
  }
  .rc.zero b {
    font-weight: 500;
  }
  /* Unresolved fails and comments, marked by the speech bubble. */
  .attn {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 11px;
    font-weight: 600;
    color: var(--danger);
  }
  .alldone {
    flex: none;
    display: inline-flex;
    color: var(--ok);
  }
  /* Compact: the "Pieces" label, then a recessed strip of dots, a ring for
     "All pieces", the selection outlined in its colour; each dot is a 26px
     target, 32px on a touch screen. */
  /* Many pieces wrap the strip onto further rows within the space the row
     leaves it. */
  .dotrow {
    flex: 0 1 auto;
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .dots {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 100%;
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
    padding: 2px;
    background: var(--bg-inset);
    box-shadow: var(--shadow-inset);
    border-radius: var(--radius-control);
    box-sizing: border-box;
  }
  .dotbtn {
    position: relative;
    width: 26px;
    height: 26px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    background: none;
    border: 1.5px solid transparent;
    border-radius: var(--radius-strip);
    cursor: pointer;
  }
  @media (pointer: coarse) {
    .dotbtn {
      width: 32px;
      height: 32px;
    }
  }
  @media (hover: hover) {
    .dotbtn:hover {
      background: var(--bg-tint);
    }
  }
  .dotbtn[aria-pressed="true"] {
    background: var(--card);
    border-color: var(--zone, var(--line-strong));
  }
  .dotbtn .dot,
  .dotbtn.all .dot {
    display: block;
    width: 12px;
    height: 12px;
  }
  .dotbtn.all .dot {
    box-sizing: border-box;
    background: none;
    border: 2.5px solid var(--ink-soft);
  }
  .attnmark {
    position: absolute;
    top: 3px;
    right: 3px;
    color: var(--danger);
  }
  .dotsname {
    flex: none;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ink-faint);
  }
  .dotlabel {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink-soft);
    white-space: nowrap;
  }
</style>
