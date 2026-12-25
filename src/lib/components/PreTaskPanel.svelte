<!--
  The side panel of a pre-task editor's page: TaskPageSidePanel on the editor's
  session, with the task box, which holds the last command's result, the
  comments, and in the footer the editor's actions, the reviewer's verdict or
  the button that claims either.
-->
<script lang="ts">
  import type { ComponentProps, Snippet } from "svelte";
  import type { CommentAnchorInput } from "$lib/commands.ts";
  import type { PreTaskSession } from "$lib/pre-task-session.svelte.ts";
  import { PANEL_MIN_TOOLS } from "$lib/side-panels.ts";
  import ClaimFooter from "./ClaimFooter.svelte";
  import RunnerBanner from "./RunnerBanner.svelte";
  import TaskBox from "./TaskBox.svelte";
  import TaskPageSidePanel from "./TaskPageSidePanel.svelte";

  type PanelProps = ComponentProps<typeof TaskPageSidePanel>;

  let {
    session,
    taskId,
    panel = $bindable(),
    tab = $bindable("selection"),
    open = $bindable(),
    footer,
    reviewFooter,
    commentAnchor,
    instruction = null,
    retryable = true,
    ...view
  }: {
    session: PreTaskSession;
    /** The editor's actions, while the viewer holds the task. */
    footer: Snippet;
    /** The viewer's verdict, while they hold a review of it. */
    reviewFooter: Snippet;
    /** The place a new comment carries: the selected measure's. */
    commentAnchor: () => CommentAnchorInput | undefined;
    /** What the editor asks for now, in place of the task's text. */
    instruction?: string | null;
    /** The last command can be run again now (RunnerBanner). */
    retryable?: boolean;
  } & Pick<
    PanelProps,
    | "taskId"
    | "panel"
    | "tab"
    | "open"
    | "tools"
    | "selection"
    | "selectionLabel"
    | "selectionActive"
    | "selected"
    | "compose"
    | "composerHint"
    | "requestHere"
    | "bar"
    | "anchorShown"
    | "onanchor"
  > = $props();

  const { runner, commands } = $derived(session);
  const repoId = $derived(session.campaign.repoId);
  const status = $derived(session.data?.status);
</script>

{#snippet claimFooter()}
  {#if session.card}
    <ClaimFooter
      card={session.card}
      review={session.claimable !== ""}
      disabled={session.busy}
      onclaim={session.claimOpen}
    />
  {/if}
{/snippet}

{#snippet resultNote()}
  <RunnerBanner {runner} surface="inline" {retryable} />
{/snippet}

{#snippet taskBox(headAction: Snippet | undefined)}
  {#if session.card && session.tables}
    <TaskBox
      {repoId}
      card={session.card}
      pieceName={session.card.piece}
      locks={session.locks}
      rows={session.tables.rows}
      logins={session.tables.logins}
      viewer={session.viewer}
      canPush={session.tables.canPush}
      {runner}
      mode={session.mode ?? undefined}
      tools={resultNote}
      {headAction}
      {instruction}
    />
  {/if}
{/snippet}

{#if session.tables}
  <TaskPageSidePanel
    {...view}
    {repoId}
    tables={session.tables}
    {taskId}
    viewer={session.viewer}
    {runner}
    mode={session.mode}
    review={status === "validation_required"}
    done={status === "completed"}
    bind:panel
    minWidth={PANEL_MIN_TOOLS}
    {taskBox}
    bind:tab
    bind:open
    footer={session.footerMode === "edit"
      ? footer
      : session.footerMode === "review"
        ? reviewFooter
        : session.footerMode === "claim"
          ? claimFooter
          : undefined}
    oncomment={(task, kind, body, parent_id) =>
      commands.postComment(
        task,
        kind,
        body,
        parent_id,
        kind === "comment" ? commentAnchor() : undefined,
      )}
    onresolve={commands.resolveComment}
  />
{/if}
