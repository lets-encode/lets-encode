<!--
  Mark which regions of the page images belong to which piece. Fills the
  material pane: a toolbar naming the piece being marked, and the pages in a
  grid under it.

  Edited with the box editor the measure zone editor uses
  (box-editor.svelte.ts: draw on the background or click two corners, drag
  to move, corner handle to resize, arrow keys to nudge), but the rectangles
  are far coarser — one per stretch of a page a piece occupies — and each is
  coloured and labelled by its piece. Regions drawn while a piece is selected
  belong to that piece, so a piece can span several pages and two pieces can
  share one, as long as their regions do not overlap.

  Coordinates are the page image's own pixels, which is what the detector
  returns boxes in, so no rescaling is needed when the boxes are partitioned.

  On touch the toolbar holds a piece picker, a Draw toggle and Select
  several. In Draw a tap selects a region, the selected region drags and
  resizes, a drag on the page draws, and two fingers pan and zoom; a second
  finger landing mid-edit undoes the edit it interrupted. Out of Draw a
  finger or a pen scrolls, and a double tap on a region turns Draw on.

  Several regions of one page can be selected together: Shift+click adds or
  removes one, Shift+drag selects every region its rectangle touches, and
  Select several turns a tap into the same toggle. A selected group moves,
  copies and is deleted as a whole. Undo and redo restore the regions.
