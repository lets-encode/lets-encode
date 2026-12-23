<!--
  A facsimile page in a scrolling view at the scale its host gives, placed on one
  region of it (`frame`, in the page image's pixels), with a second region
  (`mark`) outlined. Scrolling or a mouse drag pans; a pinch or Ctrl/Cmd +
  scroll zooms (zoomGestures). While the viewer has not moved the page, the
  frame is centred, or with `flush` starts at the view's left edge; higher than
  the view it starts at the view's top. A page moved sideways or up and down
  keeps the point at the view's centre in place in that direction, and at
  another frame the height within it. `refit` counts up to bring the frame back.
  Given `pin`, a region at the page's left edge, it stays at the view's left
  until the page is moved sideways, over the page, and the frame stands beside
  it.
-->
<script module lang="ts">
  export type Box = { ulx: number; uly: number; lrx: number; lry: number };

  /** The share of the view's width that what stands before the marked region,
      or the pinned region, takes at most where the frame is wider than the
      view. */
  const LEAD_SHARE = 0.6;
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { fitRoom } from "$lib/setup/source-frame.ts";
  import { zoomGestures } from "$lib/zoom-gestures.ts";
  import Notice from "./Notice.svelte";

  let {
    url,
    width,
    height,
    frame,
    mark,
    label,
    scale: k,
    flush,
    refit,
    pin = null,
    zoom,
    view = $bindable(),
    pageTop = $bindable(),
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
    /** CSS pixels per image pixel; 0 while it is not known. */
    scale: number;
    flush: boolean;
    refit: number;
    /** The region that stays at the view's left: the page up to `lrx`, or
        only to `keep` where the view has no room for more. */
    pin?: { keep: number; lrx: number } | null;
    /** The zoom a gesture sets (zoomGestures). */
    zoom: { get: () => number; set: (zoom: number) => void };
    /** The scrolling element. */
    view: HTMLElement | null;
    /** The height of the page's top edge in the view, in CSS pixels. */
    pageTop: number;
  } = $props();

  let vw = $state(0);
  let vh = $state(0);
  const fw = $derived(Math.max(1, frame.lrx - frame.ulx));
  const pinned = $derived(pin?.lrx ?? 0);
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

  // Whether the frame has its own place, sideways and in height: until the
  // viewer scrolls the page away from where place() put it.
  let framedX = $state(true);
  let framedY = $state(true);
  let placed = { left: 0, top: 0 };
  // The page point at the view's centre, in image pixels.
  let held: { x: number; y: number } | null = null;
  // The view's scrolled height, at which the pinned region is drawn.
  let scrolled = $state(0);

  function place() {
    if (!view || !k) return;
    const room = fitRoom(vw, vh);
    const wide = (fw + pinned) * k > room.width;
    view.scrollLeft =
      !framedX && held
        ? held.x * k - vw / 2
        : pin
          ? flush || wide
            ? frame.ulx * k - pinW
            : (frame.ulx + fw / 2) * k - (vw + pinW) / 2
          : flush || wide
            ? Math.max(
                frame.ulx * k - room.left,
                wide && mark ? mark.ulx * k - vw * LEAD_SHARE : 0,
              )
            : (frame.ulx + fw / 2) * k - vw / 2;
    view.scrollTop =
      !framedY && held
        ? top(held.y) - vh / 2
        : top(frame.uly) -
          room.top -
          Math.max(0, (room.height - (frame.lry - frame.uly) * k) / 2);
    placed = { left: view.scrollLeft, top: view.scrollTop };
    hold();
  }
  function hold() {
    if (!view || !k) return;
    scrolled = view.scrollTop;
    pageTop = top(0) - scrolled;
    held = {
      x: (view.scrollLeft + vw / 2) / k,
      y: (view.scrollTop + vh / 2) / k - height,
    };
  }
  // Scrolled by the viewer or a pinch, not by place().
  function moved() {
    if (!view) return;
    if (Math.abs(view.scrollLeft - placed.left) > 4) framedX = false;
    if (Math.abs(view.scrollTop - placed.top) > 1) framedY = false;
    hold();
  }

  let last: { key: string; frame: Box } | null = null;
  let refitted = 0;
  $effect(() => {
    void [k, vw, vh, flush, pinned, mark, frame.lry];
    // The frame's lower edge may follow the preview: no other frame.
    const key = `${url} ${frame.ulx} ${frame.uly} ${frame.lrx} ${pinned}`;
    const again = refit !== refitted;
    refitted = refit;
    untrack(() => {
      if (again) framedX = framedY = true;
      else if (last && last.key !== key) {
        framedX = true;
        if ((frame.lry - frame.uly) * k <= fitRoom(vw, vh).height)
          framedY = true;
        else if (held)
          held.y = Math.min(
            frame.lry,
            Math.max(frame.uly, held.y + frame.uly - last.frame.uly),
          );
      }
      last = { key, frame };
      place();
    });
  });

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
    if (!pan || !view) return;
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
    onscroll={moved}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    {@attach zoomGestures({
      get: () => zoom.get(),
      set: (z) => zoom.set(z),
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
  {#if pin && framedX && k && failedUrl !== url}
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
</style>
