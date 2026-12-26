<!--
  The side panel of every campaign view, always shown. With a task it holds
  the host's task box pinned on top, the task's comments and the composer;
  without one (task '') it holds the campaign comments. Beside the content
  it is resizable by its left edge and the composer follows the comments. In
  portrait up to tablet width (DOCKED_QUERY) it docks below the content at
  its content's height: closed, the header and the task box; opened, the
  comments (without a task, the campaign's details and comments) below them,
  up to DOCKED_MAX_CSS. The header's button, a tap on the top edge or a drag
  of it opens and closes it. Docked or on a touch screen the comment field
  shows only after its button or a Reply is pressed, and closes again when
  left empty. The width persists per browser (side-panels.ts).

  A score workspace (a task's own view) adds its task tools below the task
  box, the selected item's controls in place of the comments (with the open
  change requests above them, folded to one line once one was shown or
  something was selected), and the task's
  action in a footer pinned to the panel's bottom; a Comments button at the
  task box heading's right end switches between the two. Docked as a sheet
  it shows only the view's bar, the tools (while something is selected, its
  controls below them) and the footer until opened, up to SHEET_PEEK_MAX_CSS; without a
  footer the task box stays in view instead. Dragging a closed sheet down
  lowers it, its content scrolling; lowered so far that the footer would
  cover the tools, it shows only the bar and the tools. Dragging a lowered
  sheet up raises it, and dragging it up from its full closed height opens
  it. In a task's own view the panel's first line states what the viewer does
  there (WorkModeBand); it stays in view at every height.
-->
<script module lang="ts">
  // Whether resolved threads are hidden; held for the session across views.
  let hideResolved = $state(true);
  // The height a closed sheet was lowered to, 0 for its lowest (the bar and
  // the tools only), or null for its full closed height; held for the
  // session across views.
  let peekHeight = $state<number | null>(null);
</script>

