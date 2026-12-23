<!--
  The board filter: every task, or only those open to claim.
-->
<script lang="ts">
  import type { BoardScope } from "$lib/campaign-page/board-columns.ts";

  let {
    scope = $bindable(),
    reviewed,
  }: {
    scope: BoardScope;
    /** The campaign's tasks get reviews. */
    reviewed: boolean;
  } = $props();
</script>

<div class="seg" role="group" aria-label="Board filter">
  <button
    type="button"
    class:on={scope === "all"}
    aria-pressed={scope === "all"}
    onclick={() => (scope = "all")}>All tasks</button
  >
  <button
    type="button"
    class:on={scope === "open"}
    aria-pressed={scope === "open"}
    onclick={() => (scope = "open")}
    title={reviewed
      ? "Only open tasks and tasks that still need a reviewer."
      : "Only open tasks."}>Open to claim</button
  >
</div>
