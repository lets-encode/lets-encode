<!--
  The staves of a piece with an uploaded encoding in the closed sheet of a
  phone: the staff picked in the preview with the source of its music and, for
  the volunteer editing it, buttons that move, remove and edit it; without one
  the number of staves. The list is in the opened sheet.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import StaffEye from "./StaffEye.svelte";
  import type { EncodingStaves } from "$lib/setup/encoding-staves.svelte.ts";
  import type { SetupModel } from "$lib/setup/setup-model.svelte.ts";

  let {
    model,
    encoding,
    canEdit,
    tapWord,
    onlist,
    onedit,
  }: {
    model: SetupModel;
    encoding: EncodingStaves;
    canEdit: boolean;
    /** "Tap" on a touch screen, else "Click". */
    tapWord: string;
    /** Opens the sheet with the list. */
    onlist: () => void;
    /** Opens it at the picked staff. */
    onedit: (i: number) => void;
  } = $props();

  const i = $derived(encoding.picked);
  const staff = $derived(i === null ? null : (model.staves[i] ?? null));
  const count = $derived(model.staves.length);
</script>

<div class="pick on-tint">
  {#if staff && i !== null}
    <div class="pickrow">
      <span class="setup-staffno">{i + 1}</span>
      <span class="picktext"
        ><b class:unnamed={!staff.label}
          >{staff.label || "No instrument name"}</b
        ><small>{encoding.sourceText(staff)}</small></span
      >
      {#if !canEdit && encoding.moved.has(i)}<span class="chip">moved</span
        >{/if}
      <StaffEye {model} {i} small={false} />
      <button
        type="button"
        class="btn btn-icon"
        onclick={() => (encoding.picked = null)}
        aria-label="Deselect the staff"
        title="Deselect the staff"><Icon name="close" /></button
      >
    </div>
    {#if canEdit}
      <div class="pickrow">
        <button
          type="button"
          class="btn btn-icon"
          onclick={() => encoding.movePicked(-1)}
          disabled={i === 0}
          aria-label="Move up"
          title="Move up"><Icon name="arrow-up" /></button
        >
        <button
          type="button"
          class="btn btn-icon down"
          onclick={() => encoding.movePicked(1)}
          disabled={i === count - 1}
          aria-label="Move down"
          title="Move down"><Icon name="arrow-up" /></button
        >
        <button
          type="button"
          class="btn btn-danger"
          onclick={() => encoding.removePicked()}
          disabled={count <= 1}><Icon name="trash" />Remove</button
        >
        <button type="button" class="btn edit" onclick={() => onedit(i)}
          >Edit</button
        >
      </div>
    {/if}
  {:else}
    <div class="pickrow">
      <span class="picktext"
        ><b
          >{count}
          {count === 1 ? "staff" : "staves"}{encoding.unused.length
            ? ` · ${encoding.unused.length} not used`
            : ""}</b
        ><small
          >{tapWord} a staff {canEdit
            ? "to move or remove it"
            : "to see where it comes from"}</small
        ></span
      >
      <button type="button" class="btn" onclick={onlist}>List</button>
    </div>
  {/if}
</div>

<style>
  /* On the slate band, over the sheet's full width. */
  .pick {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin: -12px -16px;
    padding: 10px 16px;
    background: var(--bg-alt);
  }
  .pickrow {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
  }
  .picktext {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .picktext b {
    font-size: 14px;
    font-weight: 600;
    line-height: 1.3;
  }
  .picktext b.unnamed {
    font-weight: 400;
    color: var(--ink-soft);
  }
  .picktext small {
    font-size: 12px;
    line-height: 1.35;
    color: var(--ink-soft);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .down :global(svg) {
    transform: rotate(180deg);
  }
  .edit {
    margin-left: auto;
  }
</style>
