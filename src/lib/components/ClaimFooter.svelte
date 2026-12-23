<!--
  The side panel's footer on a task's own page while the viewer can claim the
  task or a review of it: one solid button at the right end, where the button
  that submits or approves stands afterwards.
-->
<script lang="ts">
  import type { BoardCard } from "$lib/campaign-board.ts";
  import { taskAction } from "$lib/campaign-graph.ts";
  import WorkspaceFooter from "./WorkspaceFooter.svelte";

  let {
    card,
    review,
    disabled,
    onclaim,
  }: {
    card: BoardCard;
    /** A review is claimed, not the task. */
    review: boolean;
    disabled: boolean;
    onclaim: () => void;
  } = $props();
</script>

<WorkspaceFooter class="presses-docked">
  <button
    type="button"
    class="btn btn-primary"
    class:btn-review={review}
    class:btn-pre={!review}
    {disabled}
    onclick={onclaim}
    title={taskAction(card, review ? "claim-review" : "claim").title}
    >{review ? "Claim to review" : "Claim task"}</button
  >
</WorkspaceFooter>
