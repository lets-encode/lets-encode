<!--
  The score definition editor's preview column, beside the source: the rendered
  setup on its sheet with the staff numbers in the sheet's left gutter. With the
  music of an uploaded encoding, the staves without any say so, and on a phone a
  tap picks a staff.
-->
<script lang="ts">
  import type { SetupPreview } from "$lib/setup/setup-preview.svelte.ts";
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
    label = "Preview of the score definition",
    empty = [],
    tall = false,
    pickable = false,
    follow = null,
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
    /** The line above the sheet. */
    label?: string;
    /** The staves (0-based) that take no music from the encoding. */
    empty?: number[];
    /** The sheet scrolls where the staves need more than its height. */
    tall?: boolean;
    /** Whether a tap picks a staff. */
    pickable?: boolean;
    /** The pages the preview is drawn level with: it moves with them, and
        scrolling it scrolls them. */
    follow?: HTMLElement | null;
  } = $props();

  // A finger's last height while it drags the preview, and the pages with it.
  let dragY: number | null = null;
</script>

<section class="previewbox" aria-label="Preview of the score definition">
  <span class="page-label">{label}</span>
  {#if !meterValid}
    <p class="note">Enter a whole number of beats to see the preview.</p>
  {:else if !groupsValid}
    <p class="note">Fix the staff groups to see the preview.</p>
  {:else if preview.previewError}
    <Notice tone="err" {...splitMessage(preview.previewError)} live={false} />
  {:else if preview.previewSvg}
    <!-- In step 2 the staves take clicks and taps; the Groups section
         of the panel is the path without a pointer. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
      class="sheet"
      class:marking={markable}
      class:picking={picking || pickable}
      class:tall
      class:follow={!!follow}
      class:sized={!!preview.previewSize}
      style:--w={preview.previewSize ? `${preview.previewSize.width}px` : null}
      style:--offset={preview.previewSize
        ? `${preview.previewSize.offset}px`
        : null}
      bind:this={preview.sheetEl}
      bind:clientWidth={preview.sheetW}
      bind:clientHeight={preview.sheetH}
      onpointerdown={(e) => {
        if (follow && e.pointerType !== "mouse") dragY = e.clientY;
        onpointerdown(e);
      }}
      onpointermove={(e) => {
        if (follow && dragY !== null) {
          follow.scrollTop += dragY - e.clientY;
          dragY = e.clientY;
        }
        onpointermove(e);
      }}
      onpointerup={() => (dragY = null)}
      onpointercancel={() => (dragY = null)}
      onwheel={(e) => {
        if (follow && !e.ctrlKey && !e.metaKey) follow.scrollTop += e.deltaY;
      }}
      {onclick}
    >
      <!-- Rendered by Verovio and sanitised in verovio-render.ts. -->
      <!-- eslint-disable-next-line svelte/no-at-html-tags -->
      {@html preview.previewSvg}
      <!-- The staff numbers, drawn over the rendering's left margin;
           they take no clicks. -->
      {#each preview.staffMarks as y, i (i)}
        <span
          class="staffmark"
          class:lit={!!lit && i + 1 >= lit.start && i + 1 <= lit.end}
          style:top="{y}px"
          aria-hidden="true">{i + 1}</span
        >
        {#if empty.includes(i)}
          <span class="emptymark" style:top="{y}px">empty</span>
        {/if}
      {/each}
    </div>
  {:else}
    <p class="note">Rendering…</p>
  {/if}
</section>

<style>
  /* The preview column: a sheet at the column's full size with the
     rendered setup at the width the script computes (--w), its first staff
     level with the source's (--offset). Until measured, the rendering takes
     the column's width, scaled down to its height. */
  .previewbox {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-height: 0;
  }
  .sheet {
    position: relative;
    flex: 1 1 0;
    min-height: 0;
    display: flex;
    box-shadow: var(--shadow-paper);
    padding: 8px 8px 8px 28px;
    overflow: hidden;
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
  /* Step 2: the staves take clicks and taps, the preview scrolling when
     they need more than its height. */
  .sheet.picking {
    cursor: pointer;
  }
  .sheet.tall {
    overflow-y: auto;
  }
  .sheet.follow {
    touch-action: none;
  }
  .sheet.marking {
    overflow-y: auto;
    cursor: pointer;
    user-select: none;
    -webkit-user-select: none;
  }
  /* The staves a row of the form points at, and the marked ones. */
  .sheet :global(g.staff.pointed),
  .sheet :global(g.staff.pointed *) {
    fill: var(--st-solid);
    stroke: var(--st-solid);
  }
</style>