-->
<script lang="ts">
  import { drawnBox, type Box } from "$lib/box-geometry.ts";
  import { BoxEditor } from "$lib/box-editor.svelte.ts";
  import {
    blockedNote,
    coverPages,
    overlappingPiece,
    pieceColour,
    type Piece,
    type PieceZone,
  } from "$lib/pieces.ts";
  import BoxHandles from "./BoxHandles.svelte";
  import BoxModeToggles from "./BoxModeToggles.svelte";
  import PagesPerRow from "./PagesPerRow.svelte";
  import ViewerToolbar from "./ViewerToolbar.svelte";
  import ZoomLevel, {
    fitPageZoom,
    nearFit,
    ZOOM_MAX,
    ZOOM_MIN,
  } from "./ZoomLevel.svelte";
  import Icon from "./Icon.svelte";
  import { untrack } from "svelte";
  import { zoomGestures } from "$lib/zoom-gestures.ts";
  import { wizardLayout } from "$lib/wizard-layout.svelte.ts";

  let {
    pieces = $bindable(),
    pages,
    selectedPiece,
    nameOf,
    onselect,
    selectBlocked,
  }: {
    pieces: Piece[];
    /** One entry per page image, with its natural pixel size. */
    pages: { url: string; width: number; height: number }[];
    /** Index into `pieces`; regions are drawn for this piece. */
    selectedPiece: number;
    /** What a piece is called in labels and messages. */
    nameOf: (piece: Piece) => string;
    /** Picks the piece to draw for, from the touch toolbar's picker. */
    onselect?: (index: number) => void;
    /** Why another piece cannot be picked right now; disables the picker. */
    selectBlocked?: string;
  } = $props();

  // Two pages per row, each shown whole, to begin with; one on a phone.
  let perRow = $state(window.innerWidth < 600 ? 1 : 2);
  let zoom = $state(100);
  let fit = $state<"width" | "page" | null>("page");
  // The body's inner size, for the page fit.
  let bodyW = $state(0);
  let bodyH = $state(0);
  const fitPage = $derived(
    fitPageZoom(
      bodyW,
      bodyH,
      perRow,
      pages.map((p) => p.height / p.width),
    ),
  );
  // One entry per page, filled by bind:this. Reactive because binding writes
  // into it after the element is created.
  let svgEls = $state<SVGSVGElement[]>([]);
  // Rendered width per page, for converting screen pixels to page units so
  // labels and corner radii keep the same on-screen size at every zoom.
  let svgWidths = $state<number[]>([]);
  let failed = $state<Record<number, boolean>>({});

  // Arrow keys move a region NUDGE page pixels, NUDGE_FAR with Shift.
  const NUDGE = 4;
  const NUDGE_FAR = 20;

  // The selection, the gestures and the undo history of the regions
  // (box-editor.svelte.ts). A page's items are its regions of every piece;
  // a snapshot holds every piece's regions by piece id.
  type Snapshot = Record<string, PieceZone[]>;
  const ed = new BoxEditor<PieceZone, Snapshot>({
    items: (surface) => zonesOn(surface).map(({ zone }) => zone),
    box: (zone) => zone,
    page: (surface) => pages[surface],
    surface: (surface) => svgEls[surface],
    screenWidth: (surface) => svgWidths[surface] || 400,
    canEdit: () => true,
    canDraw: () => !!pieces[selectedPiece],
    shown: () => true,
    touch: () => wizardLayout.coarse,
    scope: () => selectedPiece,
    // A region is drawn for the selected piece; a copy belongs to the piece
    // of the region it copies.
    add: (surface, box, like) => {
      const zones = pieces[like ? locate(like)!.piece : selectedPiece].zones;
      zones.push({
        surface,
        ulx: box.ulx,
        uly: box.uly,
        lrx: box.lrx,
        lry: box.lry,
      });
      return zones[zones.length - 1];
    },
    remove: (_, zone) => {
      const at = locate(zone);
      if (at) pieces[at.piece].zones.splice(at.zone, 1);
    },
    minSize: (surface) => minSizeOn(surface),
    dropBelow: (surface) => minSizeOn(surface),
    nudge: { near: NUDGE, far: NUDGE_FAR },
    snap: (surface, box, own, keepSize) =>
      keepSize
        ? snapWhole(box, surface, own)
        : trimToFree(snapEdges(box, surface, own), surface, own),
    // Regions of two pieces cannot overlap.
    accept: (surface, edited) => {
      const clash = firstClash(edited);
      notice = clash === -1 ? null : overlapNotice(clash, surface);
      return clash === -1;
    },
    changed: () => {
      notice = null;
      ed.commit();
    },
    scroller: () => body,
    snapshot: () =>
      Object.fromEntries(
        pieces.map((piece) => [piece.id, piece.zones.map((z) => ({ ...z }))]),
      ),
    restore: (snap) => {
      for (const piece of pieces) {
        const zones = snap[piece.id];
        if (zones) piece.zones = zones.map((z) => ({ ...z }));
      }
    },
  });
  $effect(() => ed.listen());
  // Adding or removing a piece starts the history again: a new piece can
  // take a removed piece's id.
  const pieceIds = $derived(pieces.map((piece) => piece.id).join("\n"));
  $effect(() => {
    void pieceIds;
    untrack(() => ed.resetHistory());
  });
  // A change of the regions made outside the editor (the pieces form) is an
  // undo step too.
  $effect(() => {
    if (ed.dragging) return;
    JSON.stringify(pieces.map((piece) => piece.zones));
    untrack(() => ed.commit());
  });

  // A region's piece and index.
  const locate = (zone: PieceZone) => {
    const piece = pieces.findIndex((pc) => pc.zones.includes(zone));
    return piece < 0
      ? null
      : { piece, zone: pieces[piece].zones.indexOf(zone) };
  };
  // The selected region by piece and index, and the group's regions with
  // theirs; empty without a group.
  const selectedZone = $derived(ed.selected ? locate(ed.selected.item) : null);
  const members = $derived(
    ed.group.flatMap((zone) => {
      const at = locate(zone);
      return at ? [{ zone, p: at.piece, z: at.zone }] : [];
    }),
  );
  const inSelection = (p: number, z: number) =>
    ed.inSelection(pieces[p].zones[z]);
  // The first piece another piece's region of `zones` overlaps; -1 for none.
  const firstClash = (zones: PieceZone[]) => {
    for (const zone of zones) {
      const clash = overlappingPiece(pieces, locate(zone)?.piece ?? -1, zone);
      if (clash !== -1) return clash;
    }
    return -1;
  };
  // What the last edit did or refused to do, shown until the next one.
  let notice = $state<string | null>(null);

  /** Regions on one page, with the piece each belongs to. */
  const zonesOn = (surface: number) =>
    pieces.flatMap((piece, p) =>
      piece.zones
        .map((zone, z) => ({ zone, p, z }))
        .filter(({ zone }) => zone.surface === surface),
    );

  // The selected region on a surface, without a group of several.
  const selectedOn = (surface: number) =>
    members.length
      ? undefined
      : zonesOn(surface).find(
          ({ p, z }) => selectedZone?.piece === p && selectedZone?.zone === z,
        );

  // A region's label pill and the place of its delete button inside its
  // top-right corner (below the pill where the region is too narrow for
  // both), in page pixels, at `scale` screen pixels per page pixel.
  function pillOf(zone: Box, label: string, scale: number, svgW: number) {
    const rx = 6 / scale;
    const fs = Math.min(13, Math.max(9, svgW / 30)) / scale;
    const zw = Math.max(0, zone.lrx - zone.ulx);
    const pillW = Math.min(
      label.length * fs * 0.6 + fs,
      Math.max(0, zw - 2 * rx),
    );
    const btnX = Math.max(zone.ulx + 4 / scale, zone.lrx - 31 / scale);
    const below = btnX < zone.ulx + rx + pillW + 6 / scale;
    const btnY = below
      ? zone.uly + rx + fs * 1.5 + 6 / scale
      : zone.uly + 7 / scale;
    return { fs, pillW, btnX, btnY };
  }

  // The smallest region worth keeping, and the minimum a resize may shrink to,
  // as a fraction of the page so it holds at any image size.
  const minSizeOn = (surface: number) =>
    Math.max(pages[surface]?.width ?? 0, 1) * 0.02;

  // An edge within a few screen pixels of another region's edge snaps to it,
  // so regions sit exactly side by side instead of overlapping by a stray
  // pixel, which would reject the region. `own` are the regions being edited.
  function snapEdges(box: Box, surface: number, own: PieceZone[]): Box {
    const page = pages[surface];
    if (!page) return box;
    const tolerance = 6 * (page.width / (svgWidths[surface] || 400));
    const xs: number[] = [];
    const ys: number[] = [];
    for (const { zone: o } of zonesOn(surface)) {
      if (own.includes(o)) continue;
      xs.push(o.ulx, o.lrx);
      ys.push(o.uly, o.lry);
    }
    const snap = (v: number, edges: number[]) => {
      let best = v;
      let dist = tolerance;
      for (const edge of edges) {
        const d = Math.abs(edge - v);
        if (d < dist) {
          dist = d;
          best = edge;
        }
      }
      return best;
    };
    return {
      ulx: snap(box.ulx, xs),
      uly: snap(box.uly, ys),
      lrx: snap(box.lrx, xs),
      lry: snap(box.lry, ys),
    };
  }

  // A drawn or resized region that reaches into another piece's region is
  // cut back to that region's edge, on the side that keeps the most of it.
  // A box that would be left without area is returned as it is.
  function trimToFree(box: Box, surface: number, own: PieceZone[]): Box {
    const owner = own.length
      ? (locate(own[0])?.piece ?? selectedPiece)
      : selectedPiece;
    let out = box;
    for (const { zone: o, p } of zonesOn(surface)) {
      if (p === owner || own.includes(o)) continue;
      if (
        !(
          out.ulx < o.lrx &&
          o.ulx < out.lrx &&
          out.uly < o.lry &&
          o.uly < out.lry
        )
      )
        continue;
      const cuts: Box[] = [
        { ...out, lrx: o.ulx },
        { ...out, ulx: o.lrx },
        { ...out, lry: o.uly },
        { ...out, uly: o.lry },
      ];
      const area = (b: Box) =>
        Math.max(0, b.lrx - b.ulx) * Math.max(0, b.lry - b.uly);
      const best = cuts.reduce((a, b) => (area(b) > area(a) ? b : a));
      if (area(best) <= 0) return box;
      out = best;
    }
    return out;
  }

  // Snapping shifts a moved region or group, keeping its size: whichever
  // edge of `box` snaps decides the shift.
  function snapWhole(box: Box, surface: number, own: PieceZone[]): Box {
    const to = snapEdges(box, surface, own);
    const dx = to.ulx !== box.ulx ? to.ulx - box.ulx : to.lrx - box.lrx;
    const dy = to.uly !== box.uly ? to.uly - box.uly : to.lry - box.lry;
    return {
      ulx: box.ulx + dx,
      uly: box.uly + dy,
      lrx: box.lrx + dx,
      lry: box.lry + dy,
    };
  }

  // Whether the selected piece's only region on a page is the whole page,
  // with no other piece on it.
  const hasWholePage = (surface: number): boolean => {
    const page = pages[surface];
    const on = pieces.flatMap((piece, p) =>
      piece.zones
        .filter((zone) => zone.surface === surface)
        .map((zone) => ({ p, zone })),
    );
    return (
      on.length === 1 &&
      on[0].p === selectedPiece &&
      on[0].zone.ulx <= 0 &&
      on[0].zone.uly <= 0 &&
      on[0].zone.lrx >= page.width &&
      on[0].zone.lry >= page.height
    );
  };

  // Give the whole of a page to the selected piece: one region takes the place
  // of the regions it has there. A page with regions of another piece stays as
  // it is, as with "Assign all pages".
  function giveWholePage(surface: number) {
    notice = blockedNote(
      coverPages(pieces, selectedPiece, [surface], pages),
      nameOf,
      labelFor(selectedPiece),
    );
    if (notice) return;
    ed.clear();
    ed.commit();
  }

  const overlapNotice = (clash: number, surface: number) =>
    `Regions cannot overlap: ${labelFor(clash)} already covers part of that area on page ${surface + 1}.`;

  const labelFor = (p: number) => nameOf(pieces[p]);

  // Where the pages share the card behind a tab, picking a piece brings its
  // first page into view, so the Pages tab opens where that piece is.
  let body = $state<HTMLDivElement>();
  $effect(() => {
    const piece = selectedPiece;
    untrack(() => {
      const zones = pieces[piece]?.zones ?? [];
      if (wizardLayout.materialMode !== "switch" || !zones.length) return;
      const svg = svgEls[Math.min(...zones.map((z) => z.surface))];
      if (!body || !svg) return;
      body.scrollTop +=
        svg.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
    });
  });
