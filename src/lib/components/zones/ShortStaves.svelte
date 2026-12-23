<!--
  The staff layout's note on staff boxes that cover fewer measures than their
  system: which ones and the measures each covers, with a button that shows the
  box. The submission is not held for them. Nothing without such a box.
-->
<script lang="ts">
  import Notice from "$lib/components/Notice.svelte";
  import { shortStaves } from "$lib/omr-layout.ts";
  import type { PageView } from "$lib/zones/page-view.svelte.ts";
  import type { ZoneEditor, ZonePages } from "$lib/zones/zone-pages.svelte.ts";

  let {
    editor,
    model,
    view,
    canEdit,
  }: {
    editor: ZoneEditor;
    model: ZonePages;
    view: PageView;
    canEdit: boolean;
  } = $props();

  const short = $derived(
    model.pages.flatMap((pg, p) => {
      const range = ({ from, to }: { from: number; to: number }) =>
        to - from > 1
          ? `${pg.zones[from].label}–${pg.zones[to - 1].label}`
          : pg.zones[from].label;
      return shortStaves({
        zones: pg.zones,
        staves: pg.staves.map(({ box }) => box),
      }).map(({ staff, covers, system }) => ({
        p,
        staff,
        name: `Page ${p + 1}, staff ${staff + 1}`,
        text: `${covers.to - covers.from > 1 ? "measures" : "measure"} ${range(covers)} of ${range(system)}`,
      }));
    }),
  );

  function show(p: number, k: number) {
    const item = model.pages[p].staves[k];
    editor.select(p, item);
    view.revealBox(p, item.box);
  }
</script>

{#if short.length}
  <div class="short">
    <Notice
      tone="warn"
      live={false}
      title={short.length === 1
        ? "1 staff box covers only a part of its system"
        : `${short.length} staff boxes cover only a part of their systems`}
      detail={canEdit
        ? "Where the staff goes on, draw the box over the whole system. Measures outside the box are not transcribed."
        : "Measures outside the box are not transcribed."}
    >
      <ul>
        {#each short as s (`${s.p}-${s.staff}`)}
          <li>
            <span>{s.name}: <span class="range">{s.text}</span></span>
            <button
              type="button"
              class="btn btn-small"
              aria-label={`Show ${s.name.toLowerCase()}`}
              onclick={() => show(s.p, s.staff)}>Show</button
            >
          </li>
        {/each}
      </ul>
    </Notice>
  </div>
{/if}

<style>
  .short {
    margin-top: 8px;
  }
  ul {
    list-style: none;
    margin: 6px 0 0;
    padding: 0;
    max-height: 168px;
    overflow-y: auto;
  }
  li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 3px 0;
    font-variant-numeric: tabular-nums;
  }
  .range {
    display: inline-block;
  }
  li .btn {
    flex: none;
  }
</style>
