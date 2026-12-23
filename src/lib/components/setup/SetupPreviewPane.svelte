<!--
  The score definition editor's preview column, beside the source: the rendered
  setup on its sheet with the staff numbers in the sheet's left gutter. With the
  music of an uploaded encoding, the staves without any say so, and on a phone a
  tap picks a staff. While staves are hidden in it, a button at its top right
  shows all again.
-->
<script lang="ts">
  import type { SetupPreview } from "$lib/setup/setup-preview.svelte.ts";
  import { zoomGestures } from "$lib/zoom-gestures.ts";
  import Icon from "$lib/components/Icon.svelte";
  import Notice, { splitMessage } from "$lib/components/Notice.svelte";

  let {
    preview,
    meterValid,
    groupsValid,
    markable,
    picking,
    lit,
    onpointerdown,
    onpointermove,
    onclick,
    ondblclick,
    label = "Preview of the score definition",
    empty = [],
    pickable = false,
    onshowall,
    pages = preview.sourceEl,
    zoom = preview.gesture,
  }: {
    preview: SetupPreview;
    meterValid: boolean;
    groupsValid: boolean;
    /** Whether groups are being marked in the preview. */
    markable: boolean;
    /** Whether a click on a staff names it in a reviewer's change request. */
    picking: boolean;
    /** The coloured staves (1-based), whose numbers are coloured too. */
    lit: { start: number; end: number } | null;
    onpointerdown: (e: PointerEvent) => void;
    onpointermove: (e: PointerEvent) => void;
    onclick: (e: MouseEvent) => void;
    /** A double click with a mouse or a pen; on a touch screen the panel's
        "Edit" is the way. */
    ondblclick: (e: MouseEvent) => void;
    /** The line above the sheet. */
    label?: string;
    /** The staves (0-based) that take no music from the encoding. */
    empty?: number[];
    /** Whether a click picks a staff. */
    pickable?: boolean;
    /** Shows the hidden staves again. */
    onshowall: () => void;
    /** The scrolling element of the page beside the preview: while both are
        level the preview moves with it, and scrolling the preview scrolls it. */
    pages?: HTMLElement | null;
    /** The zoom a gesture on the preview sets, that of the page beside it. */
    zoom?: { get: () => number; set: (zoom: number) => void };
  } = $props();

  const follow = $derived(preview.levelled ? pages : null);
  const hidden = $derived(preview.hiddenCount);
  let touch = false;
  // A finger's last place while it drags the preview, and the pages with it.
  let drag: { x: number; y: number } | null = null;
</script>