</script>

<svelte:window
  onkeydown={(e) => {
    if (ed.keydown(e)) return;
    // Delete or Backspace removes the selected regions while the focus is in
    // the pages' pane or on nothing; a focused region takes the key itself.
    const target = e.target as Element;
    if (
      (e.key === "Delete" || e.key === "Backspace") &&
      !target.closest("input, textarea, select, [contenteditable], .zone") &&
      (target === document.body || body?.parentElement?.contains(target)) &&
      (selectedZone || members.length)
    ) {
      e.preventDefault();
      ed.deleteSelection();
      return;
    }
    if (e.key !== "Escape") return;
    if (
      !(e.target as Element).closest(
        "input, textarea, select, [contenteditable]",
      )
    )
      ed.select(0, null);
  }}
/>

<div class="material-card">
  <ViewerToolbar class={wizardLayout.coarse ? "touch" : ""}>
    <span class="undoredo">
      <button
        type="button"
        class="tbtn tbtn-icon"
        onclick={() => ed.undo()}
        disabled={!ed.canUndo}
        aria-label="Undo"
        title="Undo the last change (Ctrl/Cmd+Z)"><Icon name="undo" /></button
      >
      <button
        type="button"
        class="tbtn tbtn-icon"
        onclick={() => ed.redo()}
        disabled={!ed.canRedo}
        aria-label="Redo"
        title="Redo (Ctrl/Cmd+Shift+Z)"><Icon name="redo" /></button
      >
    </span>
    {#if wizardLayout.coarse}
      <label
        class="pchip"
        style="--piece: {pieceColour(selectedPiece)}"
        title={selectBlocked}
      >
        <span class="swatch"></span>
        <span class="pchip-name">{labelFor(selectedPiece)}</span>
        <Icon name="chevron-down" size={12} />
        <select
          aria-label="Piece to draw for"
          value={selectedPiece}
          disabled={selectBlocked !== undefined}
          onchange={(e) =>
            onselect?.(Number((e.currentTarget as HTMLSelectElement).value))}
        >
          {#each pieces as _, p (pieces[p].id)}
            <option value={p}>{labelFor(p)}</option>
          {/each}
        </select>
      </label>
      <BoxModeToggles editor={ed} noun="region" class="mode" />
    {:else}
      <span
        class="drag-hint"
        title={`Drag on a page, or click two corners, to give a region to ${labelFor(selectedPiece)}. ${/Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl+"}drag a region to copy it. Shift+click a region to add it to the selection, or Shift+drag to select every region the rectangle touches; the selected regions move and copy together.`}
      >
        Drag on a page, or click two corners, to give a region to
        <span class="piecedot" style="--zone: {pieceColour(selectedPiece)}"
        ></span>
        <strong>{labelFor(selectedPiece)}</strong>
      </span>
    {/if}
    {#snippet end()}
      <span class="per-row-ctl"><PagesPerRow bind:value={perRow} /></span>
      <ZoomLevel bind:value={zoom} bind:fit {fitPage} />
    {/snippet}
  </ViewerToolbar>

  {#if notice}
    <p class="msg-warn zonenote" role="status">{notice}</p>
  {/if}
  <span class="vh" role="status"
    >{ed.armed
      ? `The corner is picked up. ${wizardLayout.coarse ? "Tap" : "Click"} where it should go.`
      : ed.corner
        ? `First corner set on page ${ed.corner.p + 1}. Click the opposite corner to give the region to ${labelFor(ed.corner.scope as number)}.`
        : ed.drawHint
          ? "Turn on Draw, or tap the region twice, to select it."
          : ""}</span
  >

  <div
    class="material-body"
    class:drawing={ed.drawMode}
    bind:this={body}
    bind:clientWidth={bodyW}
    bind:clientHeight={bodyH}
    {@attach zoomGestures({
      get: () => zoom,
      set: (z) => {
        zoom = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)));
        fit = null;
      },
      follow: true,
      onpinchend: () => (fit = nearFit(zoom, fitPage)),
      onpinchstart: () => ed.hold(),
    })}
  >
    <div class="material-grid" style="--per-row: {perRow}; width: {zoom}%">
      {#each pages as page, i (page.url)}
        {@const scale = (svgWidths[i] || 400) / page.width}
        {@const rx = 6 / scale}
        <figure>
          <figcaption class="page-label">Page {i + 1} · Facsimile</figcaption>
          {#if failed[i]}
            <p class="msg-error-inline">Page {i + 1} could not be displayed.</p>
          {/if}
          <div
            class="pagebox"
            onpointerdowncapture={(e) => ed.placeArmed(e, i)}
          >
            <svg
              bind:this={svgEls[i]}
              bind:clientWidth={svgWidths[i]}
              viewBox={`0 0 ${page.width} ${page.height}`}
              style="aspect-ratio: {page.width} / {page.height}"
              role="application"
              aria-label={`Page ${i + 1}: piece regions`}
              onpointerdown={(e) => ed.pageDown(e, i)}
            >
              <image
                href={page.url}
                width={page.width}
                height={page.height}
                style="clip-path: inset(0 round {rx}px)"
                onerror={() => (failed[i] = true)}
              />
              {#each zonesOn(i) as { zone, p, z } (`${p}:${z}`)}
                {@const label = labelFor(p)}
                {@const { fs, pillW } = pillOf(
                  zone,
                  label,
                  scale,
                  svgWidths[i] || 400,
                )}
                <rect
                  class="zone"
                  class:selected={inSelection(p, z)}
                  style="--piece: {pieceColour(p)}"
                  vector-effect="non-scaling-stroke"
                  role="button"
                  tabindex={0}
                  aria-label={`${label}: region on page ${i + 1}`}
                  x={zone.ulx}
                  y={zone.uly}
                  width={Math.max(0, zone.lrx - zone.ulx)}
                  height={Math.max(0, zone.lry - zone.uly)}
                  {rx}
                  onpointerdown={(e) => ed.boxDown(e, i, zone)}
                  onkeydown={(e) => {
                    // The element stays for another region once this one is
                    // removed, so it gives up the focus.
                    const removes = e.key === "Delete" || e.key === "Backspace";
                    if (ed.boxKeydown(e, i, zone) && removes)
                      e.currentTarget.blur();
                  }}
                />
                <clipPath id={`pillclip-${i}-${p}-${z}`}>
                  <rect
                    x={zone.ulx + rx}
                    y={zone.uly + rx}
                    width={pillW}
                    height={fs * 1.5}
                    rx={fs * 0.75}
                  />
                </clipPath>
                <rect
                  class="labelbg"
                  style="--piece: {pieceColour(p)}"
                  x={zone.ulx + rx}
                  y={zone.uly + rx}
                  width={pillW}
                  height={fs * 1.5}
                  rx={fs * 0.75}
                />
                <text
                  class="label"
                  clip-path={`url(#pillclip-${i}-${p}-${z})`}
                  x={zone.ulx + rx + fs * 0.5}
                  y={zone.uly + rx + fs * 1.1}
                  font-size={fs}
                >
                  {label}
                </text>
              {/each}
              {#if ed.marquee?.p === i && ed.marquee.moved}
                {@const marquee = ed.marquee}
                {@const m = drawnBox(
                  marquee.sx,
                  marquee.sy,
                  marquee.x,
                  marquee.y,
                  0,
                )}
                <rect
                  class="marquee"
                  vector-effect="non-scaling-stroke"
                  x={m.ulx}
                  y={m.uly}
                  width={m.lrx - m.ulx}
                  height={m.lry - m.uly}
                />
              {/if}
              {#if ed.corner?.p === i}
                {@const firstCorner = ed.corner}
                {@const r = 9 / scale}
                <path
                  class="corner"
                  style="--piece: {pieceColour(firstCorner.scope as number)}"
                  vector-effect="non-scaling-stroke"
                  d={`M${firstCorner.x - r} ${firstCorner.y}H${firstCorner.x + r}M${firstCorner.x} ${firstCorner.y - r}V${firstCorner.y + r}`}
                />
              {/if}
            </svg>
            {#if selectedOn(i)}
              {@const sel = selectedOn(i)!}
              {@const label = labelFor(sel.p)}
              {@const { btnX, btnY } = pillOf(
                sel.zone,
                label,
                scale,
                svgWidths[i] || 400,
              )}
              <BoxHandles
                editor={ed}
                p={i}
                item={sel.zone}
                box={sel.zone}
                {page}
                {scale}
                name={`${label} region`}
                color={pieceColour(sel.p)}
                touch={wizardLayout.coarse}
              >
                <button
                  type="button"
                  class="delbtn"
                  data-control
                  style:left={`${(btnX - sel.zone.ulx) * scale}px`}
                  style:top={`${(btnY - sel.zone.uly) * scale}px`}
                  aria-label={`${label}: remove region`}
                  title="Remove this region"
                  onpointerdown={(e) => e.stopPropagation()}
                  onclick={() => ed.deleteSelection()}
                  ><Icon name="trash" size={14} /></button
                >
              </BoxHandles>
            {/if}
            {#if pieces[selectedPiece] && !hasWholePage(i)}
              <button
                type="button"
                class="wholebtn"
                data-control
                style="--piece: {pieceColour(selectedPiece)}"
                aria-label={`Give the whole of page ${i + 1} to ${labelFor(selectedPiece)}`}
                title={`Give the whole page to ${labelFor(selectedPiece)}`}
                onclick={() => giveWholePage(i)}
                ><Icon name="page-one" size={14} /></button
              >
            {/if}
          </div>
        </figure>
      {/each}
    </div>
  </div>
  <!-- A group's count and actions float over the pages' bottom edge, on an
       anchor that takes no height, so the pages do not shift when a group
       forms. -->
  {#if members.length}
    <div class="groupctl">
      <div class="groupbar">
        <span class="groupcount">{members.length} regions</span>
        <button
          type="button"
          class="btn btn-small"
          onclick={() => ed.select(0, null)}
          title="Deselect the regions"><Icon name="close" />Deselect</button
        >
        <button
          type="button"
          class="btn btn-small"
          onclick={() => ed.duplicate()}
          title={`Copy the ${members.length} regions below or beside them`}
          ><Icon name="copy" />Duplicate</button
        >
        <button
          type="button"
          class="btn btn-small btn-danger"
          onclick={() => ed.deleteSelection()}
          title={`Delete the ${members.length} regions`}
          ><Icon name="trash" />Delete</button
        >
      </div>
    </div>
  {/if}
</div>

<style>
  .undoredo {
    flex: none;
    display: flex;
    gap: 2px;
  }
  /* A Shift+drag's selection rectangle. */
  .marquee {
    fill: color-mix(in srgb, var(--ink) 6%, transparent);
    stroke: var(--ink-soft);
    stroke-width: 1.5px;
    stroke-dasharray: 5 4;
    pointer-events: none;
  }
  .groupctl {
    flex: none;
    position: relative;
    height: 0;
    z-index: 2;
  }
  .groupbar {
    position: absolute;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    box-sizing: border-box;
    max-width: calc(100% - 24px);
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 6px;
    padding: 6px 8px;
    background: var(--card);
    border-radius: var(--radius-card);
    box-shadow: var(--shadow-sm);
  }
  .groupcount {
    padding: 0 6px;
    font: 600 12.5px var(--font);
    white-space: nowrap;
  }
  /* The first corner of a region drawn by two clicks. */
  .corner {
    stroke: var(--piece);
    stroke-width: 2px;
    pointer-events: none;
  }
  /* Up to two lines in the toolbar; the title carries the whole text. */
  .drag-hint {
    min-width: 0;
    font-size: 12px;
    line-height: 1.35;
    color: var(--ink-soft);
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
  }
  .drag-hint .piecedot {
    display: inline-block;
    margin-inline: 2px 1px;
  }
  .drag-hint strong {
    color: var(--ink);
  }
  /* The piece picker: a chip over a transparent native select. */
  .pchip {
    position: relative;
    flex: 0 1 auto;
    min-width: 0;
    max-width: 170px;
    height: 32px;
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 0 12px;
    font: 600 12.5px var(--font);
    color: var(--ink);
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 8px;
  }
  .pchip .swatch {
    flex: none;
    width: 12px;
    height: 12px;
    border-radius: 3px;
    background: var(--piece);
  }
  .pchip-name {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pchip select {
    position: absolute;
    inset: -6px;
    width: calc(100% + 12px);
    opacity: 0;
    font-size: 16px;
  }
  @container material (max-width: 439px) {
    .per-row-ctl {
      display: none;
    }
  }
  /* Phone width: the picker, Draw and Select several fill the first row,
     so the picker shows the piece name; undo, redo and the zoom take the
     second. */
  @container material (max-width: 479px) {
    .material-card > :global(.vtoolbar.touch) {
      flex-wrap: wrap;
      row-gap: 6px;
      padding-block: 8px;
    }
    .material-card > :global(.vtoolbar.touch) :global(.pchip),
    .material-card > :global(.vtoolbar.touch) :global(.mode) {
      order: -1;
    }
    .pchip {
      flex: 1 1 calc(100% - 2 * 32px - 2 * 10px);
      max-width: none;
      gap: 5px;
      padding: 0 8px;
    }
  }
  /* Draw: fingers belong to the editor, two of them panning and zooming. */
  .material-body.drawing {
    touch-action: none;
  }
  .zonenote {
    margin: 0;
    padding: 6px 16px;
    border-bottom: 1px solid var(--line);
  }
  figure {
    position: relative;
    min-width: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  svg {
    display: block;
    /* The page takes its column's width; the inline aspect-ratio, which is the
       page image's own, then decides its height. */
    width: 100%;
    height: auto;
    box-sizing: border-box;
    /* Scanned pages keep their own light ground in either theme. */
    background: var(--facsimile-paper);
    border: 1px solid var(--line-input);
    box-shadow: var(--shadow-paper);
    /* Strokes are centred on their edge, so a region flush with the page
       boundary paints half its outline outside the viewBox; without this it
       is clipped and corners go missing. */
    overflow: visible;
  }
  .zone {
    fill: var(--piece);
    fill-opacity: var(--zone-fill-alpha);
    stroke: var(--piece);
    /* The markup sets vector-effect="non-scaling-stroke" (as an attribute —
       CSS support for it is inconsistent), so this width is screen pixels:
       the outline stays crisp at every zoom level. */
    stroke-width: 2;
    cursor: move;
  }
  .zone.selected {
    fill-opacity: calc(var(--zone-fill-alpha) * 1.6);
    stroke-width: 3.5;
  }
  @media (hover: hover) {
    .zone:hover {
      fill-opacity: calc(var(--zone-fill-alpha) * 1.6);
      stroke-width: 3.5;
    }
  }
  .zone:focus-visible {
    outline: none;
    stroke-dasharray: 8 4;
  }
  .labelbg {
    fill: var(--piece);
    pointer-events: none;
  }
  .label {
    fill: #fff;
    font-weight: 600;
    pointer-events: none;
  }
  /* The page and, over it, the selected region's handles (BoxHandles). */
  .pagebox {
    position: relative;
  }
  /* The selected region's delete button, inside its top-right corner, over
     the corner handle. */
  .delbtn {
    position: absolute;
    z-index: 1;
    box-sizing: border-box;
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    padding: 0;
    color: var(--danger);
    background: var(--card);
    border: 1px solid var(--line-input);
    border-radius: var(--radius-strip);
    pointer-events: auto;
    cursor: pointer;
  }
  .delbtn:focus-visible {
    outline: 2px solid var(--danger);
    outline-offset: 1px;
  }
  @media (hover: hover) {
    .delbtn:hover {
      border-color: var(--danger);
    }
  }
  /* Gives the whole page to the selected piece: inside the page's
     bottom-right corner, in the piece's colour. It lies over a selected
     region and its handles (BoxHandles, z-index 4). */
  .wholebtn {
    position: absolute;
    right: 8px;
    bottom: 8px;
    z-index: 5;
    box-sizing: border-box;
    width: 26px;
    height: 26px;
    display: grid;
    place-items: center;
    padding: 0;
    color: var(--piece);
    background: var(--card);
    border: 1px solid var(--line-input);
    border-radius: var(--radius-strip);
    cursor: pointer;
  }
  .wholebtn:focus-visible {
    outline: 2px solid var(--piece);
    outline-offset: 1px;
  }
  @media (hover: hover) {
    .wholebtn:hover {
      border-color: var(--piece);
    }
  }
</style>
