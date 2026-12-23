<!--
  A facsimile page in a scrolling view that opens framed on one region of it
  (`frame`, in the page image's pixels), fitted whole into the view below the
  zoom controls, with a second region (`mark`) outlined. Scrolling or a mouse
  drag pans; the − / + buttons, a pinch or Ctrl/Cmd + scroll zoom
  (zoomGestures); the fit button brings the frame back. While framed, the
  view keeps the frame fitted as it resizes; a new frame is fitted afresh.
  Once moved away, a zoom or a resize keeps the point at the view's centre in
  place. A host showing something other than its usual frame sets `away`:
  the fit button then calls `onfit`.
  Given `align`, the frame is not fitted but lined up: scaled so the image
  heights `uly` and `lry` meet the screen heights `top` and `bottom`, the
  frame's left edge at the view's left.
  Given `pin`, a region at the page's left edge, it stays at the view's left
  while framed, over the page, and the frame stands beside it.
-->
<script module lang="ts">
  export type Box = { ulx: number; uly: number; lrx: number; lry: number };

  /** Room left around the fitted frame, in CSS pixels. */
  const MARGIN = 6;
  /** The band at the view's top the zoom controls take; the fitted frame
      stays below it. */
  const BAND = 44;

  /** The share of the view's width that what stands before the marked region,
      or the pinned region, takes at most where the frame is wider than the
      view. */
  const LEAD_SHARE = 0.6;

  /** The room a fitted frame takes in a view of the given size, in CSS
      pixels from the view's top left: inside the margin, below the
      controls. */
  export function fitRoom(vw: number, vh: number) {
    return {
      left: MARGIN,
      top: BAND,
      width: Math.max(0, vw - 2 * MARGIN),
      height: Math.max(0, vh - BAND - MARGIN),
    };
  }

  /** CSS pixels per image pixel at which `frame` fits a view of the given
      size. */
  function fitScale(frame: Box, vw: number, vh: number): number {
    const room = fitRoom(vw, vh);
    const fw = Math.max(1, frame.lrx - frame.ulx);
    const fh = Math.max(1, frame.lry - frame.uly);
    return Math.min(room.width / fw, room.height / fh);
  }

  /** The height of the fitted frame's top edge in the view at scale `k`:
      centred in the room. */
  function fitTop(frame: Box, vh: number, k: number): number {
    const room = fitRoom(0, vh);
    const fh = Math.max(1, frame.lry - frame.uly);
    return room.top + Math.max(0, (room.height - fh * k) / 2);
  }
</script>

<script lang="ts">
  import { zoomGestures } from "$lib/zoom-gestures.ts";
  import FitIcon from "./FitIcon.svelte";
  import Icon from "./Icon.svelte";
  import Notice from "./Notice.svelte";
  import {
    ZOOM_MAX as ZOOM_MAX_PERCENT,
    ZOOM_MIN as ZOOM_MIN_PERCENT,
    stepZoom,
  } from "./ZoomLevel.svelte";

  let {
    url,
    width,
    height,
    frame,
    mark,
    label,
    fitLabel,
    away = false,
    onfit,
    align = null,
    pin = null,
  }: {
    /** The page image. */
    url: string;
    /** The page image's size in pixels, the unit of `frame` and `mark`. */
    width: number;
    height: number;
    frame: Box;
    mark?: Box;
    /** The view's accessible name. */
    label: string;
    /** The fit button's name and tooltip. */
    fitLabel: string;
    /** The host shows something other than its usual frame. */
    away?: boolean;
    /** The fit button was pressed. */
    onfit?: () => void;
    /** Image heights and the viewport y coordinates, in CSS pixels, they
        are lined up with while framed. */
    align?: { uly: number; lry: number; top: number; bottom: number } | null;
    /** The region that stays at the view's left: the page up to `lrx`, or
        only to `keep` where the view has no room for more. */
    pin?: { keep: number; lrx: number } | null;
  } = $props();

  // The zoom range and step are ZoomLevel's, relative to the fitted frame.
  const ZOOM_MIN = ZOOM_MIN_PERCENT / 100;
  const ZOOM_MAX = ZOOM_MAX_PERCENT / 100;

  let view = $state<HTMLDivElement>();
  let vw = $state(0);
  let vh = $state(0);
  // The zoom relative to the fitted frame; 1 is the frame fitted.
  let zoom = $state(1);
  let framed = $state(true);
  const fw = $derived(Math.max(1, frame.lrx - frame.ulx));
  // CSS pixels per image pixel. Fall back to fitting the frame when lining up
  // with the preview would shrink the facsimile below half its fitted size.
  const pinned = $derived(pin?.lrx ?? 0);
  const fitK = $derived(
    !vw || !vh ? 0 : fitScale({ ...frame, lrx: frame.lrx + pinned }, vw, vh),
  );
  const alignK = $derived(
    align && align.bottom > align.top && align.lry > align.uly
      ? (align.bottom - align.top) / (align.lry - align.uly)
      : 0,
  );
  const aligned = $derived(
    align && fitK > 0 && alignK >= fitK * 0.5 ? align : null,
  );
  const k = $derived(!vw || !vh ? 0 : (aligned ? alignK : fitK) * zoom);
  // Where the pinned region ends on the page, and its width in the view; of a
  // wider one its right end shows.
  const pinEnd = $derived(
    pin && k ? Math.max(pin.keep, Math.min(pinned, (vw * LEAD_SHARE) / k)) : 0,
  );
  const pinW = $derived(Math.min(pinEnd * k, vw * LEAD_SHARE));
  // The drawing holds a page's height of room above and below the page, so
  // any part of it can be scrolled to any height in the view; the room
  // scales with the page, which keeps a pinch on the point under it.
  const top = (y: number) => (y + height) * k;

  // Scrolls the frame into place: lined up with `aligned`, or centred below
  // the controls, at a page edge as near as the page allows.
  function centre() {
    if (!view || !k) return;
    if (aligned) {
      view.scrollLeft = pin
        ? frame.ulx * k - pinW
        : Math.max(
            frame.ulx * k - MARGIN,
            fw * k > vw && mark ? mark.ulx * k - vw * LEAD_SHARE : 0,
          );
      view.scrollTop =
        top(aligned.uly) - (aligned.top - view.getBoundingClientRect().top);
    } else {
      view.scrollLeft = (frame.ulx + fw / 2) * k - (vw + (pin ? pinW : 0)) / 2;
      view.scrollTop = top(frame.uly) - fitTop(frame, vh, k);
    }
    hold();
  }
  // The drawing point at the view's centre, in image pixels at the drawing's
  // scale 1, recorded on every scroll.
  let held: { x: number; y: number } | null = null;
  // The view's scrolled height, at which the pinned region is drawn.
  let scrolled = $state(0);
  function hold() {
    scrolled = view?.scrollTop ?? 0;
    if (view && k)
      held = {
        x: (view.scrollLeft + vw / 2) / k,
        y: (view.scrollTop + vh / 2) / k,
      };
  }
  let frameKey = "";
  $effect(() => {
    const key = `${url} ${frame.ulx} ${frame.uly} ${frame.lrx} ${frame.lry} ${pinned}`;
    if (key === frameKey) return;
    frameKey = key;
    zoom = 1;
    framed = true;
  });
  $effect(() => {
    void k;
    void vw;
    void vh;
    void frame;
    void align?.top;
    if (framed) centre();
    else if (held && view && k) {
      view.scrollLeft = held.x * k - vw / 2;
      view.scrollTop = held.y * k - vh / 2;
    }
  });
  // The viewer's own scrolling leaves the frame; the view's resizing and
  // the scroll positions it clamps do not.
  function leave() {
    if (framed) hold();
    framed = false;
  }
  function fit() {
    onfit?.();
    zoom = 1;
    framed = true;
    centre();
  }
  function zoomStep(dir: 1 | -1) {
    leave();
    zoom = stepZoom(zoom * 100, dir) / 100;
  }

  // A mouse drag pans; touch pans by the browser's own scrolling.
  let pan = $state<{ x: number; y: number; left: number; top: number } | null>(
    null,
  );
  function down(e: PointerEvent) {
    if (e.pointerType !== "mouse" || e.button !== 0 || !view) return;
    e.preventDefault();
    view.setPointerCapture(e.pointerId);
    pan = {
      x: e.clientX,
      y: e.clientY,
      left: view.scrollLeft,
      top: view.scrollTop,
    };
  }
  function move(e: PointerEvent) {
    if (!pan || !view || (e.clientX === pan.x && e.clientY === pan.y)) return;
    leave();
    view.scrollLeft = pan.left - (e.clientX - pan.x);
    view.scrollTop = pan.top - (e.clientY - pan.y);
  }
  const up = () => (pan = null);
  // The image address that failed to load, if the current one did.
  let failedUrl = $state<string | null>(null);
</script>

<div class="ffwrap">
  <div
    class="ffview"
    class:panning={pan !== null}
    role="img"
    aria-label={label}
    bind:this={view}
    bind:clientWidth={vw}
    bind:clientHeight={vh}
    onscroll={hold}
    onwheel={(e) => {
      if (!e.ctrlKey && !e.metaKey) leave();
    }}
    ontouchmove={leave}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    {@attach zoomGestures({
      get: () => zoom,
      set: (z) => {
        leave();
        zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
      },
      follow: true,
    })}
  >
    {#if failedUrl === url}
      <Notice
        tone="err"
        surface="inline"
        title="The facsimile could not be loaded"
      />
    {:else if k}
      <svg
        width={width * k}
        height={3 * height * k}
        viewBox={`0 ${-height} ${width} ${3 * height}`}
        aria-hidden="true"
      >
        <image href={url} {width} {height} onerror={() => (failedUrl = url)} />
        {#if mark}<rect
            class="ffmark"
            x={mark.ulx}
            y={mark.uly}
            width={mark.lrx - mark.ulx}
            height={mark.lry - mark.uly}
            vector-effect="non-scaling-stroke"
          />{/if}
      </svg>
    {/if}
  </div>
  {#if pin && framed && k && failedUrl !== url}
    <div class="ffpin" style:width="{pinW}px" aria-hidden="true">
      <svg
        width={width * k}
        height={3 * height * k}
        viewBox={`0 ${-height} ${width} ${3 * height}`}
        style:top="{-scrolled}px"
        style:left="{pinW - pinEnd * k}px"
      >
        <image href={url} {width} {height} />
      </svg>
    </div>
  {/if}
  <div class="fftools">
    <button
      type="button"
      class="tbtn tbtn-icon press"
      aria-label="Zoom out"
      title="Zoom out"
      disabled={zoom <= ZOOM_MIN}
      onclick={() => zoomStep(-1)}><Icon name="zoom-out" size={16} /></button
    >
    <button
      type="button"
      class="tbtn tbtn-icon press"
      aria-label="Zoom in"
      title="Zoom in"
      disabled={zoom >= ZOOM_MAX}
      onclick={() => zoomStep(1)}><Icon name="zoom-in" size={16} /></button
    >
    <button
      type="button"
      class="tbtn tbtn-icon press"
      class:on={framed && !away}
      aria-pressed={framed && !away}
      aria-label={fitLabel}
      title={fitLabel}
      onclick={fit}><FitIcon kind="page" /></button
    >
  </div>
</div>

<style>
  .ffwrap {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
  }
  /* A pinch zooms the page (zoomGestures), not the window. */
  .ffview {
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    touch-action: pan-x pan-y;
    cursor: grab;
    scrollbar-width: none;
  }
  .ffview::-webkit-scrollbar {
    display: none;
  }
  .ffview.panning {
    cursor: grabbing;
  }
  .ffview > svg {
    display: block;
  }
  /* The start of the system beside a later measure. */
  .ffpin {
    position: absolute;
    inset: 0 auto 0 0;
    overflow: hidden;
    border-right: 1.5px solid var(--line-input);
    background: var(--bg-inset);
    box-shadow: 4px 0 10px rgba(31, 36, 51, 0.16);
    pointer-events: none;
  }
  .ffpin > svg {
    position: absolute;
    display: block;
  }
  .ffmark {
    fill: none;
    stroke: var(--st-solid);
    stroke-width: 2;
  }
  /* The zoom controls in the view's top band. 32px buttons with a 44px
     press (.press). */
  .fftools {
    position: absolute;
    top: 6px;
    right: 6px;
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
    /* In a narrow pane the buttons take a second row. */
    max-width: calc(100% - 12px);
  }
  .fftools .tbtn-icon {
    box-sizing: border-box;
    min-width: 32px;
    min-height: 32px;
    justify-content: center;
    --btn-bg: var(--card);
    --btn-shadow: var(--shadow-sm);
  }
</style>
