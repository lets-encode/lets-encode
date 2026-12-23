<!--
  How a score viewer groups its pages: one page or two side by side, and for
  two whether page 1 is a right-hand page, so a spread pairs 2–3, 4–5, … the
  way the score opens. In a toolbar (`icons`) the buttons show their icon alone;
  the last one, which only two pages need, stands after `children`, so that it
  moves none of them.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "./Icon.svelte";

  let {
    view,
    firstOnRight,
    onview,
    onfirstonright,
    icons = false,
    children,
  }: {
    view: "single" | "double";
    firstOnRight: boolean;
    onview: (view: "single" | "double") => void;
    onfirstonright: (on: boolean) => void;
    /** The buttons show their icon without its label. */
    icons?: boolean;
    /** The viewer's own options before "Page 1 right". */
    children?: Snippet;
  } = $props();
</script>

<div class="seg" title="How many pages are shown side by side">
  {#each [{ id: "single", icon: "page-one", label: "1 page", title: "Show one page per row" }, { id: "double", icon: "page-two", label: "2 pages", title: "Show two pages side by side" }] as const as option (option.id)}
    <button
      type="button"
      class:on={view === option.id}
      aria-pressed={view === option.id}
      onclick={() => onview(option.id)}
      aria-label={icons ? option.label : undefined}
      title={icons ? option.title : undefined}
      ><Icon name={option.icon} />{#if !icons}<span>{option.label}</span
        >{/if}</button
    >
  {/each}
</div>
{@render children?.()}
{#if view === "double"}
  <button
    type="button"
    class="tbtn"
    class:tbtn-icon={icons}
    class:on={firstOnRight}
    aria-pressed={firstOnRight}
    onclick={() => onfirstonright(!firstOnRight)}
    aria-label={icons ? "Page 1 right" : undefined}
    title="Whether page 1 is a right-hand page, so a spread pairs 2–3, 4–5, … the way the score opens"
    >{#if icons}<Icon name="page-right" />{:else}Page 1 right{/if}</button
  >
{/if}
