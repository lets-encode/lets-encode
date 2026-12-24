<!--
  The reviews of a submitted task other than the viewer's own, for the
  campaign's owner: who holds or gave each. The verdict controls are in the
  task's own view (ReviewActions); the viewer's own review stands in the task
  box's status pill. Change requests are listed with the task's comments in the
  side panel.
-->
<script lang="ts">
  import type { LockRow } from "$lib/campaign-tables.ts";
  import { reviewExpiry } from "$lib/campaign-board.ts";
  import type { RecordRow } from "$lib/campaign-board.ts";
  import SlotMark, { slotLabel } from "./SlotMark.svelte";

  let {
    task,
    rows,
    numbered,
    locks = [],
  }: {
    task: string;
    rows: RecordRow[];
    /** The task takes several reviews: each row has its number. */
    numbered: boolean;
    /** The claim locks, for when a held slot's claim expires. */
    locks?: LockRow[];
  } = $props();
</script>

<div>
  {#each rows as r (r.sub + "/" + r.slot)}
    <div class="rrow">
      <SlotMark key={r.key} />
      <span class="rslot"
        >{numbered ? `Review ${r.slot + 1} · ` : ""}{slotLabel(r.key)}</span
      >
      {#if r.login}
        <span class="rwho"
          >{r.login} · {r.key === "review"
            ? reviewExpiry(locks, task, r.sub, r.userId)
            : r.elapsed}</span
        >
      {/if}
    </div>
  {/each}
</div>

<style>
  /* Wraps so the row's end stays visible in a narrow panel. */
  .rrow {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    padding: 10px 0;
    border-bottom: 1px solid var(--line);
  }
  .rslot {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ink);
    white-space: nowrap;
  }
  .rwho {
    font-size: 12px;
    color: var(--ink-faint);
    white-space: nowrap;
  }
</style>
