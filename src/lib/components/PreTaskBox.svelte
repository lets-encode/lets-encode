<!--
  A pre-task editor's task box: TaskBox on the editor's session, with the
  editor's own controls below the status row.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import type { BoardCard } from "$lib/campaign-board.ts";
  import type { PreTaskSession } from "$lib/pre-task-session.svelte.ts";
  import TaskBox from "./TaskBox.svelte";

  let {
    session,
    card,
    tools,
    headAction,
    instruction = null,
  }: {
    session: PreTaskSession;
    card: BoardCard;
    /** The editor's own controls, below the status row. */
    tools?: Snippet;
    /** A control at the heading's right end (TaskBox). */
    headAction?: Snippet;
    /** What the editor asks for now, in place of the task's text. */
    instruction?: string | null;
  } = $props();
  const tables = $derived(session.tables!);
</script>

<TaskBox
  repoId={session.campaign.repoId}
  {card}
  pieceName={card.piece}
  locks={session.locks}
  rows={tables.rows}
  logins={tables.logins}
  viewer={session.viewer}
  canPush={tables.canPush}
  runner={session.runner}
  mode={session.mode ?? undefined}
  {tools}
  {headAction}
  {instruction}
/>
