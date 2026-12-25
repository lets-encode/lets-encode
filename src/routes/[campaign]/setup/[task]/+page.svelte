<script lang="ts">
  import { anchorCell } from "$lib/campaign-submit.ts";
  import { isReviewed } from "$lib/campaign-graph.ts";
  import { page } from "$app/state";
  import AbandonButton from "$lib/components/AbandonButton.svelte";
  import { DOCKED_QUERY, readSidePanel } from "$lib/side-panels.ts";
  import { untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import PreTaskPage from "$lib/components/PreTaskPage.svelte";
  import PreTaskPanel from "$lib/components/PreTaskPanel.svelte";
  import TaskRunState from "$lib/components/TaskRunState.svelte";
  import ReviewActions from "$lib/components/ReviewActions.svelte";
  import DraftBubble from "$lib/components/DraftBubble.svelte";
  import { PreTaskSession } from "$lib/pre-task-session.svelte.ts";
  import LostMarks from "$lib/components/setup/LostMarks.svelte";
  import ScoreDesk from "$lib/components/setup/score/ScoreDesk.svelte";
  import SetupFooter from "$lib/components/setup/SetupFooter.svelte";
  import ZoneViewerToolbar from "$lib/components/zones/ZoneViewerToolbar.svelte";
  import { invoke } from "$lib/commands.ts";
  import { setupCommands } from "$lib/setup-commands.ts";
  import SegmentNext from "$lib/components/SegmentNext.svelte";
  import SegmentStepList from "$lib/components/SegmentStepList.svelte";
  import { ScoreEditor } from "$lib/setup/score-editor.svelte.ts";
  import { scopeText } from "$lib/zones/segments.ts";

  // The URL carries the campaign name and task; the repo is resolved from the
  // name (name → stable repo id → current owner/name) — see resolveCampaign.
  const campaign = $derived(page.params.campaign!);
  const taskId = $derived(page.params.task!);

  const session: PreTaskSession = new PreTaskSession(
    () => campaign,
    () => taskId,
    {
      loaded(d) {
        // An unsaved task starts from the values of the uploaded encoding or
        // the transcription, also for a person who only reads it; saved work,
        // and submitted work a change request is open for, holds the values
        // entered.
        const fresh =
          d.status === "encoding_required" &&
          !d.workSource &&
          session.openRequests.length === 0;
        editor.load(
          d,
          { transcription: d.proposal, encoding: d.encoding, fresh },
          () => ({ ...session.stepsRecord(), noted: requested }),
        );
      },
    },
  );
  const runner = session.runner;
  const data = $derived(session.data);
  // Only the volunteer holding the task edits it; everyone else, and everyone
  // once it is done, sees its values read-only without the editing buttons.
  const canEdit = $derived(session.canEdit);

  // The side panel is docked below the score as a sheet (DOCKED_QUERY).
  const dockedQuery = new MediaQuery(DOCKED_QUERY, false);
  const docked = $derived(dockedQuery.current);
  let sidePanel = $state(readSidePanel());
  let sheetOpen = $state(false);

  const editor: ScoreEditor = new ScoreEditor({
    data: () => data,
    canEdit: () => canEdit,
    stavesFixed: () => !!data?.stavesFixed,
    taskId: () => taskId,
    runner,
    draft: (definitions) => {
      if (session.canEdit) session.draft({ definitions });
    },
    closeSheet: () => {
      if (docked) sheetOpen = false;
    },
  });
  const { defs, changes, walk, history } = editor;
  const { steps } = walk;
  const lost = $derived(editor.encoding?.changes ?? []);
  const openId = $derived(steps.current?.id ?? "");
  const several = $derived(steps.steps.length > 1);

  // The movements the change request names, and those with a note in the
  // reviewer's open form.
  const requested = $derived(
    session.openRequests.flatMap((r) => walk.movementFor(r)?.id ?? []),
  );
  let writing = $state<string[]>([]);
  const noted = $derived(session.footerMode === "review" ? writing : requested);
  const scope = $derived(session.pieceName || campaign);
  const busy = $derived(session.busy);
  const repoId = $derived(session.campaign.repoId);

  // A change request names the place that is open in the score: it opens with
  // it, and while its form is open every place opened next is put into it.
  let actions = $state<ReviewActions>();
  let asking = $state(false);
  const reviewing = $derived(session.footerMode === "review");
  let staffPick = $state.raw<{ text: string; page: string } | null>(null);
  $effect(() => {
    if (!reviewing || !asking || !editor.surface.choice) return;
    untrack(() => {
      const at = editor.requested();
      if (at) staffPick = { text: at.staff, page: `${at.page}` };
    });
  });
  const reviewPrefill = () => {
    const at = editor.requested();
    return {
      page: `${at?.page ?? (changes.at?.at.page ?? changes.page) + 1}`,
      m1: anchorCell(at?.label ?? changes.selected?.label ?? ""),
      m2: "",
      staff: at?.staff ?? "",
    };
  };
  const measurePick = $derived(
    changes.selected && {
      page: String(changes.selected.at.page + 1),
      m1: anchorCell(changes.selected.label),
    },
  );

  let submittingDefs = $state(false);
  async function submitDefinitions() {
    submittingDefs = true;
    try {
      await session.commands.run(
        (c) =>
          invoke(
            setupCommands.submitScoreDefinition,
            { task_id: taskId, definitions: defs.values },
            c,
          ),
        { overviewOnSuccess: true },
      );
    } finally {
      submittingDefs = false;
    }
  }
</script>

<svelte:window
  onpointerdown={changes.pages.closeViewOutside}
  onkeydown={editor.keydown}
/>

<svelte:head>
  <title>Score definition · {scope} · Let's Encode!</title>
</svelte:head>

<PreTaskPage {session} {campaign} loading="the score">
  {#snippet children(data)}
    <!-- The work area: the pages of the movement beside the score. -->
    <div class="workmain">
      <h1 class="vh">Score definition · {scope}</h1>
      <!-- In the panel's task box; a closed sheet hides that. -->
      {#if docked}
        <div class="runrow"><TaskRunState task={taskId} {repoId} /></div>
      {/if}
      <ScoreDesk
        {editor}
        {canEdit}
        stavesFixed={!!data.stavesFixed}
        {docked}
        {toolbar}
        onrequest={reviewing && !asking
          ? () => void actions?.openForm()
          : undefined}
      />
      <DraftBubble {session} />
    </div>

    <!-- The page toolbar: above the pages, or on a phone at the top of the
         sheet. -->
    {#snippet toolbar(narrow: boolean)}
      <ZoneViewerToolbar corrector={changes.pages} {narrow} {history} />
    {/snippet}
    {#snippet bar()}
      <div class="sheetbar">{@render toolbar(true)}</div>
    {/snippet}

    <!-- The task tools: the movements as steps where there are several, and what
         the choice of staves changes. -->
    {#snippet tools()}
      <SegmentStepList
        {steps}
        extent={(id) => {
          const s = walk.scopes.find((s) => s.id === id);
          return s ? scopeText(s, data.model.pages) : "";
        }}
        content={walk.content}
        {noted}
        wrong={walk.wrong}
        wrongText="to correct"
        {docked}
        summary={!sheetOpen}
        onopen={walk.open}
        onlist={(open) => (sheetOpen = open)}
      />
      {#if lost.length}
        <LostMarks
          changes={lost}
          onshow={(m) => {
            const place = defs.placeAt(m);
            if (place) void walk.select(place);
          }}
        />
      {/if}
    {/snippet}

    <!-- The task's action at the panel's bottom. -->
    {#snippet status()}
      <AbandonButton
        disabled={session.busy}
        onabandon={() => session.commands.abandon("")}
      />
    {/snippet}

    {#snippet footer()}
      <SetupFooter
        {status}
        {canEdit}
        reviewed={!session.card || isReviewed(session.card)}
        {busy}
        checking={submittingDefs && runner.busy && !runner.overlay}
        next={walk.next}
        counts={walk.counts}
        onsubmit={submitDefinitions}
        problem={walk.problem?.text ?? null}
        onshow={walk.showProblem}
      />
    {/snippet}

    <!-- Approve's place until every page was shown: the next page. -->
    {#snippet reviewNext()}
      {#if walk.next}
        <SegmentNext segment={walk.next} action="Approve" />
      {/if}
    {/snippet}

    <!-- The viewer's verdict and Give back task, at the panel's bottom. -->
    {#snippet reviewFooter()}
      {#if session.card && session.reviewSub !== undefined}
        <ReviewActions
          bind:this={actions}
          {repoId}
          task={session.card.task}
          sub={session.reviewSub}
          runner={session.runner}
          prefill={reviewPrefill}
          staffs
          staffHint="Click a place in the score to fill this in."
          {staffPick}
          {measurePick}
          bind:asking
          places={steps.steps}
          place={openId}
          bind:noted={writing}
          approveBlock={walk.next
            ? "Look at every page before approving."
            : null}
          instead={reviewNext}
          onvalidate={session.commands.validate}
          onreviewedit={(sub, comment) => session.reviewEdit(sub, comment)}
          onabandon={session.commands.abandon}
        />
      {/if}
    {/snippet}

    <PreTaskPanel
      {session}
      {taskId}
      bind:panel={sidePanel}
      tools={several || lost.length ? tools : undefined}
      requestHere={several
        ? (r) => walk.movementFor(r)?.id === openId
        : undefined}
      instruction={canEdit
        ? "Click what differs from the page. Where the key or time signature changes later, click the measure on the page."
        : null}
      selected={changes.selected}
      composerHint={changes.selected
        ? `Comment on measure ${changes.selected.label}…`
        : ""}
      bar={changes.pages.view.inSheet ? bar : undefined}
      bind:open={sheetOpen}
      onanchor={walk.showAnchorFor}
      {footer}
      {reviewFooter}
      commentAnchor={() =>
        changes.selected ? changes.pages.sel.commentAnchor() : undefined}
    />
  {/snippet}
</PreTaskPage>

<style>
  /* The whole tool (.workshell, ui.css): the pages and the score on the desk,
     with the comments panel — carrying the task box — beside it. The app's
     navigation bar and footer come from the layout, as on every other page. */
  /* The run state's pill above the work area; takes room only while shown. */
  .runrow {
    flex: none;
  }
  .runrow:has(:global(.runstate)) {
    padding: 12px 16px 0;
  }
  /* Over the pages, clear of the buttons below the score. */
  @media not all and (orientation: portrait) and (max-width: 1100px) {
    .workmain :global(.draftanchor .bubble) {
      left: 25%;
    }
  }
</style>
