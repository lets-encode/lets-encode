<!--
  The score definition edited in the score itself, on the piece of
  encoded-piece.ts: the pages of a movement beside its opening and its changes.
  With `?review` as the reviewer sees it. With `?staves=19` with more staves, with `?from=nothing` with one
  staff without a name, with `?from=transcription` with fixed staves, with
  `?movement=2` with the second movement. `?beats=3%2B2` gives the encoding's
  time signatures these beats.
-->
<script lang="ts">
  import { onMount, type ComponentProps } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { page } from "$app/state";
  import SegmentStepList from "$lib/components/SegmentStepList.svelte";
  import TaskPageSidePanel from "$lib/components/TaskPageSidePanel.svelte";
  import LostMarks from "$lib/components/setup/LostMarks.svelte";
  import SetupFooter from "$lib/components/setup/SetupFooter.svelte";
  import ScoreDesk from "$lib/components/setup/score/ScoreDesk.svelte";
  import ZoneViewerToolbar from "$lib/components/zones/ZoneViewerToolbar.svelte";
  import { alignEncoding } from "$lib/encoding-merge.ts";
  import { encodingProposal } from "$lib/encoding-proposal.ts";
  import { parseFacsimileMei } from "$lib/mei-facsimile.ts";
  import type { SetupInput } from "$lib/setup/host.ts";
  import { ScoreEditor } from "$lib/setup/score-editor.svelte.ts";
  import { DOCKED_QUERY, readSidePanel } from "$lib/side-panels.ts";
  import { scopeText } from "$lib/zones/segments.ts";
  import { drawnPage, encodedPiece } from "./encoded-piece.ts";

  const review = page.url.searchParams.has("review");
  const from = page.url.searchParams.get("from") ?? "encoding";
  const count = Number(page.url.searchParams.get("staves")) || 5;
  const second = page.url.searchParams.get("movement") === "2";
  const dockedQuery = new MediaQuery(DOCKED_QUERY, false);
  const docked = $derived(dockedQuery.current);

  let data = $state.raw<SetupInput | null>(null);
  let sidePanel = $state(readSidePanel());
  let sheetOpen = $state(false);
  let submitted = $state("");

  const runner = {
    busy: false,
    log: { step() {}, detail() {} },
    run: <T,>(work: () => T) => work(),
  };
  // The panel runs no command here, but takes the campaign views' runner.
  type Runner = ComponentProps<typeof TaskPageSidePanel>["runner"];

  const editor = new ScoreEditor({
    data: () => data,
    canEdit: () => !review,
    stavesFixed: () => from === "transcription",
    taskId: () => "fixture",
    runner,
    closeSheet: () => (sheetOpen = false),
  });
  const { setup, defs, surface, changes, walk, history } = editor;
  const lost = $derived(editor.encoding?.changes ?? []);

  onMount(async () => {
    const { score, upload: file, names } = encodedPiece(count);
    const beats = page.url.searchParams.get("beats");
    const upload =
      beats === null
        ? file
        : file.replace(/meter\.count="[^"]*"/g, `meter.count="${beats}"`);
    const { record } = alignEncoding({ current: score, upload, pins: [] });
    const parsed = parseFacsimileMei(score);
    if (from === "transcription")
      parsed.scoreDef.staves = names.map((label) => ({
        ...parsed.scoreDef.staves[0],
        label,
      }));
    if (from === "nothing")
      parsed.scoreDef.staves = [{ ...parsed.scoreDef.staves[0], label: "" }];
    const input = {
      model: parsed,
      imageUrls: await Promise.all(
        parsed.pages.map((page) => drawnPage(page, names)),
      ),
      hasNotation: true,
    };
    data = input;
    editor.load(
      input,
      {
        transcription:
          from === "transcription" ? encodingProposal(upload, record) : null,
        encoding: from === "encoding" ? { upload, record, staves: {} } : null,
        fresh: true,
      },
      () => ({ key: null, stamp: "" }),
    );
    if (second) walk.open(1);
    if (from === "nothing")
      surface.open({ kind: "name", staff: setup.model.staves[0] });
  });
</script>

<svelte:window
  onpointerdown={changes.pages.closeViewOutside}
  onkeydown={editor.keydown}
/>

{#snippet toolbar(narrow: boolean)}
  <ZoneViewerToolbar corrector={changes.pages} {narrow} {history} />
{/snippet}
{#snippet bar()}<div class="sheetbar">{@render toolbar(true)}</div>{/snippet}
{#snippet tools()}
  <SegmentStepList
    steps={walk.steps}
    extent={(id) => {
      const s = walk.scopes.find((s) => s.id === id);
      return s && data ? scopeText(s, data.model.pages) : "";
    }}
    content={walk.content}
    noted={[]}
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
      onshow={(m) => void walk.select(defs.placeAt(m)!)}
    />
  {/if}
{/snippet}
{#snippet taskBox()}
  <p class="unittask">
    <b>Score definition</b><span>Click what differs from the page.</span>
  </p>
{/snippet}
{#snippet status()}{/snippet}
{#snippet footer()}
  <SetupFooter
    {status}
    canEdit={!review}
    reviewed
    busy={false}
    checking={false}
    next={walk.next}
    counts={walk.counts}
    onsubmit={() => (submitted = JSON.stringify(defs.values, null, 2))}
    problem={walk.problem?.text ?? null}
    onshow={walk.showProblem}
  />
  {#if submitted}<pre class="submitted">{submitted}</pre>{/if}
{/snippet}

{#if data}
  <div class="workshell sidehost" data-stage={review ? "review" : "pre"}>
    <div class="workmain">
      <ScoreDesk
        {editor}
        canEdit={!review}
        stavesFixed={from === "transcription"}
        {docked}
        {toolbar}
      />
    </div>
    <TaskPageSidePanel
      repoId={0}
      tables={{ taskDefs: [], comments: [], logins: {}, canPush: false }}
      taskId="fixture"
      mode={{
        kind: review ? "review" : "edit",
        stage: review ? "review" : "pre",
        heading: review ? "Reviewing the work of volunteer" : "You are editing",
        detail: "",
        lost: false,
      }}
      {review}
      viewer=""
      runner={runner as unknown as Runner}
      bind:panel={sidePanel}
      {taskBox}
      {tools}
      selected={changes.selected}
      bar={changes.pages.view.inSheet ? bar : undefined}
      {footer}
      bind:open={sheetOpen}
      oncomment={async () => null}
      onresolve={async () => {}}
    />
  </div>
{/if}

<style>
  .unittask {
    display: flex;
    flex-direction: column;
    margin: 0;
    font-size: 13px;
  }
  .submitted {
    max-height: 160px;
    overflow: auto;
    font-size: 11px;
  }
</style>
