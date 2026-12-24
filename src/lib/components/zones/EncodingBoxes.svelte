<!--
  The measure boxes the piece's uploaded encoding holds, in the measure
  correction's side panel: how many there are, whether they are drawn dashed
  on the pages, the page the first of them belongs to where their images'
  addresses do not say it, and taking them over in
  place of the pages' own, for every page or for those in view. Nothing without
  boxes, or once every page has them.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import { keepFocus } from "$lib/keep-focus.ts";
  import type { PageView } from "$lib/zones/page-view.svelte.ts";
  import { pagesWord } from "$lib/zones/submission.ts";
  import type { ZoneEditor, ZonePages } from "$lib/zones/zone-pages.svelte.ts";

  let {
    editor,
    model,
    view,
  }: { editor: ZoneEditor; model: ZonePages; view: PageView } = $props();

  const placed = $derived(model.encodingPlaced);
  const open = $derived(model.encodingOpen);
  // No box has a place yet: the person names the first page.
  const unknown = $derived(!!placed?.boxes.every((list) => !list.length));
  const count = $derived(open.reduce((n, p) => n + placed!.boxes[p].length, 0));
  const pagesOf = (n: number) => `${n} page${n === 1 ? "" : "s"}`;
  const text = $derived.by(() => {
    if (!placed) return "";
    if (unknown)
      return "The uploaded encoding has measure boxes. To see them, choose the page its first boxes belong to.";
    const left = placed.unplaced
      ? ` ${pagesOf(placed.unplaced)} of the encoding with boxes ${placed.unplaced === 1 ? "has" : "have"} no place here.`
      : "";
    return `In the uploaded encoding: ${count} measure box${count === 1 ? "" : "es"} on ${pagesOf(open.length)}${model.encodingShown ? ", drawn dashed" : ""}.${left}`;
  });
  const inView = $derived(view.shownPages.filter((p) => open.includes(p)));

  const take = (list: number[]) =>
    keepFocus(
      () => {
        editor.clear();
        model.takeEncodingBoxes(list);
      },
      () =>
        document.querySelector<SVGElement>('.desk [data-box][tabindex="0"]'),
    );
</script>

{#if placed && (open.length || unknown)}
  <div class="encboxes">
    <div class="line">
      <span>{text}</span>
      {#if open.length}
        <button
          type="button"
          class="tbtn tbtn-icon"
          class:on={model.encodingShown}
          aria-pressed={model.encodingShown}
          aria-label="Show the encoding's boxes"
          title="Show or hide the encoding's boxes on the pages"
          onclick={() => (model.encodingShown = !model.encodingShown)}
          ><Icon name="eye" size={16} /></button
        >
      {/if}
    </div>
    {#if model.pages.length > 1 && !placed.byAddress}
      <label class="line"
        >Its first page with boxes
        <select
          class="ctl"
          value={placed.first === null ? "" : String(placed.first)}
          onchange={(e) =>
            (model.encodingFirst = Number(e.currentTarget.value))}
          title="The page the encoding's first page with boxes shows. Its other pages follow in order on the pages with measures."
        >
          {#if placed.first === null}<option value="" disabled>Choose …</option
            >{/if}
          {#each model.pages as _, p (p)}
            <option value={String(p)}>Page {p + 1}</option>
          {/each}
        </select></label
      >
    {/if}
    {#if open.length}
      <div class="line">
        <button
          type="button"
          class="btn btn-small"
          onclick={() => take(open)}
          title="Put the encoding's boxes in place of the measure boxes on {pagesOf(
            open.length,
          )}. Corrections, numbers and marks set on the boxes there go; undo brings them back."
          >{open.length > 1 ? "Use all boxes" : "Use the boxes"}</button
        >
        {#if open.length > 1 && inView.length}
          <button
            type="button"
            class="btn btn-small"
            onclick={() => take(inView)}
            title="Put the encoding's boxes in place of the measure boxes on {pagesWord(
              inView,
            )} only, as with all pages; undo brings them back."
            >Use the boxes of {pagesWord(inView)}</button
          >
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .encboxes {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 8px;
    padding: 8px 8px 8px 12px;
    border-radius: 10px;
    background: var(--st-tint);
    font-size: 12.5px;
    line-height: 1.35;
    font-variant-numeric: tabular-nums;
  }
  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .line > span {
    flex: 1;
    min-width: 0;
  }
  .line .tbtn {
    flex: none;
  }
</style>
