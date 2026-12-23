<!--
  The drag bar on the side panel's edge: on its left edge beside the content,
  dragging left widens the panel; on its top edge when docked below the
  content, dragging moves the panel's top with the pointer and the host
  settles it on release; a tap asks for the other height. A drag towards a
  height the panel does not have follows the pointer only STRETCH pixels.
  Focused, the arrow keys move it in 24px steps beside the content and one
  height step docked. Size changes
  are applied once per animation frame. The width is clamped to the viewport
  and persisted per browser when the drag or key press ends (side-panels.ts).
-->
<script lang="ts">
  import {
    PANEL_MIN,
    clampPanelHeight,
    clampPanelWidth,
    writeSidePanel,
    type SidePanelState,
  } from "$lib/side-panels.ts";

  let {
    label,
    panel = $bindable(),
    min = PANEL_MIN,
    docked = false,
    drag = $bindable(null),
    dockLevel = 0,
    dockMin = 0,
    dockLevels = 0,
    dockText = "",
    dockUp = true,
    dockDown = true,
    barBelow = false,
    ondockend,
    ondockstep,
    ondocktap,
  }: {
    /** The separator's accessible name. */
    label: string;
    panel: SidePanelState;
    /** The narrowest width a drag beside the content leaves the panel. */
    min?: number;
    /** The panel is docked below the content: the bar drags its height. */
    docked?: boolean;
    /** Docked: the panel's height in pixels while a drag is under way. */
    drag?: number | null;
    /** Docked: the panel's current height step, 0-based, the lowest step it
        can take, and the count of steps. */
    dockLevel?: number;
    dockMin?: number;
    dockLevels?: number;
    /** Docked: the current height step as read out. */
    dockText?: string;
    /** Docked: the panel has a taller (dockUp) or a shorter (dockDown)
        height to move to. */
    dockUp?: boolean;
    dockDown?: boolean;
    /** Docked: a toolbar follows directly below, so the press area extends
        over the content above instead of downwards. */
    barBelow?: boolean;
    /** Docked: the drag that started at startHeight ended at height. */
    ondockend?: (height: number, startHeight: number) => void;
    /** Docked: a key press asks for the next height up (1) or down (-1). */
    ondockstep?: (dir: 1 | -1) => void;
    /** Docked: the bar was tapped without dragging. */
    ondocktap?: () => void;
  } = $props();

  let resizing = $state(false);
  // The mode the drag started in, held if the window turns mid-drag.
  let dragDocked = false;
  // A press that stays within TAP_SLOP pixels is a tap, not a drag.
  const TAP_SLOP = 6;
  const STRETCH = 48;
  let moved = false;
  let start = 0;
  let startSize = 0;
  let next = 0;
  let frame = 0;

  function apply() {
    frame = 0;
    if (dragDocked) drag = next;
    else panel.width = next;
  }

  function begin(e: PointerEvent) {
    // Keeps the drag from starting a text selection in the panel.
    e.preventDefault();
    resizing = true;
    dragDocked = docked;
    moved = false;
    const target = e.currentTarget as HTMLElement;
    start = dragDocked ? e.clientY : e.clientX;
    // Docked, the drag starts from the rendered height, whatever the panel's
    // current height step.
    startSize = dragDocked
      ? (target.parentElement?.getBoundingClientRect().height ?? 0)
      : panel.width;
    next = startSize;
    target.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    if (!resizing) return;
    if (Math.abs((dragDocked ? e.clientY : e.clientX) - start) > TAP_SLOP)
      moved = true;
    if (!moved) return;
    let delta = start - (dragDocked ? e.clientY : e.clientX);
    if (dragDocked && !dockUp) delta = Math.min(delta, STRETCH);
    if (dragDocked && !dockDown) delta = Math.max(delta, -STRETCH);
    next = dragDocked
      ? clampPanelHeight(startSize + delta, window.innerHeight)
      : clampPanelWidth(startSize + delta, window.innerWidth, min);
    if (!frame) frame = requestAnimationFrame(apply);
  }
  function end() {
    if (!resizing) return;
    resizing = false;
    cancelAnimationFrame(frame);
    frame = 0;
    if (dragDocked) {
      if (moved) ondockend?.(next, startSize);
      else ondocktap?.();
    } else if (moved) {
      panel.width = next;
      writeSidePanel({ ...panel });
    }
    drag = null;
  }
  // A cancelled press (the browser took the pointer over) neither toggles
  // nor resizes: the panel goes back to where it was.
  function cancel() {
    if (!resizing) return;
    resizing = false;
    cancelAnimationFrame(frame);
    frame = 0;
    if (!dragDocked) panel.width = startSize;
    drag = null;
  }
  // The keyboard path: towards the content grows the panel.
  const STEP = 24;
  function key(e: KeyboardEvent) {
    if (docked) {
      const dir = ({ ArrowUp: 1, ArrowDown: -1 } as const)[
        e.key as "ArrowUp" | "ArrowDown"
      ];
      if (dir === undefined) return;
      e.preventDefault();
      ondockstep?.(dir);
      return;
    }
    const delta = ({ ArrowLeft: STEP, ArrowRight: -STEP } as const)[
      e.key as "ArrowLeft" | "ArrowRight"
    ];
    if (delta === undefined) return;
    e.preventDefault();
    panel.width = clampPanelWidth(panel.width + delta, window.innerWidth, min);
    writeSidePanel({ ...panel });
  }
