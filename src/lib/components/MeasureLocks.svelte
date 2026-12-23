<!--
  The locks of the anchored measures on a page, over its image or its drawing:
  each stands at a place given in percent of the page and keeps a readable size
  on the screen, a little smaller on a small page.
-->
<script lang="ts">
  import Icon from "./Icon.svelte";

  let {
    places,
    above = false,
  }: {
    places: { key: string | number; x: number; y: number }[];
    /** The locks stand on their place with their lower edge, not centred. */
    above?: boolean;
  } = $props();
</script>

{#if places.length}
  <div class="locks" class:above aria-hidden="true">
    {#each places as { key, x, y } (key)}
      <span class="lock" style={`left:${x}%;--y:${y}%`}
        ><Icon name="lock" size={24} /></span
      >
    {/each}
  </div>
{/if}

<style>
  /* Inside the page's 1px border. */
  .locks {
    position: absolute;
    inset: 1px;
    pointer-events: none;
    container-type: inline-size;
  }
  .lock {
    --size: clamp(8px, 2.2cqw, 16px);
    position: absolute;
    top: var(--y);
    display: flex;
    transform: translateY(-50%);
    border-radius: 3px;
    color: rgb(var(--paper-ink));
    background: rgba(var(--paper-label), 0.85);
  }
  .above .lock {
    /* Never past the page's top edge. */
    top: max(var(--y), var(--size));
    transform: translateY(-100%);
  }
  .lock :global(svg) {
    width: var(--size);
    height: var(--size);
  }
</style>
