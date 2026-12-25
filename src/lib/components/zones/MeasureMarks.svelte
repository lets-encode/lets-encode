<!--
  A measure box's label on the page, in its SVG: the measure number, before it
  the bracket of a system start. The label repeats the box's name for the eye.
  The barlines, endings and signs are drawn by SetMarks. In the segmentation
  (`seg`) a movement start has a double bar at the box's left edge and a
  filled label above the box, a section start a single bar and a label on
  paper (a movement start also its first section's name, when it has one). The
  score viewer draws the label alone, on `--label-on` where the measure is
  marked. In the score definition the label stands above the box (`at`).
-->
<svelte:options namespace="svg" />

<script lang="ts">
  import type { EditZone } from "$lib/zones/edit-pages.ts";
  import { numberLabel } from "$lib/zones/measure-label.ts";

  let {
    zone,
    fs,
    system,
    on,
    seg = null,
    at,
  }: {
    zone: Pick<EditZone, "box" | "label">;
    /** The label's font size in page pixels. */
    fs: number;
    /** The measure starts a system. */
    system: boolean;
    /** The measure is selected. */
    on: boolean;
    /** In the segmentation: the division the measure starts with its
        label's text and, at a movement start, its first section's name. */
    seg?: {
      start: { movement: boolean; text: string; section?: string } | null;
    } | null;
    /** The label's upper left corner; absent for the box's, with an inset. */
    at?: { x: number; y: number };
  } = $props();

  const lbl = $derived(zone.label);
  const label = $derived(numberLabel(lbl, fs, system));
  const left = $derived(at?.x ?? zone.box.ulx + label.inset);
  const top = $derived(at?.y ?? zone.box.uly + label.inset);
  // Before the number: a system start's bracket.
  const pre = $derived(system ? fs * 0.6 : 0);
  const lblW = $derived(label.w);
  const b = $derived(zone.box);
</script>

<rect
  aria-hidden="true"
  class="labelbg"
  class:on
  class:segon={on && seg}
  x={left}
  y={top}
  width={lblW}
  height={label.h}
  rx={fs * 0.28}
/>
{#if system}
  {@const sx = left + fs * 0.45}
  {@const sy0 = top + fs * 0.3}
  <path
    aria-hidden="true"
    class="sysmark"
    class:on
    vector-effect="non-scaling-stroke"
    d={`M${sx + fs * 0.3} ${sy0}h${-fs * 0.3}v${fs * 0.95}h${fs * 0.3}`}
  />
{/if}
<text
  aria-hidden="true"
  class="zonelabel"
  class:on
  x={left + pre + (lblW - pre) / 2}
  y={top + fs * 1.12}
  text-anchor="middle"
  font-size={fs}>{lbl}</text
>
<!-- The division's bar at the box's left edge, over its height, and its
     label above the box. Text widths are estimated from the character count. -->
{#if seg}
  {@const h = fs * 1.55}
  {@const y = Math.max(0, b.uly - fs * 0.45 - h)}
  {@const start = seg.start}
  {@const sw = start ? start.text.length * fs * 0.56 + fs * 1.2 : 0}
  {@const lx = b.ulx - (start?.movement ? fs * 0.4 : 0)}
  {@const sec = start?.section}
  {@const sx = lx + sw + fs * 0.3}
  {@const secW = sec ? sec.length * fs * 0.56 + fs * 1.2 : 0}
  {#if start}
    <g aria-hidden="true" class="division" class:movement={start.movement}>
      {#if start.movement}
        <line
          class="thin"
          vector-effect="non-scaling-stroke"
          x1={b.ulx - fs * 0.4}
          x2={b.ulx - fs * 0.4}
          y1={b.uly - fs * 0.4}
          y2={b.lry + fs * 0.4}
        />
      {/if}
      <line
        class="thick"
        vector-effect="non-scaling-stroke"
        x1={b.ulx}
        x2={b.ulx}
        y1={b.uly - fs * 0.4}
        y2={b.lry + fs * 0.4}
      />
      <rect
        vector-effect="non-scaling-stroke"
        x={lx}
        {y}
        width={sw}
        height={h}
        rx={fs * 0.28}
      />
      <text x={lx + fs * 0.6} y={y + fs * 1.12} font-size={fs}
        >{start.text}</text
      >
    </g>
    {#if sec}
      <g aria-hidden="true" class="division">
        <rect
          vector-effect="non-scaling-stroke"
          x={sx}
          {y}
          width={secW}
          height={h}
          rx={fs * 0.28}
        />
        <text x={sx + fs * 0.6} y={y + fs * 1.12} font-size={fs}>{sec}</text>
      </g>
    {/if}
  {/if}
{/if}

<style>
  /* A system start: a blue bracket in the measure's label, before the
     number; white on a selected box's label. */
  .sysmark {
    fill: none;
    stroke: rgb(var(--layer-system));
    stroke-width: 2px;
    stroke-linecap: round;
    stroke-linejoin: round;
    pointer-events: none;
  }
  .sysmark.on {
    stroke: rgb(var(--paper-label));
  }
  .labelbg {
    fill: rgba(var(--paper-label), 0.88);
    pointer-events: none;
  }
  .zonelabel {
    font-family: var(--mono);
    font-weight: 600;
    fill: rgb(var(--paper-ink));
    pointer-events: none;
  }
  /* A division in the movement ink: a movement's double bar and filled
     label, a section's single bar and label on paper. */
  .division {
    pointer-events: none;
  }
  .division line {
    stroke: rgb(var(--layer-movement));
  }
  .division .thick {
    stroke-width: calc(2.5px * var(--stroke-scale, 1));
  }
  .division.movement .thick {
    stroke-width: calc(4.5px * var(--stroke-scale, 1));
  }
  .division .thin {
    stroke-width: calc(1.5px * var(--stroke-scale, 1));
  }
  .division rect {
    fill: rgb(var(--paper-label));
    stroke: rgb(var(--layer-movement));
    stroke-width: 1px;
  }
  .division.movement rect {
    fill: rgb(var(--layer-movement));
  }
  .division text {
    font-family: var(--font);
    font-weight: 600;
    fill: rgb(var(--layer-movement));
  }
  .division.movement text {
    fill: rgb(var(--paper-label));
  }
  /* The selected measure's number label in the measure colour; in the
     segmentation in the movement ink. */
  .labelbg.on {
    fill: rgb(var(--label-on, var(--layer-measure)));
  }
  .labelbg.segon {
    fill: rgb(var(--layer-movement));
  }
  .zonelabel.on {
    fill: rgb(var(--paper-label));
  }
</style>