</script>

<!-- A focusable separator is the ARIA window-splitter pattern, an
     interactive widget; the lint counts every separator as static. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class="handle"
  class:docked
  class:up={barBelow}
  class:active={resizing}
  role="separator"
  tabindex="0"
  aria-orientation={docked ? "horizontal" : "vertical"}
  aria-label={label}
  aria-valuenow={docked ? dockLevel : panel.width}
  aria-valuemin={docked ? dockMin : min}
  aria-valuemax={docked
    ? dockLevels - 1
    : clampPanelWidth(Infinity, window.innerWidth, min)}
  aria-valuetext={docked ? dockText : `${panel.width} pixels`}
  onkeydown={key}
  onpointerdown={begin}
  onpointermove={move}
  onpointerup={end}
  onpointercancel={cancel}
></div>

<style>
  /* The host row's gap spaces the bar from the content; the right margin
     mirrors it towards the panel. The transparent border widens the hit
     area to 24px around the 6px bar. */
  .handle {
    flex: none;
    align-self: stretch;
    margin: 12px 5px 12px -9px;
    width: 6px;
    border: 9px solid transparent;
    background-clip: padding-box;
    border-radius: 12px;
    background-color: var(--line-input);
    cursor: col-resize;
    touch-action: none;
    position: relative;
  }
  /* Docked: a grip centred on the panel's top edge; its ::after extends the
     hit area to 44px tall, downwards over the panel's heading, whose buttons
     are positioned and so stay above it. */
  .handle.docked {
    align-self: center;
    margin: 0;
    width: 120px;
    height: 16px;
    border: none;
    background: none;
    opacity: 1;
    cursor: row-resize;
  }
  .handle.active {
    background-color: var(--accent);
    opacity: 0.8;
  }
  @media (hover: hover) {
    .handle:hover {
      background-color: var(--accent);
      opacity: 0.8;
    }
    .handle.docked:hover::before {
      background: var(--grip-on, var(--accent));
    }
  }
  .handle.docked:hover,
  .handle.docked.active {
    background: none;
  }
  .handle:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .handle.docked:focus-visible {
    outline-color: var(--grip-on, var(--accent));
  }
  /* The embossed double line marking the bar as draggable. */
  .handle::before,
  .handle::after {
    content: "";
    position: absolute;
    top: 50%;
    width: 1px;
    height: 26px;
    transform: translateY(-50%);
    border-radius: 1px;
    background: var(--card);
  }
  .handle::before {
    left: 1.5px;
  }
  .handle::after {
    right: 1.5px;
  }
  .handle.docked::before {
    left: 50%;
    width: 40px;
    height: 5px;
    transform: translate(-50%, -50%);
    border-radius: 3px;
    background: var(--grip, var(--line-input));
  }
  .handle.docked::after {
    inset: 0 -40px -28px;
    width: auto;
    height: auto;
    transform: none;
    background: none;
  }
  .handle.docked.up::after {
    inset: -24px -40px -4px;
  }
  .handle.docked.active::before {
    background: var(--grip-on, var(--accent));
  }
</style>