<section class="previewbox" aria-label="Preview of the score definition">
  <span class="page-label panelabel">{label}</span>
  {#if !meterValid}
    <p class="note">Enter a whole number of beats to see the preview.</p>
  {:else if !groupsValid}
    <p class="note">Fix the staff groups to see the preview.</p>
  {:else if preview.previewError}
    <Notice tone="err" {...splitMessage(preview.previewError)} live={false} />
  {:else if preview.previewSvg}
    <div class="sheetbox">
      <!-- The Groups section of the panel is the path without a pointer. -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div
        class="sheet"
        class:marking={markable}
        class:picking={picking || pickable}
        class:follow={!!follow}
        class:sized={!!preview.previewSize}
        style:--w={preview.previewSize
          ? `${preview.previewSize.width}px`
          : null}
        style:--offset={preview.previewSize
          ? `${preview.previewSize.offset}px`
          : null}
        bind:this={preview.sheetEl}
        bind:clientWidth={preview.sheetW}
        bind:clientHeight={preview.sheetH}
        onpointerdown={(e) => {
          touch = e.pointerType === "touch";
          if (follow && e.pointerType !== "mouse")
            drag = { x: e.clientX, y: e.clientY };
          onpointerdown(e);
        }}
        onpointermove={(e) => {
          if (follow && drag) {
            follow.scrollTop += drag.y - e.clientY;
            e.currentTarget.scrollLeft += drag.x - e.clientX;
            drag = { x: e.clientX, y: e.clientY };
          }
          onpointermove(e);
        }}
        onpointerup={() => (drag = null)}
        onpointercancel={() => (drag = null)}
        onwheel={(e) => {
          if (follow && !e.ctrlKey && !e.metaKey) follow.scrollTop += e.deltaY;
        }}
        {onclick}
        ondblclick={(e) => {
          if (!touch) ondblclick(e);
        }}
        {@attach zoomGestures({
          get: () => zoom.get(),
          set: (z) => zoom.set(z),
          onpinchstart: () => (drag = null),
        })}
      >
        <!-- Rendered by Verovio and sanitised in verovio-render.ts. -->
        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
        {@html preview.previewSvg}
        <!-- The staff numbers, drawn over the rendering's left margin;
           they take no clicks. -->
        {#each preview.staffMarks as y, i (i)}
          {@const n = (preview.drawn[i] ?? i) + 1}
          <span
            class="staffmark"
            class:lit={!!lit && n >= lit.start && n <= lit.end}
            style:top="{y}px"
            aria-hidden="true">{n}</span
          >
          {#if empty.includes(n - 1)}
            <span class="emptymark" style:top="{y}px">empty</span>
          {/if}
        {/each}
      </div>
      {#if hidden}
        <button
          type="button"
          class="btn btn-small press-touch showall"
          title={`${hidden} of the staves ${hidden === 1 ? "is" : "are"} hidden in the preview only.`}
          onclick={onshowall}><Icon name="eye" />Show all staves</button
        >
      {/if}
    </div>
  {:else}
    <p class="note">Rendering…</p>
  {/if}
</section>

<style>
  /* The preview column: a sheet at the column's full size with the
     rendered setup at the width the script computes (--w), its first staff
     level with the source's (--offset); larger than the sheet it scrolls. Until
     measured, the rendering takes the column's width, scaled down to its
     height. */
  .previewbox {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-height: 0;
  }
  .sheetbox {
    position: relative;
    flex: 1 1 0;
    min-height: 0;
    display: flex;
  }
  .sheet {
    position: relative;
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    box-shadow: var(--shadow-paper);
    padding: 8px 8px 8px 28px;
    overflow: auto;
    user-select: none;
    -webkit-user-select: none;
    /* A pinch zooms the preview (zoomGestures), not the window. */
    touch-action: pan-x pan-y;
  }
  /* Over the sheet, so nothing moves when it comes and goes. */
  .showall {
    position: absolute;
    top: 6px;
    right: 6px;
    --btn-bg: var(--card);
    --btn-shadow: var(--shadow-sm);
  }
  /* A staff's number in the sheet's left gutter, on the paper's white in
     both themes. */
  .staffmark {
    position: absolute;
    left: 0;
    width: 24px;
    transform: translateY(-50%);
    font: 600 11px var(--font);
    font-variant-numeric: tabular-nums;
    line-height: 1;
    text-align: right;
    color: #666d83;
    pointer-events: none;
  }
  /* On a staff that takes no music from the encoding, over its lines. */
  .emptymark {
    position: absolute;
    left: calc(28px + var(--w, 100%) * 0.72);
    transform: translate(-50%, -50%);
    padding: 1px 6px;
    font-size: 11px;
    line-height: 1.2;
    color: #4d5468;
    background: #fff;
    pointer-events: none;
  }
  .staffmark.lit {
    color: var(--st-solid);
  }
  .sheet > :global(svg) {
    display: block;
    flex: none;
    align-self: flex-start;
    width: var(--w, 100%);
    height: auto;
    max-height: 100%;
    margin-top: var(--offset, 0);
  }
  .sheet.sized > :global(svg) {
    max-height: none;
  }
  .sheet.picking {
    cursor: pointer;
  }
  .sheet.follow {
    overflow-y: hidden;
    touch-action: none;
  }
  .sheet.marking {
    cursor: pointer;
  }
  /* The staves a row of the form points at, and the marked ones. */
  .sheet :global(g.staff.pointed),
  .sheet :global(g.staff.pointed *) {
    fill: var(--st-solid);
    stroke: var(--st-solid);
  }
</style>
