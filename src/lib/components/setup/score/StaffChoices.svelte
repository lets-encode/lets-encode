<!--
  What can be done with the staff whose number was clicked, or with those
  selected with it: joining, moving, adding, hiding in the view and removing.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import type { ScoreSurface } from "$lib/setup/score-surface.svelte.ts";
  import type { SetupModel } from "$lib/setup/setup-model.svelte.ts";
  import SymbolChoices from "./SymbolChoices.svelte";

  let {
    surface,
    model,
    encoded,
    onname,
    keys = true,
  }: {
    surface: ScoreSurface;
    model: SetupModel;
    /** The piece has an uploaded encoding. */
    encoded: boolean;
    /** Opens the staff's name; absent where it stands in the score. */
    onname?: () => void;
    /** The keys that move a staff are named. */
    keys?: boolean;
  } = $props();

  const places = $derived(surface.places);
  const first = $derived(places[0] ?? 0);
  const last = $derived(places.at(-1) ?? 0);
  const several = $derived(places.length > 1);
  const all = $derived(places.length >= model.staves.length);
  const shown = $derived(model.staves.length - model.hiddenStaves.length);
</script>

{#if several}
  <SymbolChoices
    problem={surface.joinProblem(first, last)}
    onchoose={(symbol) => surface.join(first, last, symbol)}
  />
{/if}
<div class="menu">
  {#if onname && !several}
    <button type="button" onclick={onname}
      ><Icon name="pencil" />Name and transposition</button
    >
  {/if}
  {#if surface.restaffable}
    {#if !several}
      <button
        type="button"
        disabled={first === 0}
        onclick={() => surface.moveStaff(first, -1)}
        ><Icon name="arrow-up" />Move up{#if keys}<span>Alt ↑</span
          >{/if}</button
      >
      <button
        type="button"
        disabled={first === model.staves.length - 1}
        onclick={() => surface.moveStaff(first, 1)}
        ><Icon name="arrow-down" />Move down{#if keys}<span>Alt ↓</span
          >{/if}</button
      >
      <button
        type="button"
        disabled={!surface.canAdd}
        onclick={() => surface.addStaff(first)}
        ><Icon name="plus" />Add staff above</button
      >
      <button
        type="button"
        disabled={!surface.canAdd}
        onclick={() => surface.addStaff(first + 1)}
        ><Icon name="plus" />Add staff below</button
      >
      <hr />
    {/if}
  {/if}
  <button
    type="button"
    disabled={shown <= places.length}
    title="In this view only. The score keeps the staff."
    onclick={() => surface.hideStaves(places)}
    ><Icon name="eye" />Hide {several ? "these staves" : "this staff"}</button
  >
  {#if surface.restaffable}
    <button
      type="button"
      class="danger"
      disabled={all}
      title={encoded
        ? "Leave out of the score. A staff of the encoding stays under Not used."
        : "Remove from the score. Undo brings it back."}
      onclick={() => surface.removeStaves(places)}
      ><Icon name="trash" />Remove</button
    >
  {/if}
</div>
{#if !surface.restaffable}
  <p class="hint">
    The staves come from the staff naming. They cannot be added or removed here.
  </p>
{/if}

<style>
  .menu {
    display: grid;
    gap: 2px;
    margin-inline: -6px;
  }
  .menu button {
    display: flex;
    align-items: center;
    gap: 9px;
    min-height: 32px;
    padding: 2px 8px;
    font: 13px var(--font);
    text-align: left;
    color: var(--ink);
    background: none;
    border: 0;
    border-radius: 8px;
    cursor: pointer;
  }
  @media (hover: hover) {
    .menu button:hover:not(:disabled) {
      background: var(--soft-hover);
    }
  }
  .menu button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .menu button.danger {
    color: var(--danger);
  }
  .menu span {
    margin-left: auto;
    font-size: 12px;
    color: var(--ink-soft);
  }
  hr {
    width: calc(100% - 16px);
    margin: 4px 8px;
    border: 0;
    border-top: 1px solid var(--line);
  }
</style>
