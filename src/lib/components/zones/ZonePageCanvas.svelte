<!--
  One page of the measure correction: the facsimile as an SVG sheet with the
  active layer's boxes over it (staff, grand-staff or measure boxes with their
  numbers), the marks set on the measures, the uploaded encoding's measure
  boxes dashed, the overlaps, the first corner of a box drawn by two clicks
  and a Shift+drag's rectangle; over the page the selected box's handles. With
  the boxes locked a click selects a measure, a click beside the boxes
  deselects it, and no box is drawn or changed. In the score definition a
  measure's number and its change of key or time signature stand above it, clear
  of the printed key, and a click on the selected measure deselects it. In the segmentation the measures take their
  segment's colour, the pieces' colours in turn, with their divisions' bars
  and labels. In a task limited to one segment the measures outside it are
  veiled, with their numbers and their marks in grey, and cannot be selected.
  Cropped to the piece's part of the page, the frame shows that part of the
  full-size canvas, shifted by its offset; percentage margins are of the
  frame's width.
-->
<script lang="ts">
  import BoxHandles from "$lib/components/BoxHandles.svelte";
  import { drawnBox } from "$lib/box-geometry.ts";
  import { pieceColour } from "$lib/pieces.ts";
  import {
    itemName,
    overlaps,
    staffRoom,
    type EditPage,
    type EditStaff,
    type EditZone,
  } from "$lib/zones/edit-pages.ts";
  import { markPlaces } from "$lib/zones/mark-places.ts";
  import { markNames, sbActive, zoneTitle } from "$lib/zones/measures.ts";
  import type { Corrector } from "$lib/zones/corrector.svelte.ts";
  import {
    labelFont,
    labelsAbove,
    numberLabel,
    zoneLabelFont,
  } from "$lib/zones/measure-label.ts";
  import { divisionLabel } from "$lib/zones/segments.ts";
  import MeasureMarks from "./MeasureMarks.svelte";
  import SetMarks from "./SetMarks.svelte";

  let {
    corrector: c,
    p,
    pg,
    marks,
    changeText,
  }: {
    corrector: Corrector;
    /** The page's index. */
    p: number;
    pg: EditPage;
    /** The barlines, repeats, endings and signs are drawn. */
    marks: boolean;
    /** The score definition: what the change of key or time signature at a
        measure changes, for its label and its tooltip, null for none. */
    changeText:
      | ((p: number, z: number) => { text: string; title: string } | null)
      | null;
  } = $props();

  const { ed, model, view, sel, canEdit, coarse, locked, segmentation } =
    $derived(c);
  // The layer the pointer edits.
  const tool = $derived(c.steps.tool);
  // The measure boxes are drawn behind the staff and grand-staff boxes.
  const measuresBehind = $derived(!c.steps.steps.includes(3));

  const pages = $derived(model.pages);
  const outline = $derived(model.outline);
  // In the segmentation, what a measure starts and its title.
  const startOf = (p: number, z: number) =>
    segmentation ? divisionLabel(outline, p, z) : null;
  // A measure's accessible name: its number and page, what it starts and
  // carries, and what can be done with it.
  const zoneLabel = (zone: EditZone, p: number, z: number, title: string) => {
    const name = `Measure ${zone.override ?? zone.label}, page ${p + 1}`;
    if (changeText) return `${name}${title ? `, ${title}` : ""}`;
    if (segmentation)
      return `${name}${title ? `, ${title[0].toLowerCase()}${title.slice(1)}` : ""}`;
    const facts = [
      sbActive(pages, p, z) ? "starts a system" : "",
      zone.pickup ? "pickup" : "",
      ...(marks ? markNames(zone).map((m) => m.toLowerCase()) : []),
    ].filter(Boolean);
    const action = !canEdit
      ? ""
      : locked
        ? ": select to set its barlines, repeats, ending and signs"
        : `: select, drag, or edit its number, breaks${marks ? " and repeats" : ""}`;
    return `${name}${facts.map((f) => `, ${f}`).join("")}${action}`;
  };
  // In the repeats and endings, the numbers of the open segment's first and last
  // measure, and the title of a measure outside it.
  const covers = $derived.by(() => {
    const s = sel.scoped;
    if (!s?.length) return "";
    const at = (m: { p: number; z: number }) => pages[m.p].zones[m.z].label;
    return `${at(s[0])}–${at(s[s.length - 1])}`;
  });
  const outsideTitle = (p: number, z: number) => {
    const names = marks ? markNames(pages[p].zones[z]) : [];
    return `Measure ${pages[p].zones[z].label}${names.length ? ` (${names.join(", ")})` : ""} belongs to "${outline.segments[outline.segmentOf[p]?.[z]]?.label ?? ""}". The open segment covers measures ${covers}.`;
  };
  const selected = $derived(sel.selected);
  const v = $derived(view.shownArea(pg));
  const vw = $derived(v.lrx - v.ulx);

  const drawn = $derived({
    shownW: view.canvasW[p] ?? 0,
    pageW: pg.width,
    // Above the box a label does not grow with the zoom: a larger one would cover
    // the last staff of the system before.
    damp: changeText ? Math.min(1, view.damp) : view.damp,
  });
  // The marks of the measures in the open segment, or outside it.
  const placesOf = (inside: boolean) =>
    markPlaces(pages, p, {
      fs: labelFont(drawn),
      top: v.uly,
      has: (z) => sel.inScope(p, z) === inside,
      numberAt: (z) => {
        const { box, label } = pg.zones[z];
        const fs = zoneLabelFont(drawn, box, label.length);
        const { inset, w, h } = numberLabel(label, fs, sbActive(pages, p, z));
        const top = box.uly + inset;
        return { right: box.ulx + inset + w, top, bottom: top + h };
      },
    });

  // In the score definition, per measure where the labels above it stand and what
  // its change says.
  const changeWidth = (text: string) => text.length * 0.56 + 0.9;
  const above = $derived.by(() => {
    if (!changeText) return [];
    const fs = labelFont(drawn);
    const texts = pg.zones.map((_, z) =>
      sel.inScope(p, z) ? changeText(p, z)?.text : undefined,
    );
    return labelsAbove(
      pg.zones.map(({ box, label }, z) => ({
        box,
        number: numberLabel(
          label,
          zoneLabelFont(drawn, box, label.length),
          sbActive(pages, p, z),
        ),
        change: texts[z]
          ? { w: changeWidth(texts[z]) * fs, h: fs * 1.55 }
          : null,
      })),
      fs,
      v,
    ).map((at, z) => ({ ...at, text: texts[z] }));
  });

  // Paint order for a page's zones: the selected zone is moved to the end so it
  // renders on top. SVG has no z-index, so an earlier zone would otherwise sit
  // under a later overlapping one and steal its pointer events.
  function paintOrder(
    pg: EditPage,
    p: number,
  ): { zone: EditZone; z: number }[] {
    const entries = pg.zones.map((zone, z) => ({ zone, z }));
    if (tool === "measures" && selected?.p === p) {
      const i = entries.findIndex((e) => e.z === selected!.z);
      if (i >= 0) entries.push(entries.splice(i, 1)[0]);
    }
    return entries;
  }

  // Same for the staff and grand-staff layers: the selected box paints last,
  // the others with the larger below the smaller, so a click reaches a box
  // that lies within another.
  function staffPaintOrder(
    pg: EditPage,
    p: number,
  ): { staff: EditStaff; s: number }[] {
    const area = ({ box }: EditStaff) =>
      (box.lrx - box.ulx) * (box.lry - box.uly);
    const entries = (tool === "grandstaves" ? pg.grandstaves : pg.staves)
      .map((staff, s) => ({ staff, s }))
      .sort((a, b) => area(b.staff) - area(a.staff));
    if (tool !== "measures" && selected?.p === p) {
      const i = entries.findIndex((e) => e.s === selected!.z);
      if (i >= 0) entries.push(entries.splice(i, 1)[0]);
    }
    return entries;
  }
