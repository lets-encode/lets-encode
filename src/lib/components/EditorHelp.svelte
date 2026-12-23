<!--
  A page viewer's help, opened by its toolbar's ? button over the top of the
  pages: groups of short lines side by side, or below each other where they do
  not fit. Colour words stand in the colours they name.
-->
<script lang="ts">
  import Icon from "./Icon.svelte";
  import type { HelpGroup } from "$lib/zones/editor-help.ts";

  let {
    id,
    groups,
    onclose,
  }: {
    id: string;
    groups: HelpGroup[];
    onclose: () => void;
  } = $props();
</script>

<div {id} class="popover helppanel" role="region" aria-label="Editor help">
  <div class="groups">
    {#each groups as { title, lines } (title)}
      <section>
        <h2 class="selgroup">{title}</h2>
        <ul>
          {#each lines as line, i (i)}
            <li>
              {#each line as part, j (j)}{#if typeof part === "string"}{part}{:else}<b
                    class="tone-{part.tone}">{part.text}</b
                  >{/if}{/each}
            </li>
          {/each}
        </ul>
      </section>
    {/each}
  </div>
  <button
    type="button"
    class="btn btn-icon"
    aria-label="Close the editor help"
    onclick={onclose}><Icon name="close" /></button
  >
</div>

<style>
  /* Over the pages, so they keep their size and their fit. */
  .helppanel {
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    z-index: 5;
    max-height: calc(var(--desk-h, 70vh) - 16px);
    box-sizing: border-box;
    overflow: auto;
    display: flex;
    align-items: flex-start;
    gap: 12px;
    margin-top: 8px;
    padding: 12px 14px;
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--ink-soft);
  }
  .groups {
    flex: 1;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
    gap: 12px 24px;
  }
  h2 {
    margin: 0 0 4px;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  b {
    font-weight: 600;
  }
  .tone-staff {
    color: var(--ink-staff);
  }
  .tone-grand {
    color: var(--ink-grand);
  }
  .tone-measure {
    color: var(--ink-measure);
  }
  .tone-system {
    color: var(--ink-system);
  }
  .tone-overlap {
    color: var(--danger);
  }
  .tone-plain {
    color: var(--ink);
  }
</style>
