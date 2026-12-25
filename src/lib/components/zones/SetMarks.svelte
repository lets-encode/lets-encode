<!--
  The marks set on a page's measures, in its SVG over all boxes, placed by
  mark-places.ts: a barline as its strokes over the measure's height, with its
  sign in a filled tag above it, a navigation sign as a tag, an ending as a
  bracket over its measures with its number. `quiet` draws those of the measures
  outside the open segment, in grey without a fill.
-->
<svelte:options namespace="svg" />

<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import {
    TAG_H,
    type MarkBar,
    type PageMarks,
  } from "$lib/zones/mark-places.ts";

  let {
    places,
    fs,
    quiet = false,
  }: {
    places: PageMarks;
    /** The font size of the brackets' lines in page pixels. */
    fs: number;
    quiet?: boolean;
  } = $props();

  // A barline's strokes from left to right, in font sizes.
  const [THIN, THICK, SPACE] = [0.22, 0.5, 0.28];
  const STROKES: Partial<Record<MarkBar["icon"], number[]>> = {
    "repeat-start": [THICK, THIN],
    "repeat-end": [THIN, THICK],
    "repeat-both": [THIN, THICK, THIN],
    "barline-double": [THIN, THIN],
    "barline-final": [THIN, THICK],
  };
  // The strokes' left edges and widths, and where the group starts and ends.
  function strokes({ icon, x, side, fs }: MarkBar) {
    const widths = (STROKES[icon] ?? []).map((w) => w * fs);
    const width =
      widths.reduce((sum, w) => sum + w, 0) + SPACE * fs * (widths.length - 1);
    const from = side === "right" ? x : Math.max(0, x - width);
    let at = from;
    return {
      from,
      width,
      lines: widths.map((w) => {
        const line = { x: at, w };
        at += w + SPACE * fs;
        return line;
      }),
    };
  }
</script>

<g aria-hidden="true" class="setmarks" class:quiet>
  {#each places.bars as bar, i (i)}
    {@const { from, width, lines } = strokes(bar)}
    <rect
      class="halo"
      x={from - bar.fs * 0.2}
      y={bar.top}
      width={width + bar.fs * 0.4}
      height={bar.bottom - bar.top}
    />
    {#each lines as line, j (j)}
      <rect
        class="stroke"
        x={line.x}
        y={bar.top}
        width={line.w}
        height={bar.bottom - bar.top}
      />
    {/each}
  {/each}
  {#each places.brackets as b, i (i)}
    {@const d = `M${b.left} ${b.bottom}V${b.y}H${b.right}${b.closed ? `V${b.bottom}` : ""}`}
    <path class="under" stroke-width={fs * 0.6} {d} />
    <path class="bracket" stroke-width={fs * 0.24} {d} />
  {/each}
  {#each places.tags as tag, i (i)}
    {@const { fs } = tag}
    {@const h = TAG_H * fs}
    <g class="tag" class:number={tag.ending}>
      <rect
        x={tag.x}
        y={tag.y}
        width={tag.w}
        height={h}
        rx={fs * 0.28}
        vector-effect="non-scaling-stroke"
      />
      {#if tag.icon}
        <g
          transform={`translate(${tag.x + tag.w / 2 - fs * 0.6} ${tag.y + h / 2 - fs * 0.6}) scale(${(fs * 1.2) / 24})`}
        >
          <Icon name={tag.icon} size={24} />
        </g>
      {:else}
        <text
          x={tag.x + tag.w / 2}
          y={tag.y + h / 2 + fs * 0.36}
          text-anchor="middle"
          font-size={fs}>{tag.text}</text
        >
      {/if}
    </g>
  {/each}
</g>

<style>
  /* In the movement ink, which no measure box has, on a white line that sets
     the strokes off from the music and from a selected box. */
  .setmarks {
    --mark: rgb(var(--layer-movement));
    pointer-events: none;
  }
  .halo {
    fill: rgba(var(--paper-label), 0.75);
  }
  .stroke {
    fill: var(--mark);
  }
  .setmarks path {
    fill: none;
  }
  .under {
    stroke: rgba(var(--paper-label), 0.85);
  }
  .bracket {
    stroke: var(--mark);
  }
  .tag rect {
    fill: var(--mark);
    stroke: rgb(var(--paper-label));
    stroke-width: 1px;
  }
  .tag {
    color: rgb(var(--paper-label));
  }
  .tag text {
    font-family: var(--font);
    font-weight: 600;
    fill: currentColor;
  }
  /* An ending's number stands on paper within its bracket. */
  .tag.number {
    color: var(--mark);
  }
  .tag.number rect {
    fill: rgba(var(--paper-label), 0.92);
    stroke: none;
  }
  /* Outside the open segment: grey, the tags on paper with a thin edge. */
  .quiet {
    --mark: color-mix(
      in srgb,
      rgb(var(--paper-ink)) 42%,
      rgb(var(--paper-label))
    );
  }
  .quiet .tag {
    color: color-mix(
      in srgb,
      rgb(var(--paper-ink)) 65%,
      rgb(var(--paper-label))
    );
  }
  .quiet .tag:not(.number) rect {
    fill: rgb(var(--paper-label));
    stroke: var(--mark);
  }
</style>
