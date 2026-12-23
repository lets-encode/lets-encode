<!--
  A line of the score definition's panel that names the staves with a key or time
  signature of their own and unfolds the list of all staves, each with its
  number, instrument and the controls or values given for it.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "$lib/components/Icon.svelte";
  import type { StaffModel } from "$lib/mei-facsimile.ts";
  import { focusField } from "$lib/setup/preview-fields.ts";
  import type { SetupPreview } from "$lib/setup/setup-preview.svelte.ts";

  let {
    label,
    title,
    text,
    staves,
    listed = () => true,
    open,
    onfold,
    preview,
    note = () => "",
    values,
  }: {
    label: string;
    title: string;
    /** The staves that differ, by their numbers; '' for none. */
    text: string;
    staves: StaffModel[];
    /** Whether staff `i` (from 0) stands in the list. */
    listed?: (i: number) => boolean;
    open: boolean;
    onfold: () => void;
    /** The pointed staff, coloured in the preview. */
    preview: SetupPreview;
    /** A line below the instrument of staff `i`. */
    note?: (i: number) => string;
    /** The controls or values of staff `i`. */
    values: Snippet<[number]>;
  } = $props();

  let list = $state<HTMLElement>();
  /** Puts the cursor into the control with the class `control` of staff `i`. */
  export const focus = (i: number, control: "key" | "time") =>
    focusField(list?.querySelector(`[data-staff="${i}"] .${control}`));
</script>

<button
  type="button"
  class="fold press-docked"
  aria-expanded={open}
  onclick={onfold}
  {title}
  ><b>{label}</b><span>{text || "all as above"}</span><Icon
    name={open ? "chevron-down" : "chevron-right"}
  /></button
>
{#if open}
  <ol bind:this={list}>
    {#each staves as staff, i (i)}
      {#if listed(i)}
        {@const below = note(i)}
        <li
          class:pointed={preview.pointedStaff === i}
          data-staff={i}
          {...preview.pointAt(i)}
          {@attach preview.rowOf(i)}
        >
          <span class="setup-staffno">{i + 1}</span>
          <span class="staffname" class:unnamed={!staff.label}
            >{staff.label || "No instrument name"}{#if below}<small
                >{below}</small
              >{/if}</span
          >
          {@render values(i)}
        </li>
      {/if}
    {/each}
  </ol>
{/if}

<style>
  /* The line that opens the list. */
  .fold {
    position: relative;
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 32px;
    padding: 0;
    font: 12px var(--font);
    color: var(--ink);
    text-align: left;
    background: none;
    border: 0;
    border-radius: 8px;
    cursor: pointer;
  }
  .fold b {
    flex: none;
    font: 600 12.5px var(--font);
  }
  .fold span {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: right;
    color: var(--ink-soft);
  }
  .fold :global(svg) {
    flex: none;
    color: var(--ink-faint);
  }
  /* The staves, a line each: number, instrument, key and time signature. */
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 3px 6px;
    margin-inline: -6px;
    border-radius: 8px;
  }
  li.pointed {
    background: var(--bg-tint);
  }
  .staffname {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    line-height: 1.3;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .staffname.unnamed {
    color: var(--ink-faint);
  }
  .staffname small {
    display: block;
    font-size: 11.5px;
    color: var(--ink-soft);
  }
  li > :global(:is(.key, .time)) {
    flex: 0 0 68px;
    min-width: 0;
    font-size: 13px;
  }
  li > :global(.ctl:is(.key, .time)) {
    min-height: 32px;
  }
</style>
