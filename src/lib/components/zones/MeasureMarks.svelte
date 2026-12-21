<!--
  A measure box's marks on the page, in its SVG: the label with the measure
  number, a system start's bracket, a section start's double bar and a repeat
  start's sign before it; a repeat end or double repeat in a label at the
  box's top right; the navigation signs as tags along its bottom edge. The
  label repeats the box's name for the eye. Without `marks`, and in the
  segmentation (`seg`), the repeats and signs are not drawn. In the
  segmentation a movement start has a double bar at the box's left edge and
  a filled label above the box, a section start a single bar and a label on
  paper (a movement start also its first section's name, when it has one),
  and a change of the key or time signature a smaller label with a dashed
  edge beside them.
-->
<svelte:options namespace="svg" />

<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import { SIGN_TEXT } from "$lib/mei-facsimile.ts";
  import type { EditZone } from "$lib/zones/edit-pages.ts";

  let {
    zone,
    fs,
    system,
    section,
    on,
    marks = true,
    seg = null,
  }: {
    zone: EditZone;
    /** The label's font size in page pixels. */
    fs: number;
    /** The measure starts a system. */
    system: boolean;
    /** The measure starts a section. */
    section: boolean;
    /** The measure is selected. */
    on: boolean;
    /** The repeats and signs are drawn. */
    marks?: boolean;
    /** In the segmentation: the division the measure starts with its
        label's text and, at a movement start, its first section's name;
        and whether the key or time signature changes. */
    seg?: {
      start: { movement: boolean; text: string; section?: string } | null;
      defChange: boolean;
    } | null;
  } = $props();

  const DEF_CHANGE = "Key / time signature";
  const showMarks = $derived(marks && !seg);
  const lbl = $derived(zone.label);
  const inset = $derived(fs * 0.6);
  // Before the number: a system start's bracket, a section start's double
  // bar, a repeat start's sign.
  const sy = $derived(system ? fs * 0.6 : 0);
  const bar = $derived(section ? fs * 0.7 : 0);
  const rs = $derived(showMarks && zone.rptStart ? fs * 1.15 : 0);
  const pre = $derived(sy + bar + rs);
  const lblW = $derived(lbl.length * fs * 0.62 + fs * 0.9 + pre);
  const b = $derived(zone.box);
</script>

<rect
  aria-hidden="true"
  class="labelbg"
  class:on
  class:segon={on && seg}
  x={zone.box.ulx + inset}
  y={zone.box.uly + inset}
  width={lblW}
  height={fs * 1.55}
  rx={fs * 0.28}
/>
{#if sy}
  {@const sx = zone.box.ulx + inset + fs * 0.45}
  {@const sy0 = zone.box.uly + inset + fs * 0.3}
  <path
    aria-hidden="true"
    class="sysmark"
    class:on
    vector-effect="non-scaling-stroke"
    d={`M${sx + fs * 0.3} ${sy0}h${-fs * 0.3}v${fs * 0.95}h${fs * 0.3}`}
  />
{/if}
{#if bar}
  {@const bx = zone.box.ulx + inset + sy + fs * 0.45}
  {@const by = zone.box.uly + inset + fs * 0.3}
  <rect
    aria-hidden="true"
    class="dbar"
    class:on
    x={bx}
    y={by}
    width={fs * 0.1}
    height={fs * 0.95}
  />
  <rect
    aria-hidden="true"
    class="dbar"
    class:on
    x={bx + fs * 0.24}
    y={by}
    width={fs * 0.22}
    height={fs * 0.95}
  />
{/if}
<text
  aria-hidden="true"
  class="zonelabel"
  class:on
  x={zone.box.ulx + inset + pre + (lblW - pre) / 2}
  y={zone.box.uly + inset + fs * 1.12}
  text-anchor="middle"
  font-size={fs}>{lbl}</text
>
<!-- Repeat signs as icons on the label's paper: a
     start in the number's label, an end or a double
     repeat in a label at the box's top right, at
     the barline it stands on. -->
{#if rs}
  <g
    aria-hidden="true"
    class="repicon"
    class:on
    transform={`translate(${b.ulx + inset + sy + bar + fs * 0.4} ${b.uly + inset + fs * 0.27}) scale(${fs / 24})`}
  >
    <Icon name="repeat-start" size={24} />
  </g>
{/if}
{#if showMarks && (zone.rptEnd || zone.rptBoth)}
  {@const rw = fs * 1.7}
  {@const rx = b.lrx - inset - rw}
  <rect
    aria-hidden="true"
    class="labelbg"
    class:on
    x={rx}
    y={b.uly + inset}
    width={rw}
    height={fs * 1.55}
    rx={fs * 0.28}
  />
  <g
    aria-hidden="true"
    class="repicon"
    class:on
    transform={`translate(${rx + rw / 2 - fs * 0.5} ${b.uly + inset + fs * 0.27}) scale(${fs / 24})`}
  >
    <Icon name={zone.rptBoth ? "repeat-both" : "repeat-end"} size={24} />
  </g>
{/if}
<!-- The signs, as tags along the box's bottom
     edge from the right: a symbol or its text. -->
{#if showMarks && zone.signs?.length}
  {@const tagH = fs * 1.55}
  {@const tagY = b.lry - inset - tagH}
  {#each zone.signs
    .map( (sign) => ({ sign, w: SIGN_TEXT[sign] ? SIGN_TEXT[sign].length * fs * 0.58 + fs * 0.9 : tagH * 1.2 }), )
    .map((t, i, all) => ({ ...t, x: b.lrx - inset - all
          .slice(i)
          .reduce((sum, u) => sum + u.w + fs * 0.25, 0) + fs * 0.25 })) as t (t.sign)}
    <g aria-hidden="true" class="signtag">
      <rect x={t.x} y={tagY} width={t.w} height={tagH} rx={tagH / 2} />
      {#if SIGN_TEXT[t.sign]}
        <text
          x={t.x + t.w / 2}
          y={tagY + tagH * 0.7}
          text-anchor="middle"
          font-size={fs * 0.9}>{SIGN_TEXT[t.sign]}</text
        >
      {:else}
        <g
          transform={`translate(${t.x + t.w / 2 - fs * 0.6} ${tagY + tagH / 2 - fs * 0.6}) scale(${(fs * 1.2) / 24})`}
        >
          <Icon name={t.sign as "segno" | "coda"} size={24} />
        </g>
      {/if}
    </g>
  {/each}
{/if}
<!-- The division's bar at the box's left edge, over its height, and its
     label above the box; the key or time signature change's label beside
     it. Text widths are estimated from the character count. -->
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
  {#if seg.defChange}
    {@const ch = fs * 1.35}
    {@const cx = start ? sx + (sec ? secW + fs * 0.3 : 0) : b.ulx}
    <g aria-hidden="true" class="defchange">
      <rect
        vector-effect="non-scaling-stroke"
        x={cx}
        y={y + h - ch}
        width={DEF_CHANGE.length * fs * 0.48 + fs}
        height={ch}
        rx={fs * 0.28}
      />
      <text x={cx + fs * 0.5} y={y + h - ch + fs * 0.98} font-size={fs * 0.85}
        >{DEF_CHANGE}</text
      >
    </g>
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
  /* A repeat sign on its label: the label's ink, white on a selected box. */
  .repicon {
    color: rgb(var(--paper-ink));
    pointer-events: none;
  }
  .repicon.on {
    color: rgb(var(--paper-label));
  }
  /* A sign's tag: paper with the measure's colour as its edge. */
  .signtag {
    pointer-events: none;
    color: rgb(var(--paper-ink));
  }
  .signtag rect {
    fill: rgba(var(--paper-label), 0.94);
    stroke: rgba(var(--layer-measure), 0.85);
    stroke-width: 1px;
    vector-effect: non-scaling-stroke;
  }
  .signtag text {
    font-family: var(--font);
    font-weight: 600;
    fill: rgb(var(--paper-ink));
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
  /* The double bar of a section start, in the label's ink. */
  .dbar {
    fill: rgb(var(--paper-ink));
    pointer-events: none;
  }
  .dbar.on {
    fill: rgb(var(--paper-label));
  }
  /* A division in the movement ink: a movement's double bar and filled
     label, a section's single bar and label on paper. */
  .division,
  .defchange {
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
  .division rect,
  .defchange rect {
    fill: rgb(var(--paper-label));
    stroke: rgb(var(--layer-movement));
    stroke-width: 1px;
  }
  .division.movement rect {
    fill: rgb(var(--layer-movement));
  }
  .division text,
  .defchange text {
    font-family: var(--font);
    font-weight: 600;
    fill: rgb(var(--layer-movement));
  }
  .division.movement text {
    fill: rgb(var(--paper-label));
  }
  /* The key or time signature change: smaller, its edge dashed. */
  .defchange rect {
    stroke-dasharray: 3 2;
  }
  /* The selected measure's number label in the measure colour; in the
     segmentation in the movement ink. */
  .labelbg.on {
    fill: rgb(var(--layer-measure));
  }
  .labelbg.segon {
    fill: rgb(var(--layer-movement));
  }
  .zonelabel.on {
    fill: rgb(var(--paper-label));
  }
</style>
