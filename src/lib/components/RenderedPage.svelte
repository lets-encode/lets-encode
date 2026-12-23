<!--
  One page of a score as Verovio drew it, on its sheet, with a box behind each
  marked measure in the style of the facsimile's measure zones, and a lock
  above each anchored one. The boxes are
  measured once per drawing and kept in percent of the page, so they follow
  every zoom and pane width.
-->
<script lang="ts">
  import MeasureLocks from "./MeasureLocks.svelte";
  import { measureBoxes, type PageBox } from "$lib/measure-marks.ts";

  let {
    svg,
    aspect,
    markOf,
    anchored,
    onclick,
  }: {
    /** The page's drawing, sanitised (renderPage); "" before it is drawn. */
    svg: string;
    /** The page's height over its width. */
    aspect: number;
    /** How the measure with this xml:id and label is marked, if at all. */
    markOf: (id: string, label: string) => "sel" | "flagged" | null;
    /** The xml:ids of the measures that carry a lock. */
    anchored: Set<string>;
    onclick: (e: MouseEvent) => void;
  } = $props();

  let sheet = $state<HTMLElement>();
  let measures = $state.raw<{ id: string; label: string }[]>([]);
  let boxes = $state.raw<Map<string, PageBox> | null>(null);
  $effect(() => {
    void svg;
    measures = [...(sheet?.querySelectorAll("g.measure") ?? [])].map((g) => ({
      id: g.id,
      label: g.getAttribute("data-n") ?? "",
    }));
    boxes = null;
  });
  const marks = $derived(
    measures.flatMap(({ id, label }) => {
      const mark = markOf(id, label);
      return mark ? [{ id, mark }] : [];
    }),
  );
  const locked = $derived(measures.filter(({ id }) => anchored.has(id)));
  // Measured only on a page with a mark or a lock.
  $effect(() => {
    const drawing = sheet?.querySelector(":scope > svg:not(.marks)");
    if ((marks.length || locked.length) && !boxes && drawing)
      boxes = measureBoxes(drawing);
  });
</script>

<!-- The click lands on whichever rendered measure it hit; the keyboard path to
     selection is the facsimile zones. The sheet keeps the page's shape before
     the page is drawn. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div
  class="sheet"
  style={`aspect-ratio:1/${aspect}`}
  bind:this={sheet}
  {onclick}
>
  {#if svg}
    <svg
      class="marks"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {#each marks as { id, mark } (id)}
        {@const box = boxes?.get(id)}
        {#if box}<rect class={mark} {...box} />{/if}
      {/each}
    </svg>
    {@html svg}
    <MeasureLocks
      above
      places={locked.flatMap(({ id }) => {
        const box = boxes?.get(id);
        return box ? [{ key: id, x: box.x, y: box.y }] : [];
      })}
    />
  {/if}
</div>

<style>
  /* The page is paper: it stays light in both themes. */
  .sheet {
    position: relative;
  }
  .sheet > :global(svg) {
    position: relative;
    width: 100%;
    height: auto;
    display: block;
    border: 1px solid var(--line-input);
    box-shadow: var(--shadow-paper);
    /* The whole page is clickable (clicks resolve to a measure's bounding
       box), so the cursor says so everywhere on it. */
    cursor: pointer;
  }
  /* The paper with the marks lies behind the notes, which stay black. */
  .sheet > .marks {
    position: absolute;
    inset: 0;
    height: calc(100% - 2px);
    border-color: transparent;
    box-shadow: none;
    background: var(--facsimile-paper);
  }
  /* As the facsimile's zones (ScorePreview). */
  .marks rect {
    stroke-width: 2.5;
    vector-effect: non-scaling-stroke;
  }
  .marks .flagged {
    fill: rgba(var(--paper-flag), 0.1);
    stroke: rgb(var(--paper-flag));
  }
  .marks .sel {
    fill: rgba(var(--paper-select), 0.18);
    stroke: rgb(var(--paper-select));
  }
  /* A measure outside the task (ScorePreview's focus). */
  .sheet :global(g.measure.m-veil) {
    opacity: 0.38;
    cursor: default;
  }
</style>