</script>

<div
  class="frame"
  class:cropped={!view.isWhole(v, pg)}
  style:aspect-ratio={view.isWhole(v, pg)
    ? undefined
    : `${vw} / ${v.lry - v.uly}`}
>
  <div
    class="canvas"
    bind:clientWidth={view.canvasW[p]}
    onpointerdowncapture={(e) => ed.placeArmed(e, p)}
    style:width={view.isWhole(v, pg) ? undefined : `${(pg.width / vw) * 100}%`}
    style:margin-left={view.isWhole(v, pg)
      ? undefined
      : `${(-v.ulx / vw) * 100}%`}
    style:margin-top={view.isWhole(v, pg)
      ? undefined
      : `${(-v.uly / vw) * 100}%`}
  >
    <!-- With the boxes locked a click beside them deselects; Esc does
         it from the keyboard (Corrector.keydown). -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <svg
      bind:this={view.svgEls[p]}
      class="sheet"
      viewBox={`0 0 ${pg.width} ${pg.height}`}
      class:staves={tool === "staves"}
      class:grandstaves={tool === "grandstaves"}
      class:pan={locked || (coarse && (!ed.drawMode || !view.showBoxes))}
      role="application"
      aria-label={`Page ${p + 1}, ${tool === "staves" ? "staff boxes" : tool === "grandstaves" ? "grand staves" : "measures"}`}
      onpointerdown={locked ? undefined : (e) => ed.pageDown(e, p)}
      onclick={locked
        ? (e) => {
            if (!(e.target as Element).closest(".zone")) ed.select(p, null);
          }
        : undefined}
    >
      <!-- Pages far from the view keep their size but draw nothing. -->
      {#if view.nearPages.includes(p)}
        {#if pg.url}
          <image
            href={pg.url}
            width={pg.width}
            height={pg.height}
            onerror={() => (model.pages[p].failed = true)}
          />
        {/if}
        {#each measuresBehind && view.showBoxes && tool !== "measures" ? pg.zones : [] as zone, z (z)}
          <rect
            class="behind"
            x={zone.box.ulx}
            y={zone.box.uly}
            width={zone.box.lrx - zone.box.ulx}
            height={zone.box.lry - zone.box.uly}
          />
        {/each}
        {#each view.showBoxes && tool !== "measures" ? staffPaintOrder(pg, p) : [] as { staff, s } (`${tool}-${s}`)}
          <rect
            class="zonebox-staff staff"
            class:grand={tool === "grandstaves"}
            class:selected={sel.inSelection(p, s)}
            vector-effect="non-scaling-stroke"
            role="button"
            tabindex={sel.tabStop(p, s)}
            data-box={s}
            aria-current={selected?.p === p && selected?.z === s
              ? "true"
              : undefined}
            aria-label={`${tool === "grandstaves" ? "Grand staff" : "Staff"} ${s + 1}, page ${p + 1}${canEdit ? ": select, drag or resize" : ""}`}
            x={staff.box.ulx}
            y={staff.box.uly}
            width={staff.box.lrx - staff.box.ulx}
            height={staff.box.lry - staff.box.uly}
            onpointerdown={(e) => ed.boxDown(e, p, staff)}
            onkeydown={(e) => sel.zoneKeydown(e, p, s)}
          />
        {/each}
        {#each view.showBoxes && tool === "measures" ? paintOrder(pg, p) : [] as { zone, z } (z)}
          {#if !sel.inScope(p, z)}
            {@const fs = zoneLabelFont(drawn, zone.box, zone.label.length)}
            {@const at = changeText
              ? above[z].number
              : { x: zone.box.ulx + fs * 0.15, y: zone.box.uly + fs * 0.6 }}
            <rect
              class="veil"
              vector-effect="non-scaling-stroke"
              x={zone.box.ulx}
              y={zone.box.uly}
              width={zone.box.lrx - zone.box.ulx}
              height={zone.box.lry - zone.box.uly}
              ><title>{outsideTitle(p, z)}</title></rect
            >
            <text
              aria-hidden="true"
              class="veilnum"
              x={at.x + fs * 0.45}
              y={at.y + fs * 1.12}
              font-size={fs}>{zone.label}</text
            >
          {:else}
            {@const change = changeText?.(p, z) ?? null}
            {@const title = changeText
              ? (change?.title ?? "")
              : segmentation
                ? (startOf(p, z)?.title ?? "")
                : zoneTitle(pages, p, z)}
            <rect
              class="zonebox-measure zone"
              class:selected={sel.inSelection(p, z)}
              class:segment={segmentation}
              class:changed={change !== null ||
                (marks && markNames(zone).length > 0)}
              style:--zone={segmentation
                ? pieceColour(outline.segmentOf[p][z])
                : undefined}
              vector-effect="non-scaling-stroke"
              role="button"
              tabindex={sel.tabStop(p, z)}
              data-box={z}
              aria-current={selected?.p === p && selected?.z === z
                ? "true"
                : undefined}
              aria-label={zoneLabel(zone, p, z, title)}
              x={zone.box.ulx}
              y={zone.box.uly}
              width={zone.box.lrx - zone.box.ulx}
              height={zone.box.lry - zone.box.uly}
              onpointerdown={locked ? undefined : (e) => ed.boxDown(e, p, zone)}
              onclick={locked
                ? () =>
                    ed.select(
                      p,
                      changeText && sel.inSelection(p, z) ? null : zone,
                    )
                : undefined}
              onkeydown={(e) => sel.zoneKeydown(e, p, z)}
            >
              {#if title}
                <title>{title}</title>
              {/if}
            </rect>
          {/if}
        {/each}
        <!-- The barlines, endings and signs, those of the open segment over
             the others. -->
        {#if view.showBoxes && tool === "measures" && marks}
          {#each [false, true] as inside (inside)}
            <SetMarks
              places={placesOf(inside)}
              fs={labelFont(drawn)}
              quiet={!inside}
            />
          {/each}
        {/if}
        <!-- The numbers above all boxes and barlines, so that a neighbouring box
             that overlaps covers none. -->
        {#each view.showBoxes && tool === "measures" ? paintOrder(pg, p) : [] as { zone, z } (z)}
          {#if sel.inScope(p, z)}
            <MeasureMarks
              {zone}
              fs={zoneLabelFont(drawn, zone.box, zone.label.length)}
              system={sbActive(pages, p, z)}
              on={sel.inSelection(p, z)}
              at={changeText ? above[z].number : undefined}
              seg={segmentation
                ? {
                    start: startOf(p, z) && {
                      movement: startOf(p, z)!.movement,
                      text: startOf(p, z)!.label,
                      section: startOf(p, z)!.section,
                    },
                  }
                : null}
            />
          {/if}
        {/each}
        <!-- The changes of key or time signature: a line where each starts
             and its values above the box, over the boxes around it. -->
        {#each view.showBoxes && changeText ? pg.zones : [] as { box }, z (z)}
          {@const { change, text } = above[z]}
          {#if change && text}
            {@const fs = labelFont(drawn)}
            {@const { x, y } = change}
            <g
              aria-hidden="true"
              class="change"
              class:on={sel.inSelection(p, z)}
            >
              <line
                vector-effect="non-scaling-stroke"
                x1={box.ulx}
                x2={box.ulx}
                y1={box.uly - fs * 0.3}
                y2={box.lry}
              />
              <rect
                vector-effect="non-scaling-stroke"
                {x}
                {y}
                width={changeWidth(text) * fs}
                height={fs * 1.55}
                rx={fs * 0.28}
              />
              <text x={x + fs * 0.45} y={y + fs * 1.12} font-size={fs}
                >{text}</text
              >
            </g>
          {/if}
        {/each}
        <!-- The uploaded encoding's measure boxes, over the page's own until
             they are taken over. -->
        {#each view.showBoxes && tool === "measures" && model.encodingShown && model.encodingOpen.includes(p) ? model.encodingPlaced!.boxes[p] : [] as box, i (i)}
          {#each ["under", ""] as part (part)}
            <rect
              class="encoded {part}"
              aria-hidden="true"
              vector-effect="non-scaling-stroke"
              x={box.ulx}
              y={box.uly}
              width={box.lrx - box.ulx}
              height={box.lry - box.uly}
            />
          {/each}
        {/each}
        {#each view.showBoxes && view.showOverlaps && !locked ? overlaps(pg, tool) : [] as o, i (i)}
          <rect
            class="overlap"
            x={o.ulx}
            y={o.uly}
            width={o.lrx - o.ulx}
            height={o.lry - o.uly}
          />
        {/each}
        {#if ed.corner?.p === p && ed.corner.scope === tool}
          {@const corner = ed.corner}
          {@const r = labelFont(drawn) * 0.9}
          <path
            class="corner"
            vector-effect="non-scaling-stroke"
            d={`M${corner.x - r} ${corner.y}H${corner.x + r}M${corner.x} ${corner.y - r}V${corner.y + r}`}
          />
        {/if}
        {#if ed.marquee?.p === p && ed.marquee.moved}
          {@const marquee = ed.marquee}
          {@const m = drawnBox(marquee.sx, marquee.sy, marquee.x, marquee.y, 0)}
          <rect
            class="marquee"
            vector-effect="non-scaling-stroke"
            x={m.ulx}
            y={m.uly}
            width={m.lrx - m.ulx}
            height={m.lry - m.uly}
          />
        {/if}
      {/if}
    </svg>

    {#if canEdit && !locked && view.showBoxes && sel.selectedItem?.p === p && !sel.groupZs.length}
      {@render handles(p, sel.selectedItem.z)}
    {/if}
  </div>
</div>

<!-- The selected box's body and its resize handles, over the page in
     screen pixels: a body that drags the box, round corner dots, and
     edge handles without a mark of their own, at touch size on a touch
     screen. Their percentages place them on the box at any zoom; --w
     and --h, the box's size on screen, keep the handles' reach into the
     box to a quarter of it. -->
{#snippet handles(p: number, z: number)}
  <BoxHandles
    editor={ed}
    {p}
    item={model.items(p, tool)[z]}
    box={model.items(p, tool)[z].box}
    page={pages[p]}
    scale={(view.canvasW[p] || pages[p].width) / pages[p].width}
    name={itemName(pages, tool, p, z)}
    color={tool === "staves"
      ? "rgb(var(--layer-staff))"
      : tool === "grandstaves"
        ? "rgb(var(--layer-grand))"
        : "rgb(var(--layer-measure))"}
    touch={coarse}
    room={tool === "measures" ? undefined : staffRoom(model.items(p, tool), z)}
  />
{/snippet}

<style>
  /* The measures behind the staff boxes: seen, not selected. */
  .behind {
    fill: none;
    stroke: var(--ink-measure);
    stroke-width: 1;
    stroke-dasharray: 4 4;
    vector-effect: non-scaling-stroke;
    opacity: 0.7;
    pointer-events: none;
  }
  /* A measure box of the uploaded encoding: seen, not selected; dashes on a
     white line, which sets them off from the staves and barlines. */
  .encoded {
    fill: none;
    stroke: rgb(var(--paper-ink));
    stroke-width: calc(2px * var(--stroke-scale, 1));
    stroke-dasharray: 8 5;
    pointer-events: none;
  }
  .encoded.under {
    stroke: rgb(var(--paper-label));
    stroke-width: calc(5px * var(--stroke-scale, 1));
    stroke-dasharray: none;
  }
  /* Positioning context for the per-zone controls overlay: its width is the
     svg's, so percentage-placed controls line up with the boxes. */
  .canvas {
    position: relative;
  }
  /* A page cropped to the piece's part: the frame clips the canvas and
     carries the sheet's outline and shadow. */
  .frame.cropped {
    overflow: hidden;
    background: var(--facsimile-paper);
    box-shadow:
      0 0 0 1px var(--line-input),
      var(--shadow-paper);
  }
  .frame.cropped svg {
    border: 0;
    box-shadow: none;
  }
  /* Each page is a sheet (.sheet, ui.css) floating on the desk. */
  svg {
    display: block;
    /* border-box so the 1px border stays within 100% and the page doesn't
       overflow its container by a couple of pixels at 100% zoom. */
    box-sizing: border-box;
    width: 100%;
    max-width: none;
    height: auto;
    box-shadow: var(--shadow-paper);
    touch-action: none;
    user-select: none;
  }
  /* Teal for measures, purple for the divisions: both hues sit outside the
     palette of pieces and segments (--zone-1…8). */
  /* Strokes are screen pixels — the markup sets
     vector-effect="non-scaling-stroke" — scaled by the damped zoom factor
     --stroke-scale. A box at rest is .zonebox-measure (ui.css). */
  /* A selected box: a fill twice as dark and a solid outline. */
  .zone.selected {
    fill: rgba(var(--layer-measure), 0.4);
    stroke: rgb(var(--layer-measure));
    stroke-width: calc(3px * var(--stroke-scale, 1));
  }
  /* The segmentation: the measures in their segment's colour, the edge mixed
     with the paper's ink, which keeps it readable on the paper in both themes;
     the selected measure in the movement ink. */
  .segment {
    fill: var(--zone);
    fill-opacity: 0.3;
    stroke: color-mix(in srgb, var(--zone) 70%, rgb(var(--paper-ink)));
    stroke-width: calc(1.5px * var(--stroke-scale, 1));
  }
  .segment.selected {
    fill: rgb(var(--layer-movement));
    fill-opacity: 0.42;
    stroke: rgb(var(--layer-movement));
    stroke-width: calc(3px * var(--stroke-scale, 1));
  }
  /* A measure with a barline, ending or sign (SetMarks) or a change of key or
     time signature, in the movement ink: the measure tinted; at a change a line
     at its start and its values on paper above it, filled while it is selected. */
  .changed:not(.selected) {
    fill: rgba(var(--layer-movement), 0.14);
  }
  .change {
    pointer-events: none;
  }
  .change line {
    stroke: rgb(var(--layer-movement));
    stroke-width: calc(2.5px * var(--stroke-scale, 1));
  }
  .change rect {
    fill: rgb(var(--paper-label));
    stroke: rgb(var(--layer-movement));
    stroke-width: 1px;
  }
  .change text {
    font-family: var(--font);
    font-weight: 600;
    fill: rgb(var(--layer-movement));
  }
  .change.on rect {
    fill: rgb(var(--layer-movement));
  }
  .change.on text {
    fill: rgb(var(--paper-label));
  }
  /* A measure outside the task's segment: veiled on the facsimile with a
     dashed edge, its number in the faint ink without a label. */
  .veil {
    fill: rgba(var(--paper-label), 0.62);
    stroke: var(--line-input);
    stroke-width: calc(1px * var(--stroke-scale, 1));
    stroke-dasharray: 3 3;
  }
  .veilnum {
    font-family: var(--mono);
    font-weight: 600;
    fill: var(--ink-faint);
    pointer-events: none;
  }
  /* Wine red for staff boxes, dark green for grand staves, teal for measures:
     hues outside the region palette, darker than the red and green that mean
     fail and done. Only one layer is shown at a time. A staff box at rest
     is .zonebox-staff (ui.css). */
  .staff.selected {
    fill: rgba(var(--layer-staff), 0.4);
    stroke: rgb(var(--layer-staff));
    stroke-width: calc(3px * var(--stroke-scale, 1));
  }
  /* A box focused by a tap or click shows no browser outline; keyboard
     focus keeps it. */
  .zone:focus:not(:focus-visible),
  .staff:focus:not(:focus-visible) {
    outline: none;
  }
  /* Keyboard focus: a dashed border in the stage's colour, drawn as the
     box's stroke so it shows wherever SVG outlines do not. */
  .zone:focus-visible,
  .staff:focus-visible {
    outline: none;
    stroke: var(--st-solid);
    stroke-width: calc(3px * var(--stroke-scale, 1));
    stroke-dasharray: 6 3;
  }
  /* The first corner of a box drawn by two clicks, in its layer's colour. */
  .corner {
    stroke: rgba(var(--layer-measure), 0.95);
    stroke-width: calc(2px * var(--stroke-scale, 1));
    pointer-events: none;
  }
  /* A Shift+drag's selection rectangle. */
  .marquee {
    fill: rgba(var(--layer-measure), 0.08);
    stroke: rgba(var(--layer-measure), 0.95);
    stroke-width: 1.5px;
    stroke-dasharray: 5 4;
    pointer-events: none;
  }
  .staves .marquee {
    fill: rgba(var(--layer-staff), 0.08);
    stroke: rgba(var(--layer-staff), 0.95);
  }
  .grandstaves .marquee {
    fill: rgba(var(--layer-grand), 0.08);
    stroke: rgba(var(--layer-grand), 0.95);
  }
  .staves .corner {
    stroke: rgba(var(--layer-staff), 0.95);
  }
  .grandstaves .corner {
    stroke: rgba(var(--layer-grand), 0.95);
  }
  /* The intersection of two boxes takes the inverse of the box colour. */
  .overlap {
    fill: rgba(255, 100, 70, 0.6);
    pointer-events: none;
  }
  .staves .overlap,
  .grandstaves .overlap {
    fill: rgba(240, 180, 40, 0.6);
  }
  .staff.grand {
    fill: rgba(var(--layer-grand), 0.16);
    stroke: rgba(var(--layer-grand), 0.9);
  }
  .staff.grand.selected {
    fill: rgba(var(--layer-grand), 0.4);
    stroke: rgb(var(--layer-grand));
  }
  /* On a touch screen outside draw mode a finger drag scrolls the page. */
  svg.pan {
    touch-action: pan-x pan-y;
  }
</style>