<script lang="ts">
  import { MediaQuery } from "svelte/reactivity";
  import { onDestroy, tick, untrack, type Snippet } from "svelte";
  import { auth } from "$lib/auth.svelte.ts";
  import { pendingVerdicts } from "$lib/pending-verdicts.svelte.ts";
  import type { Result } from "$lib/commands.ts";
  import type { CommandRunner } from "$lib/command-runner.svelte.ts";
  import type { CommentRow } from "$lib/campaign-tables.ts";
  import { buildThreads, requestCount } from "$lib/campaign-board.ts";
  import {
    DOCKED_MAX_CSS,
    DOCKED_QUERY,
    PANEL_MIN,
    SHEET_PEEK_MAX_CSS,
    clampPanelHeight,
    defaultPanelWidth,
    hasStoredPanelWidth,
    type SidePanelState,
  } from "$lib/side-panels.ts";
  import { keepFocus } from "$lib/keep-focus.ts";
  import { markHidden } from "$lib/scroll-edges.ts";
  import {
    keepUnsent,
    storeUnsent,
    takeRefusedComment,
    takeUnsent,
    type UnsentComment,
  } from "$lib/unsent-text.ts";
  import Icon from "./Icon.svelte";
  import CommentCard from "./CommentCard.svelte";
  import CommentComposer from "./CommentComposer.svelte";
  import PanelResizeHandle from "./PanelResizeHandle.svelte";
  import WorkModeBand from "./WorkModeBand.svelte";
  import type { WorkMode } from "$lib/work-mode.ts";

  let {
    repoId,
    task,
    zone = 0,
    comments,
    logins,
    viewer,
    canPush,
    runner,
    panel = $bindable(),
    minWidth = PANEL_MIN,
    mode = null,
    review = false,
    done = false,
    inScore = false,
    composerHint = "",
    emptyLine = "",
    banner,
    info,
    taskBox,
    tools,
    selection,
    selectionLabel = "Selection",
    selectionActive = false,
    selected = null,
    tab = $bindable("selection"),
    compose = 0,
    footer,
    requestHere,
    bar,
    sheet = false,
    open = $bindable(false),
    ondeselect,
    anchorShown,
    onanchor,
    oncomment,
    onresolve,
  }: {
    /** The campaign's repository id; task ids repeat across campaigns. */
    repoId: number;
    /** The task the panel shows, or '' for the campaign. */
    task: string;
    /** The piece's colour slot, 1-based (--zone-N); 0 for none. */
    zone?: number;
    /** The whole comment log; the panel filters to its task. */
    comments: CommentRow[];
    logins: Record<string, string>;
    viewer: string;
    canPush: boolean;
    runner: CommandRunner;
    panel: SidePanelState;
    /** The narrowest the panel gets beside the content, for a view whose
        tools need more room than PANEL_MIN. */
    minWidth?: number;
    /** What the viewer does on the task's own page, on the panel's first
        line; null elsewhere. */
    mode?: WorkMode | null;
    /** Tint the comments in the review colour. */
    review?: boolean;
    /** The task is done: its change requests read as history. */
    done?: boolean;
    /** Anchor links read as in-view highlights instead of score links. */
    inScore?: boolean;
    /** Composer placeholder override (e.g. when a measure is selected). */
    composerHint?: string;
    /** The line shown in place of a task box, e.g. how to select a task. */
    emptyLine?: string;
    /** Rendered at the panel's top, e.g. the result of the last command. */
    banner?: Snippet;
    /** The campaign's details, above the campaign comments. */
    info?: Snippet;
    /** The task's record and controls, pinned above the comments. With a
        selection it is given the Comments button for its heading. */
    taskBox?: Snippet<[Snippet | undefined]>;
    /** The view's task tools, below the task box. */
    tools?: Snippet;
    /** The selected item's controls; with it the panel shows them or the
        comments, by the Comments button in the task box. */
    selection?: Snippet;
    /** The selection tab's name. */
    selectionLabel?: string;
    /** Something is selected: a closed sheet shows the selection's
        controls below the tools. */
    selectionActive?: boolean;
    /** The selected item: each new one is scrolled into view, and the first
        one folds the change requests. */
    selected?: unknown;
    /** What the panel shows when it has a selection. */
    tab?: "selection" | "comments";
    /** Each change asks for the comment field: the panel opens on the
        comments with the field focused (e.g. "Comment on measure 3"). */
    compose?: number;
    /** The task's action, pinned to the panel's bottom. */
    footer?: Snippet;
    /** Which of the change requests a closed sheet names; all without it. */
    requestHere?: (c: CommentRow) => boolean;
    /** Docked as a sheet: a row at the sheet's top, open or closed (e.g. the
        view's page toolbar). */
    bar?: Snippet;
    /** Docked, the panel is a sheet: closed it shows the tools and the
        footer. */
    sheet?: boolean;
    /** Docked: whether the panel is opened past the header and the task box. */
    open?: boolean;
    /** Return to the campaign; absent where the view is the task's own. */
    ondeselect?: () => void;
    /** Whether a comment's measures are marked in the score (CommentCard). */
    anchorShown?: (comment: CommentRow) => boolean;
    /** Show a comment's measure range; absent where there is no score to show it in. */
    onanchor?: (comment: CommentRow) => void;
    oncomment: (
      kind: string,
      body: string,
      parent_id: string,
    ) => Promise<Result | null>;
    onresolve: (comment_id: string) => Promise<unknown>;
  } = $props();

  const dockedQuery = new MediaQuery(DOCKED_QUERY, false);
  const docked = $derived(dockedQuery.current);
  // Docked, or in a window too short to hold the task box beside a list.
  const shortQuery = new MediaQuery("(max-height: 500px)", false);
  const cramped = $derived(dockedQuery.current || shortQuery.current);
  // Docked or on a touch screen the comment field opens on request.
  const coarseQuery = new MediaQuery("(pointer: coarse)", false);
  const fieldOnRequest = $derived(docked || coarseQuery.current);
  // A new selection scrolls its controls (.selpanel) into view between the
  // panel's first line and the footer; controls in view stay where they are.
  // Without a selected item the section scrolls only when its top is out of
  // view, which leaves what is above it (the task box) in view too.
  let selEl = $state<HTMLElement>();
  $effect(() => {
    if (!selectionActive || !selEl || !aside) return;
    if (selected) {
      const el = selEl;
      void tick().then(() =>
        (el.querySelector(".selpanel") ?? el).scrollIntoView({
          block: "nearest",
        }),
      );
      return;
    }
    const top = selEl.getBoundingClientRect().top;
    const view = aside.getBoundingClientRect();
    if (top < view.top + modeHeight || top > view.bottom - 40)
      selEl.scrollIntoView({ block: "nearest" });
  });
  let fieldOpen = $state(false);
  let draft = $state("");
  // The docked height in pixels while the top edge is dragged.
  let drag = $state<number | null>(null);
  // A drag moves the docked panel's top over the content without resizing
  // the content, which is laid out again once, on release: in the layout the
  // panel keeps its height from before the drag (dragFrom), its top margin
  // taking up the difference.
  let dragFrom = $state(0);
  $effect.pre(() => {
    if (drag === null) dragFrom = 0;
    else if (!untrack(() => dragFrom))
      dragFrom = untrack(() => wrapEl?.getBoundingClientRect().height ?? 0);
  });
  // A drag shows the list it may open, except on a sheet, which keeps its
  // closed content until it is opened; the field only once opened.
  const listShown = $derived(!docked || open || (drag !== null && !sheet));
  // A closed sheet shows the tools and the footer; the task box stays in
  // view only where there is no footer.
  const peek = $derived(sheet && !listShown);
  // A closed sheet at its lowest shows only the bar and the tools.
  const lowest = $derived(
    peek && peekHeight === 0 && drag === null && !!(bar || tools),
  );
  const taskBoxShown = $derived(!peek || (!footer && !lowest));
  // With a selection the list area shows its controls or the comments.
  const commentsShown = $derived(!selection || tab === "comments");
  let footHeight = $state(0);
  let modeHeight = $state(0);
  // The footer's height while shown, for lowestFit.
  let footShownHeight = 0;
  $effect(() => {
    if (footHeight) footShownHeight = footHeight;
  });
  const posting = $derived(
    pendingVerdicts.isProcessing({ kind: "comment", task }, repoId),
  );
  // Until the viewer sets a width, the panel beside the content keeps its
  // default share of the window as the window changes.
  $effect(() => {
    if (docked) return;
    const fit = () => {
      if (!hasStoredPanelWidth(panel.place))
        panel.width = defaultPanelWidth(
          window.innerWidth,
          window.innerHeight,
          panel.place,
        );
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  });

  const allThreads = $derived(buildThreads(comments, task));
  const count = $derived(
    allThreads.reduce((n, t) => n + 1 + t.replies.length, 0),
  );
  // Comments sent from this tab that are not in the log yet, as rows of it. A
  // reply stands in its thread while that is shown, any other at the end.
  const sending = $derived(
    pendingVerdicts.sentComments(task, repoId, comments).map((s) => ({
      row: {
        ...s.sent,
        comment_id: `sent-${s.entry.id}`,
        task_id: task,
        subtask_id: "",
        author_id: s.entry.viewer,
        resolved: "",
        fragment: "",
      } satisfies CommentRow,
      submission: {
        url: s.entry.prUrl,
        number: s.entry.prNumber,
        stuck: s.entry.state === "timeout",
      },
    })),
  );
  const inThread = (parent: string) =>
    threads.some((t) => t.root.comment_id === parent);
  const senderLogins = $derived(
    auth.user ? { ...logins, [viewer]: auth.user.login } : logins,
  );
  // A comment just sent scrolls into view.
  let sentCount = 0;
  $effect(() => {
    if (sending.length > sentCount)
      void tick().then(() =>
        [...(aside?.querySelectorAll(".ccard.sending") ?? [])]
          .at(-1)
          ?.scrollIntoView({ block: "nearest" }),
      );
    sentCount = sending.length;
  });
  // A thread is resolved with its root comment.
  const resolvedCount = $derived(
    allThreads.filter((t) => t.root.resolved === "true").length,
  );
  const threads = $derived(
    hideResolved
      ? allThreads.filter((t) => t.root.resolved !== "true")
      : allThreads,
  );

  // The comments the list holds.
  const listed = $derived(count + sending.length);

  // The unresolved change requests of a task in work: they stand below the
  // task box while the comments, which hold them too, are not shown.
  const requests = $derived(
    done || (listShown && commentsShown)
      ? []
      : allThreads
          .map((t) => t.root)
          .filter((c) => c.kind === "fail" && c.resolved !== "true"),
  );
  // Above a view's controls they fold to one line, with the text of the one
  // last shown, and open again on a press. In a sheet, which is opened to read
  // them, a selection does not fold them.
  let folded = $state(false);
  let lastShown = $state("");
  const foldedRequest = $derived(
    requests.find((c) => c.comment_id === lastShown) ?? requests[0],
  );
  let foldButton = $state<HTMLButtonElement>();
  const hasSelected = $derived(!!selected);
  $effect(() => {
    if (hasSelected && !docked) folded = true;
  });
  function showRequest(c: CommentRow) {
    onanchor?.(c);
    lastShown = c.comment_id;
    folded = true;
  }
  // Those a closed sheet's line names.
  const requestsHere = $derived(
    requestHere ? requests.filter(requestHere) : requests,
  );

  // A docked sheet asked to show the comments (the host switching the tab,
  // e.g. "Comment on measure 3") opens.
  let shownTab = tab;
  $effect(() => {
    if (tab === shownTab) return;
    shownTab = tab;
    if (tab === "comments" && sheet && docked) open = true;
  });

  // The comment a reply targets, shared by the thread list and the composer;
  // cleared with the unsent comment when the panel changes task.
  let replyTo = $state<CommentRow | null>(null);
  // The id by its value: the host reads `task` from a card that every refresh
  // of the tables builds anew.
  const shownTask = $derived(task);
  $effect.pre(() => {
    void shownTask;
    replyTo = null;
    draft = "";
    open = false;
    fieldOpen = false;
    folded = false;
  });

  // An unsent comment is kept across a reload the app makes and while another
  // view's panel takes the place of this one (unsent-text.ts); the field opens
  // with it again, on the comment it replied to.
  const unsentKey = $derived(`comment:${repoId}/${task}`);
  const unsent = (): UnsentComment | null =>
    draft.trim() ? { text: draft, parent: replyTo?.comment_id ?? "" } : null;
  $effect(() => keepUnsent(unsentKey, unsent));
  onDestroy(() => storeUnsent(unsentKey, auth.user?.login ?? null, unsent()));
  let keptParent = $state("");
  $effect(() => {
    if (!repoId) return;
    const kept = takeUnsent<UnsentComment>(unsentKey, auth.user?.login ?? null);
    if (!kept) return;
    untrack(() => {
      draft = kept.text;
      keptParent = kept.parent;
      showField();
    });
  });
  // A refused comment comes back into the field once nothing else is written
  // there, so it can be sent again; several come one after another.
  $effect(() => {
    void pendingVerdicts.entries;
    if (!repoId || draft.trim() || replyTo) return;
    const refused = takeRefusedComment(repoId, task, viewer);
    if (!refused) return;
    untrack(() => {
      draft = refused.text;
      keptParent = refused.parent;
      fieldOpen = true;
    });
  });
  $effect(() => {
    if (!keptParent) return;
    const parent = comments.find((c) => c.comment_id === keptParent);
    if (!parent) return;
    replyTo = parent;
    keptParent = "";
  });

  // What opening the docked panel adds below the header and the task box; a
  // sheet always opens to its task box and tabs.
  const hasMore = $derived(sheet || count > 0 || (!task && !!info));
  const fieldShown = $derived(
    (!docked || open) &&
      commentsShown &&
      (!fieldOnRequest || fieldOpen || !!replyTo),
  );
  const writeShown = $derived(
    (!docked || open) && commentsShown && !fieldShown && !!auth.user,
  );
  const writeLabel = $derived(
    composerHint ? composerHint.replace(/…$/, "") : "Write a comment",
  );
  // The closed panel's button; open, it is a ×.
  const toggleLabel = $derived(
    !task && info
      ? `Details and comments · ${count}`
      : count > 0
        ? `Comments · ${count}`
        : "Comment",
  );
  // Docked in a task's own view the header row is otherwise empty (its
  // title is for assistive technology only), so the open/close button sits
  // at the right end of the task box's heading instead.
  const toggleInHead = $derived(
    docked && (hasMore || !!auth.user) && !!taskBox && !ondeselect,
  );

  let aside = $state<HTMLElement>();
  async function focusField() {
    await tick();
    aside
      ?.querySelector<HTMLTextAreaElement>(".composerwrap textarea")
      ?.focus();
  }
  function showField() {
    open = true;
    tab = "comments";
    fieldOpen = true;
  }
  function openField() {
    showField();
    focusField();
  }
  let composeSeen = untrack(() => compose);
  $effect(() => {
    if (compose === composeSeen) return;
    composeSeen = compose;
    openField();
  });
  function startReply(c: CommentRow) {
    replyTo = c;
    open = true;
    tab = "comments";
    focusField();
  }
  // Closing keeps a draft; an empty field closes with the panel.
  function closePanel() {
    open = false;
    if (!draft.trim() && !replyTo) fieldOpen = false;
  }
  // The Comments button: a closed docked panel opens on the comments;
  // otherwise it switches between the selection and the comments.
  function showComments() {
    if (docked && !open) {
      open = true;
      tab = "comments";
    } else tab = tab === "comments" ? "selection" : "comments";
  }
  // The field's focus leaves before the header button's click lands, so the
  // click acts on whether the panel was open at the press.
  let openAtPress: boolean | null = null;
  function toggle() {
    const wasOpen = openAtPress ?? open;
    openAtPress = null;
    if (wasOpen) closePanel();
    else if (hasMore) open = true;
    else openField();
  }
  // With nothing else to show, the panel closes with the field.
  function closeField() {
    fieldOpen = false;
    if (!hasMore) open = false;
  }
  // Focus leaving an empty field closes it.
  function fieldBlur(e: FocusEvent) {
    const to = e.relatedTarget as Node | null;
    if (to && (e.currentTarget as HTMLElement).contains(to)) return;
    if (fieldOnRequest && !draft.trim() && !replyTo && !posting) closeField();
  }

  // A drag past DOCK_STEP pixels opens or closes the docked panel. A closed
  // sheet takes the height it is dragged down to, at least clampPanelHeight's
  // minimum; dragged up, a lowered sheet takes its new height, back to its
  // full closed height (null) at half the window (SHEET_PEEK_MAX_CSS). Below
  // lowestFit it takes its lowest (0).
  const DOCK_STEP = 48;
  const lowerTo = (h: number) =>
    (peekHeight = h >= window.innerHeight / 2 ? null : h < lowestFit() ? 0 : h);
  let barEl = $state<HTMLElement>();
  let toolsEl = $state<HTMLElement>();
  // The sheet height that holds the grip, the bar, the tools and the
  // footer; 0 without a bar and tools.
  function lowestFit() {
    const last = toolsEl ?? barEl;
    if (!last || !aside || !wrapEl) return 0;
    const end =
      last.getBoundingClientRect().bottom +
      aside.scrollTop -
      wrapEl.getBoundingClientRect().top;
    return end + (footer ? footShownHeight : 0);
  }
  function dockEnd(height: number, startHeight: number) {
    if (sheet && !open && (height < startHeight || peekHeight !== null))
      lowerTo(height);
    else if (height - startHeight > DOCK_STEP && hasMore) open = true;
    else if (startHeight - height > DOCK_STEP) closePanel();
  }
  function dockTap() {
    if (open) closePanel();
    else if (hasMore) open = true;
  }
  // The arrow keys lower and raise a closed sheet by two steps at a time.
  let wrapEl = $state<HTMLElement>();
  function dockStep(dir: 1 | -1) {
    const h =
      lowest && dir === 1
        ? lowestFit()
        : (wrapEl?.getBoundingClientRect().height ?? 0);
    if (sheet && !open && (dir === -1 || peekHeight !== null))
      lowerTo(clampPanelHeight(h + dir * 2 * DOCK_STEP, window.innerHeight));
    else if (dir === 1 && hasMore) open = true;
    else if (dir === -1) closePanel();
  }
  const dockText = $derived(
    open
      ? task
        ? "Task and comments"
        : "Details and comments"
      : task
        ? "Task only"
        : "Closed",
  );
</script>

<!-- Switches the list area between the selection's controls and the
     comments; the word gives way to the icon in a narrow heading. -->
{#snippet commentsToggle()}
  <button
    type="button"
    class="tbtn tbtn-icon press commentsbtn"
    class:on={tab === "comments"}
    aria-pressed={tab === "comments"}
    aria-label={`Comments, ${count}`}
    title={tab === "comments"
      ? `Show the ${selectionLabel.toLowerCase()} again`
      : "Show the comments on this task"}
    onclick={showComments}
    >{#if posting}<span
        class="spinner"
        role="img"
        title="Processing comment"
        aria-label="Processing comment"
      ></span>{:else}<Icon name="comment" size={16} />{/if}<span
      class="cbtnlabel">Comments</span
    ><span class="cbtncount">{count}</span></button
  >
{/snippet}

<!-- Opens and closes the docked panel. -->
{#snippet dockToggle()}
  {#if open}
    <button
      type="button"
      class="btn btn-icon btn-small press-docked showinline"
      aria-expanded="true"
      aria-label="Close"
      title="Close the panel"
      onpointerdown={() => (openAtPress = open)}
      onclick={toggle}
      >{#if posting}<span
          class="spinner"
          role="img"
          title="Processing comment"
          aria-label="Processing comment"
        ></span>{:else}<Icon name="close" />{/if}</button
    >
  {:else}
    <button
      type="button"
      class="btn btn-small press-docked showinline"
      aria-expanded="false"
      onpointerdown={() => (openAtPress = open)}
      onclick={toggle}
      >{#if posting}<span
          class="spinner"
          role="img"
          title="Processing comment"
          aria-label="Processing comment"
        ></span>{/if}{toggleLabel}</button
    >
  {/if}
{/snippet}

<!-- The controls at the right end of the task box's heading. With the
     Comments button there, a closed docked panel needs no button of its own
     to open it. -->
{#snippet headActions()}
  {#if selection}{@render commentsToggle()}{/if}
  {#if toggleInHead && (open || !selection)}{@render dockToggle()}{/if}
{/snippet}

<!-- The open change requests. Above a view's controls the line at their top
     folds them. -->
{#snippet openRequests()}
  {#if requests.length && selection}
    <button
      bind:this={foldButton}
      type="button"
      class="requestline"
      aria-expanded={!folded}
      title={folded ? "Read what was requested" : undefined}
      onclick={() => (folded = !folded)}
      ><b
        >{requestCount(requests) === 1
          ? "Change request"
          : `${requestCount(requests)} change requests`}</b
      ><span>{folded ? foldedRequest.body : ""}</span><Icon
        name={folded ? "chevron-right" : "chevron-down"}
      /></button
    >
  {/if}
  {#if requests.length && !(selection && folded)}
    <div class="requests on-tint">
      {#each requests as request (request.comment_id)}
        <CommentCard
          comment={request}
          {repoId}
          {logins}
          {viewer}
          {canPush}
          {runner}
          {inScore}
          {anchorShown}
          onanchor={onanchor &&
            ((c) =>
              keepFocus(
                () => showRequest(c),
                () => foldButton,
              ))}
          {onresolve}
        />
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet sentCard(c: (typeof sending)[number])}
  <CommentCard
    comment={c.row}
    {repoId}
    logins={senderLogins}
    {viewer}
    {canPush}
    {runner}
    reply={c.row.kind === "reply"}
    sending={c.submission}
    {onresolve}
  />
{/snippet}

{#snippet composer()}
  {#if writeShown}
    <div class="composerwrap on-tint">
      <button
        type="button"
        class="btn press-docked writebtn"
        onclick={openField}><Icon name="plus" /> {writeLabel}</button
      >
    </div>
  {/if}
  <div
    class="composerwrap on-tint"
    class:hidden={!fieldShown}
    onfocusout={fieldBlur}
  >
    <CommentComposer
      {task}
      {repoId}
      {logins}
      {runner}
      bind:replyTo
      bind:text={draft}
      placeholder={composerHint ||
        (task ? "Comment on this task…" : "Comment on the campaign…")}
      {oncomment}
      oncancel={fieldOnRequest ? closeField : undefined}
    />
  </div>
{/snippet}

<div
  bind:this={wrapEl}
  class="spwrap"
  class:docked
  class:sheet={docked && sheet}
  class:cramped
  class:working={mode && mode.kind !== "read"}
  class:reading={mode?.kind === "read"}
  class:dragging={drag !== null}
  style={docked
    ? drag !== null
      ? `max-height: none; height: ${drag}px; margin-top: ${dragFrom - drag}px`
      : `max-height: ${
          !peek
            ? DOCKED_MAX_CSS
            : !peekHeight
              ? SHEET_PEEK_MAX_CSS
              : `min(${SHEET_PEEK_MAX_CSS}, ${peekHeight}px)`
        }`
    : `width: ${Math.max(panel.width, minWidth)}px; min-width: ${minWidth}px`}
>
  <PanelResizeHandle
    label="Resize the side panel"
    bind:panel
    min={minWidth}
    bind:drag
    {docked}
    dockLevel={open ? 1 : 0}
    dockMin={0}
    dockLevels={2}
    {dockText}
    dockUp={!open && hasMore}
    dockDown={open || sheet}
    barBelow={!!bar && sheet && !mode}
    ondockend={dockEnd}
    ondockstep={dockStep}
    ondocktap={dockTap}
  />
  <aside
    bind:this={aside}
    class="sp face-card"
    class:peek
    class:hastask={!!taskBox}
    style={zone ? `--zone: var(--zone-${zone})` : ""}
    aria-label={task ? "Task" : "Campaign"}
    style:--spfoot-h={`${footer ? footHeight : 0}px`}
    style:--spmode-h={`${mode ? modeHeight : 0}px`}
    {@attach docked && sheet ? markHidden : null}
  >
    {#if mode}<WorkModeBand {mode} {docked} bind:height={modeHeight} />{/if}
    {#if docked && sheet}<div class="spedge top" aria-hidden="true"></div>{/if}
    {#if bar && docked && sheet}<div class="spbar" bind:this={barEl}>
        {@render bar()}
      </div>{/if}
    {@render banner?.()}
    <div class="sphead on-tint" class:hidden={peek} class:bare={toggleInHead}>
      {#if ondeselect}
        <button
          type="button"
          class="btn btn-small press-docked deselect"
          title="Deselect the task and show the campaign comments"
          onclick={ondeselect}><Icon name="arrow-left" /> Campaign</button
        >
        <span class="sep" aria-hidden="true">/</span>
      {/if}
      <!-- In a task's own view the task box's heading names it; the title
           stays for assistive technology. -->
      <h2 class="sptitle" class:vh={!!taskBox && !ondeselect}>
        {task ? "Task" : "Campaign"}
      </h2>
      {#if docked && (hasMore || auth.user) && !toggleInHead}
        {@render dockToggle()}
      {/if}
    </div>
    {#if taskBox}
      <!-- A hidden task box stays mounted: the panel takes its stage colour
           from it (ui.css). -->
      <div class="pinhead" class:hidden={!taskBoxShown}>
        {@render taskBox(selection || toggleInHead ? headActions : undefined)}
      </div>
      {#if taskBoxShown}{@render openRequests()}{/if}
    {:else if emptyLine && listShown}
      <p class="empty on-tint">{emptyLine}</p>
    {/if}
    {#if tools}
      <div class="sptools" bind:this={toolsEl}>{@render tools()}</div>
    {/if}
    {#if requestsHere.length && !taskBoxShown && !lowest}
      <!-- A closed sheet has room for one line; opened, it shows them. -->
      <button
        type="button"
        class="requestline"
        title="Open the panel to read what was requested"
        onclick={() => {
          open = true;
          folded = false;
        }}
        ><b
          >{requestCount(requestsHere) === 1
            ? "Change request"
            : `${requestCount(requestsHere)} change requests`}</b
        ><span>{requestsHere[0].body}</span></button
      >
    {/if}
    {#if peek && !lowest && selection && selectionActive}
      <div class="spsel on-tint">{@render selection()}</div>
    {/if}
    {#if selection && listShown && tab === "selection"}
      <div
        class="spsel on-tint"
        role="region"
        aria-label={selectionLabel}
        bind:this={selEl}
      >
        {@render selection()}
      </div>
    {/if}
    <!-- A task's empty list in a docked or short panel is left out, so it
         adds no gap above the composer. -->
    {#if listShown && commentsShown && !(task && cramped && listed === 0)}
      <div class="clist on-tint">
        {#if !task}{@render info?.()}{/if}
        <!-- In a docked or short panel, no comments means no list: the
             composer sits right under the task box. -->
        {#if !(cramped && listed === 0 && (task || !info))}
          <!-- Below the tabs the heading only carries the resolved filter. -->
          <div
            class="sechead"
            class:review
            class:hidden={!!selection && resolvedCount === 0}
          >
            {#if !selection}
              <span class="secdot"></span>
              {task ? "Comments" : "Campaign comments"}
              <span class="countpill">{count}</span>
            {/if}
            {#if resolvedCount > 0}
              <button
                type="button"
                class="chip-switch"
                class:on={hideResolved}
                aria-pressed={hideResolved}
                onclick={() => (hideResolved = !hideResolved)}
                title="Hide the resolved threads"
                >Hide resolved · {resolvedCount}</button
              >
            {/if}
          </div>
          {#each threads as t (t.root.comment_id)}
            <CommentCard
              comment={t.root}
              {repoId}
              {logins}
              {viewer}
              {canPush}
              {runner}
              {review}
              settled={done}
              {inScore}
              {anchorShown}
              onanchor={onanchor && showRequest}
              onreply={t.root.kind === "comment" ? startReply : undefined}
              replying={replyTo?.comment_id === t.root.comment_id}
              {onresolve}
            />
            {#each t.replies as reply (reply.comment_id)}
              <CommentCard
                comment={reply}
                {repoId}
                {logins}
                {viewer}
                {canPush}
                {runner}
                {review}
                reply
                {inScore}
                {onanchor}
                {onresolve}
              />
            {/each}
            {#each sending.filter((c) => c.row.parent_id === t.root.comment_id) as c (c.row.comment_id)}
              {@render sentCard(c)}
            {/each}
          {/each}
          {#each sending.filter((c) => !inThread(c.row.parent_id)) as c (c.row.comment_id)}
            {@render sentCard(c)}
          {/each}
          {#if threads.length === 0 && sending.length === 0}
            <span class="cnone"
              >{allThreads.length === 0
                ? "No comments yet."
                : `${resolvedCount} resolved ${resolvedCount === 1 ? "thread" : "threads"} hidden.`}</span
            >
          {/if}
        {/if}
      </div>
    {/if}
    {@render composer()}
    {#if docked && sheet && !footer}
      <div class="spedge bottom" aria-hidden="true"></div>
    {/if}
    {#if footer}
      <div
        class="spfoot on-tint"
        class:hidden={lowest}
        bind:offsetHeight={footHeight}
      >
        {@render footer()}
      </div>
    {/if}
  </aside>
</div>

<style>
  /* Beside the content the panel runs the full row height. */
  .spwrap {
    flex: none;
    display: flex;
    min-height: 0;
    min-width: 0;
    align-self: stretch;
    /* The stored width is an inline style; a narrow window caps it as
       clampPanelWidth does (side-panels.ts). */
    max-width: max(280px, min(50vw, calc(100vw - 474px)));
  }
  /* Docked below the content: full width, the grip on the top edge, as tall
     as its content up to its inline max-height. After a drag the height
     returns to its content's, animated where height: auto interpolates; the
     max-height of a closed sheet animates with it, except from a drag, which
     has none. While dragged the panel lies over the content. */
  .spwrap.docked {
    flex: none;
    flex-direction: column;
    max-width: none;
    width: 100%;
    interpolate-size: allow-keywords;
    transition:
      height var(--dur-long) cubic-bezier(0.22, 1, 0.36, 1),
      max-height var(--dur-long) cubic-bezier(0.22, 1, 0.36, 1);
    border-top: 1px solid var(--line-strong);
    box-shadow: 0 -2px 8px var(--shade);
    background: var(--card);
  }
  /* The grip stands on the colour of the mode's band below it. The panel
     starts in that colour too, so no paper shows between the two where they
     meet within a pixel. */
  .spwrap.docked.working {
    --mode-bg: var(--st-solid);
    --grip: rgba(255, 255, 255, 0.7);
    --grip-on: #fff;
  }
  .spwrap.docked.reading {
    --mode-bg: var(--st-wash);
  }
  .spwrap.docked:is(.working, .reading) {
    background: var(--mode-bg);
  }
  .spwrap.docked:is(.working, .reading) .sp {
    background: linear-gradient(var(--mode-bg) 2px, var(--card) 2px);
  }
  .spwrap.docked.dragging {
    position: relative;
    z-index: 3;
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .spwrap.docked {
      transition: none;
    }
  }
  /* One raised sheet. Its sections are told apart by tone, with a hairline
     between them: the task's heading in the stage's wash, the view's bar
     and tools on paper, the selected item's controls, the comments and the
     footer on slate, the selected item's section closed by a hairline below
     as well. Buttons on the tinted sections sit on paper (--btn-bg). */
  .sp {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
    /* What scrolls or is focused into view stays clear of the sticky mode line
       and footer. */
    scroll-padding-top: var(--spmode-h, 0px);
    scroll-padding-bottom: calc(var(--spfoot-h, 0px) + 12px);
  }
  .docked .sp {
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }
  .sp > :global(*) {
    flex: none;
  }
  .sphead {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding: 10px 16px 0;
  }
  .hastask .sphead {
    background: var(--st-wash);
  }
  /* Holding only the title for assistive technology, the row takes no
     space. */
  .sphead.bare {
    padding: 0;
  }
  /* Without a task the campaign's comments fill the sheet, on slate. */
  .sp:not(.hastask) {
    background: var(--band);
  }
  .deselect {
    flex: none;
  }
  .sep {
    color: var(--ink-faint);
  }
  .sptitle {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
  }
  /* The task box keeps its full height so its controls never scroll away
     inside it, and the composer stays at the bottom: beside the content only
     the comment list between them scrolls, down to its minimum height. Past
     that, and always when docked, the panel scrolls as a whole. */
  .pinhead {
    flex: none;
  }
  /* The composer follows the comments; once they overflow it stays at the
     panel's bottom. The shadow fills the panel's bottom padding, so content
     scrolling under the composer does not show below it. */
  .composerwrap {
    flex: none;
    position: sticky;
    bottom: var(--spfoot-h, 0px);
    background: var(--band);
    padding: 6px 16px 12px;
  }
  /* Below a task's comments a hairline closes their section; as a shadow it
     falls on the footer's border rather than doubling it. */
  .hastask > .composerwrap {
    box-shadow: 0 1px 0 var(--line);
  }
  /* Right below the task box or the selection the composer starts its own
     section; below the comments it continues theirs. */
  .sp > :not(.clist):not(.composerwrap) + .composerwrap {
    border-top: 1px solid var(--line);
    padding-top: 12px;
  }
  .composerwrap.hidden,
  .sphead.hidden,
  .spfoot.hidden,
  .pinhead.hidden,
  .sechead.hidden {
    display: none;
  }
  /* A score workspace's tools and selection controls keep their height;
     the footer stays at the panel's bottom, the composer above it. */
  .sptools {
    padding: 12px 16px;
    background: var(--card);
    border-top: 1px solid var(--line);
  }
  /* A task without tools for the selected item takes no band. */
  .sptools:not(:has(> *)) {
    display: none;
  }
  .requests {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 16px;
    background: var(--band);
    border-top: 1px solid var(--line);
  }
  .requestline {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 36px;
    padding: 0 16px;
    border: 0;
    border-top: 1px solid var(--line);
    background: var(--danger-wash);
    color: var(--ink);
    font: 12.5px var(--font);
    text-align: left;
    cursor: pointer;
  }
  .requestline b {
    flex: none;
    font-weight: 600;
    color: var(--danger);
  }
  .requestline span {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* The Comments button, small: 26px with a mouse, 32px on a coarse
     pointer, with a 44px press (.press); its word gives way to the icon
     below 320px of task heading (TaskBox's taskhead container). */
  .commentsbtn {
    flex: none;
    box-sizing: border-box;
    min-width: 26px;
    min-height: 26px;
    padding-block: 4px;
    justify-content: center;
    gap: 5px;
  }
  @media (pointer: coarse) {
    .commentsbtn {
      min-width: 32px;
      min-height: 32px;
    }
  }
  .cbtnlabel,
  .cbtncount {
    font: 600 12px var(--font);
    line-height: 1;
  }
  .cbtncount {
    font-variant-numeric: tabular-nums;
  }
  @container taskhead (max-width: 319px) {
    .cbtnlabel {
      display: none;
    }
  }
  /* The selection's controls keep their full height; where the panel is
     too short the panel scrolls as a whole, and a new selection scrolls
     them into view above the footer. */
  .spsel {
    container: spsel / inline-size;
    padding: 14px 16px;
    background: var(--band);
    border-top: 1px solid var(--line);
    box-shadow: 0 1px 0 var(--line);
    scroll-margin-bottom: calc(var(--spfoot-h, 0px) + 12px);
  }
  /* The footer closes the sheet; a short list leaves room above it. */
  .spfoot {
    margin-top: auto;
    position: sticky;
    bottom: 0;
    z-index: 1;
    padding: 12px 16px;
    border-top: 1px solid var(--line);
    background: var(--band);
  }
  /* The view's bar measures its own width (container queries). */
  .spbar {
    container-type: inline-size;
    padding: 6px 12px 8px;
    background: var(--card);
  }
  /* A sheet's first section takes the top padding the grip leaves. */
  .sheet .sp > .spbar:first-of-type {
    padding-top: 2px;
  }
  /* A sheet's rounded top edge; its footer clears the home indicator. */
  .spwrap.sheet {
    border-radius: 14px 14px 0 0;
  }
  .sheet .spfoot {
    padding-bottom: max(12px, env(safe-area-inset-bottom));
  }
  .sheet .sp {
    /* A field focused near either edge scrolls clear of the fades. */
    scroll-padding-top: calc(var(--spmode-h, 0px) + 26px);
    scroll-padding-bottom: calc(var(--spfoot-h, 0px) + 26px);
  }
  /* A sheet fades out at its top, and above the composer or else the
     footer, while there is more to scroll to in that direction
     (scroll-edges.ts). The edges are zero-height sticky rows; the flex gap
     around them is taken back by a negative margin. */
  .spedge {
    flex: none;
    position: sticky;
    z-index: 2;
    height: 0;
  }
  .spedge.top {
    top: var(--spmode-h, 0px);
  }
  .spedge.bottom {
    bottom: 0;
  }
  .spedge::after,
  .sheet .composerwrap::before,
  .sheet .spfoot::before {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    height: 26px;
    pointer-events: none;
    opacity: 0;
    transition: opacity var(--dur-short) var(--ease);
  }
  /* The top fade covers the panel's top padding too. */
  .spedge.top::after {
    top: 0;
    background: linear-gradient(var(--card), transparent);
  }
  .sheet .composerwrap::before,
  .sheet .spfoot::before {
    bottom: 100%;
    background: linear-gradient(transparent, var(--band));
  }
  /* Without a footer the bottom fade runs down over the panel's bottom
     padding. */
  .spedge.bottom::after {
    top: -26px;
    height: auto;
    bottom: calc(-1 * env(safe-area-inset-bottom));
    background: linear-gradient(transparent, var(--band) 26px);
  }
  .spwrap:global([data-more-above]) .spedge.top::after,
  .spwrap:global([data-more-below]) .spedge.bottom::after,
  .spwrap:global([data-more-below]) .composerwrap::before,
  .spwrap:global([data-more-below]) .spfoot::before {
    opacity: 1;
  }
  .composerwrap:not(.hidden) ~ .spedge::after,
  .composerwrap:not(.hidden) ~ .spfoot::before {
    display: none;
  }
  /* Docked or in a short window the list is no scroll area of its own: the
     panel scrolls as one, the comments right below the task box. */
  .cramped .sp > .clist {
    flex: none;
    min-height: 0;
    overflow-y: visible;
  }
  .sphead:not(.bare):not(.hidden) + :is(.empty, .spsel, .clist) {
    margin-top: 10px;
  }
  .empty {
    margin: 0;
    font-size: 12.5px;
    color: var(--ink-soft);
    padding: 12px 16px;
    background: var(--band);
    border-top: 1px solid var(--line);
  }
  .showinline {
    margin-left: auto;
    flex: none;
  }
  /* Open, the button is the round × of .btn-icon. */
  .showinline.btn-icon {
    padding: 0;
  }
  .writebtn {
    width: 100%;
    min-height: 32px;
    justify-content: center;
    border-style: dashed;
  }
  .sp > .clist {
    flex: 0 1 auto;
    /* Room for the list heading and a line below it. */
    min-height: 50px;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 16px 6px;
    background: var(--band);
    border-top: 1px solid var(--line);
  }
  /* Without its heading, room for one line. */
  .sp > .clist:has(> .sechead.hidden) {
    min-height: 22px;
  }
  .sechead {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-soft);
    padding: 4px 2px 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .sechead.review {
    color: var(--warn);
  }
  .secdot {
    width: 7px;
    height: 7px;
    border-radius: 2px;
    background: currentColor;
    flex: none;
  }
  .sechead .chip-switch {
    margin-left: auto;
    text-transform: none;
    letter-spacing: 0;
  }
  .cnone {
    font-size: 11.5px;
    color: var(--ink-soft);
    padding: 4px 2px;
  }
</style>
