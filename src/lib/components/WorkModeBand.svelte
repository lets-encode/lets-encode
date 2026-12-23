<!--
  The first line of a task page's side panel: whether the viewer edits,
  reviews or only reads the task (work-mode.ts). Editing and reviewing stand
  in white on the stage's solid colour, reading on its wash. Docked as a sheet
  it takes one line where the text fits, in view while the sheet is closed.
-->
<script lang="ts">
  import type { WorkMode } from "$lib/work-mode.ts";
  import Icon from "./Icon.svelte";

  let {
    mode,
    docked = false,
    height = $bindable(0),
  }: {
    mode: WorkMode;
    /** The panel is docked below the content. */
    docked?: boolean;
    /** The band's height in pixels. */
    height?: number;
  } = $props();

  const ICONS = { edit: "pencil", review: "review", read: "eye" } as const;
</script>

<div
  class="workmode"
  class:docked
  class:reading={mode.kind === "read"}
  role="status"
  bind:offsetHeight={height}
>
  <Icon name={ICONS[mode.kind]} size={docked ? 16 : 18} />
  <span class="modetext">
    <strong>{mode.heading}</strong>
    {#if mode.detail}<span class="modedetail" class:lost={mode.lost}
        >{mode.detail}</span
      >{/if}
  </span>
</div>

<style>
  .workmode {
    position: sticky;
    top: 0;
    z-index: 3;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 16px;
    color: #fff;
    background: var(--st-solid);
  }
  .workmode.reading {
    color: var(--ink);
    background: var(--st-wash);
    border-bottom: 1px solid color-mix(in srgb, var(--st) 22%, transparent);
  }
  .workmode > :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .reading > :global(svg) {
    color: var(--st);
  }
  .modetext {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  strong {
    font-size: 17px;
    font-weight: 600;
    line-height: 1.3;
    overflow-wrap: anywhere;
  }
  .modedetail {
    font-size: 12.5px;
    line-height: 1.4;
    color: var(--ink-soft);
  }
  .modedetail.lost {
    color: var(--danger);
    font-weight: 600;
  }
  /* On a sheet one line under the grip, which the panel draws on the band's
     colour; a reason too long for the line stands below the heading. A press
     on it reaches the grip's press area behind it. */
  .workmode.docked {
    padding: 0 16px 7px;
    pointer-events: none;
  }
  .docked .modetext {
    flex-flow: row wrap;
    align-items: baseline;
    gap: 0 8px;
  }
  .docked strong {
    font-size: 15px;
  }
</style>
