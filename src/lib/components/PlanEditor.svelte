<!--
  The plan editor: task.csv as an editable table over the board's
  place. Only untouched tasks — unclaimed, unencoded, no verdicts — can be
  changed (dependency, score file, locator), added or removed; started tasks
  show greyed for context and can only be reordered. Saving hands the complete
  new task table to the campaign page, which runs the savePlan command.
-->
<script lang="ts">
  import { untrack } from "svelte";
  import { HandleReorder } from "$lib/handle-reorder.svelte.ts";
  import ConfirmInline from "./ConfirmInline.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import { cardTitle } from "$lib/campaign-board.ts";
  import {
    taskDescription,
    handle,
    pageOfLocator,
    isSegmentTask,
    segmentOfLocator,
  } from "$lib/campaign-graph.ts";
  import type { Logins } from "$lib/campaign-graph.ts";
  import {
    nextTaskId,
    taskStarted,
    withSegmentDependencies,
  } from "$lib/campaign-plan.ts";
  import { dependenciesOf } from "$lib/campaign-tables.ts";
  import type {
    HistoryRow,
    LockRow,
    StateRow,
    TaskRow,
    ParsedState,
    PieceNames,
  } from "$lib/campaign-tables.ts";

  let {
    taskDefs,
    rows,
    validationColumns,
    locks,
    history,
    logins,
    pieceNames,
    busy,
    onsave,
    oncancel,
  }: {
    taskDefs: TaskRow[];
    rows: StateRow[];
    validationColumns: string[];
    locks: LockRow[];
    /** history.csv: a new task takes no id it names. */
    history: HistoryRow[];
    logins: Logins;
    pieceNames: PieceNames;
    busy: boolean;
    /** The edited task table and the one the editor opened with. */
    onsave: (tasks: TaskRow[], base: TaskRow[]) => void;
    oncancel: () => void;
  } = $props();

  /** One task with its subtask rows — the unit the editor moves and removes. */
  interface Group {
    task: TaskRow;
    subs: TaskRow[];
    editable: boolean;
  }

  const parsedState: ParsedState = $derived({
    header: [],
    validationColumns,
    rows,
  });

  // The draft: a deep copy of the task table, grouped, taken once on entry.
  let groups = $state<Group[]>(buildDraft());
  // The task table the draft was taken from; the save is refused when the
  // campaign's has changed since.
  const base = untrack(() => taskDefs);
  const flatRows = (gs: Group[]) => gs.flatMap((g) => [g.task, ...g.subs]);
  const entered = JSON.stringify(flatRows(untrack(() => groups)));
  const edited = $derived(JSON.stringify(flatRows(groups)) !== entered);
  // Leaving with edits not saved asks first.
  let askingDiscard = $state(false);
  /** Leave the editor: at once without edits, else after the question. */
  export function close() {
    if (edited) askingDiscard = true;
    else oncancel();
  }
  function buildDraft(): Group[] {
    return taskDefs
      .filter((t) => t.subtask_id === "")
      .map((t) => ({
        task: { ...t },
        subs: taskDefs
          .filter((s) => s.task_id === t.task_id && s.subtask_id !== "")
          .map((s) => ({ ...s })),
        editable: !taskStarted(parsedState, locks, history, t.task_id),
      }));
  }

  const fragments = $derived([
    ...new Set(taskDefs.map((t) => t.fragment).filter(Boolean)),
  ]);

  /** A task's state, in the board's words. */
  const statusOf = (task: string): string => {
    const row = rows.find((r) => r.task_id === task && r.subtask_id === "");
    const lock = locks.find(
      (l) => l.task_id === task && l.subtask_id === "" && l.kind === "encoding",
    );
    if (row?.status === "completed") return "done";
    if (row?.status === "validation_required") return "review";
    if (lock) return "encoding";
    return "open";
  };
  /** Who holds the task's encoding lock; empty without one. */
  const workerOf = (task: string): string => {
    const lock = locks.find((l) => l.task_id === task && l.kind === "encoding");
    return lock ? handle(logins, lock.user_id) : "";
  };
  const titleOf = (g: Group) =>
    g.task.fragment
      ? cardTitle(g.task.fragment, g.task.locator, pieceNames)
      : g.task.task_id;
  const sizeOf = (g: Group): string => {
    if (pageOfLocator(g.task.locator) !== null) return "1 page";
    if (
      g.task.locator === "measure-zones" ||
      g.task.locator === "omr-layout" ||
      g.task.locator === "staff-layout" ||
      g.task.locator === "staff-naming" ||
      g.task.locator === "encoding-align" ||
      g.task.locator === "segmentation"
    )
      return "all pages";
    if (segmentOfLocator(g.task.locator) !== null) return "1 segment";
    if (isSegmentTask(g.task.locator)) return "all segments";
    if (g.task.locator === "score-setup") return "score definition";
    return "whole file";
  };

  // Dependency edits keep the subtask rows aligned with their task row
  // (fragment and locator mirror it; a subtask never carries depends_on).
  function syncSubs(g: Group) {
    for (const s of g.subs) {
      s.fragment = g.task.fragment;
      s.locator = g.task.locator;
    }
  }

  function addTask() {
    const flat = groups.flatMap((g) => [g.task, ...g.subs]);
    const id = nextTaskId(flat, [
      ...taskDefs.map((t) => t.task_id),
      ...history.map((h) => h.task_id),
    ]);
    const fragment = fragments[0] ?? "sources/score.mei";
    groups = [
      ...groups,
      {
        task: {
          task_id: id,
          subtask_id: "",
          fragment,
          locator: "",
          allowlist: "",
          blocklist: "",
          depends_on: "",
        },
        subs: [
          {
            task_id: id,
            subtask_id: "S0001",
            fragment,
            locator: "",
            allowlist: "",
            blocklist: "",
            depends_on: "",
          },
        ],
        editable: true,
      },
    ];
  }

  function removeTask(index: number) {
    const { task_id: removed, depends_on } = groups[index].task;
    const inherited = dependenciesOf(depends_on);
    groups = groups.filter((_, i) => i !== index);
    // What depended on the removed task depends on what it depended on.
    for (const g of groups) {
      const deps = dependenciesOf(g.task.depends_on);
      if (deps.includes(removed))
        g.task.depends_on = [
          ...new Set(deps.flatMap((id) => (id === removed ? inherited : [id]))),
        ].join(" ");
    }
  }

  // The dependencies of segment tasks follow from the plan's tasks; saving
  // the plan sets them (savePlan).
  const dependsOn = $derived(
    new Map(
      withSegmentDependencies(
        flatRows(groups),
        (task) => !groups.find((g) => g.task.task_id === task)?.editable,
      )
        .filter((r) => r.subtask_id === "")
        .map((r) => [r.task_id, r.depends_on]),
    ),
  );
  /** The titles of the tasks a task depends on; an id without a task as it is. */
  const dependsOnTitles = (g: Group): string =>
    dependenciesOf(dependsOn.get(g.task.task_id))
      .map((id) => {
        const other = groups.find((o) => o.task.task_id === id);
        return other ? titleOf(other) : id;
      })
      .join(", ") || "—";

  function moveTask(from: number, to: number) {
    const n = groups.length;
    if (from === to || from < 0 || from >= n || to < 0 || to >= n) return;
    const next = [...groups];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    groups = next;
  }

  // Reordering by a task's handle (HandleReorder). A picked task is found
  // again by its id, so removing or moving a task keeps the pick.
  let rowList = $state<HTMLDivElement | null>(null);
  const reorder = new HandleReorder({
    rows: () => [...(rowList?.querySelectorAll<HTMLElement>(".prow") ?? [])],
    scroller: () => rowList,
    handle: (i) => rowList?.querySelectorAll<HTMLElement>(".grip")[i],
    count: () => groups.length,
    keyOf: (i) => groups[i].task.task_id,
    move: moveTask,
  });
  const handleTitle = (i: number) =>
    reorder.picked < 0
      ? "Drag to move this task. Or click it, then click the task whose place it takes. The arrow keys move it up and down."
      : reorder.picked === i
        ? "Click again to leave this task where it is."
        : `Click to move task ${groups[reorder.picked].task.task_id} here.`;

  const save = () => onsave(flatRows(groups), base);
</script>

<div class="plan">
  <div class="phead">
    <span class="grouplabel"
      >Task plan <span class="countpill">{groups.length}</span></span
    >
    <span class="pmode">● Editing the plan</span>
    <span class="pnote">Changes only touch tasks nobody has worked on yet.</span
    >
    <span class="pspacer"></span>
    {#if askingDiscard}
      <ConfirmInline
        question="Discard the changes to the plan?"
        confirm="Discard changes"
        onconfirm={oncancel}
        oncancel={() => (askingDiscard = false)}
      />
    {:else}
      <button type="button" class="btn" onclick={close} disabled={busy}
        >Cancel</button
      >
    {/if}
    <button type="button" class="btn" onclick={addTask} disabled={busy}
      ><Icon name="plus" />Add task</button
    >
    <button type="button" class="btn btn-primary" onclick={save} disabled={busy}
      >Save the plan</button
    >
  </div>
  <div class="grouplabel prow phrow">
    <span></span><span>Task</span><span>Type</span><span>Size</span><span
      >Depends on</span
    ><span>Status</span><span></span>
  </div>
  <div class="pbody" bind:this={rowList}>
    {#each groups as g, i (g.task.task_id)}
      {@const status = statusOf(g.task.task_id)}
      <div
        class="prow"
        class:locked={!g.editable}
        class:dragged={reorder.dragging === i && reorder.picked < 0}
        class:picked={reorder.picked === i}
        role="row"
        tabindex="-1"
      >
        <button
          type="button"
          class="grip"
          class:target={reorder.picked >= 0 && reorder.picked !== i}
          aria-label={`Task ${g.task.task_id}: move`}
          aria-pressed={reorder.picked === i}
          title={handleTitle(i)}
          onpointerdown={(e) => reorder.down(i, e)}
          onpointermove={(e) => reorder.pointerMove(e)}
          onpointerup={() => reorder.up()}
          onpointercancel={() => reorder.up()}
          onclick={() => reorder.click(i)}
          onkeydown={(e) => reorder.key(i, e)}><Icon name="grip" /></button
        >
        <div class="pcell-task">
          {#if g.editable}
            <div class="ptitle">{titleOf(g)}</div>
            <div class="psub">
              <select
                class="pselect"
                bind:value={g.task.fragment}
                onchange={() => syncSubs(g)}
                aria-label="Score file"
              >
                {#each fragments as fr (fr)}
                  <option value={fr}
                    >{pieceNames[fr] ? `${pieceNames[fr]} — ${fr}` : fr}</option
                  >
                {/each}
                {#if !fragments.includes(g.task.fragment)}
                  <option value={g.task.fragment}>{g.task.fragment}</option>
                {/if}
              </select>
              <input
                class="pinput mono"
                bind:value={g.task.locator}
                oninput={() => syncSubs(g)}
                placeholder="whole file"
                aria-label="Locator (empty = whole file, surface-N, or setup/segment locator)"
                title="Which part of the file the task addresses: empty for the whole file, which a piece with page or segment tasks does not take, surface-N for one page, or a setup/segment locator such as segmentation, repeats, scoredef or segment-id."
              />
            </div>
          {:else}
            <div class="ptitle">
              {titleOf(g)}
            </div>
            <div class="psub muted">
              <span class="mono">{g.task.task_id}</span>
              {#if workerOf(g.task.task_id)}
                · locked while {workerOf(g.task.task_id)} works on it
              {/if}
            </div>
          {/if}
        </div>
        <span class="ptype">{taskDescription(g.task.locator)}</span>
        <span class="psize"
          >{sizeOf(g)}{#if !g.editable}<span class="lockmark"
              >{" · locked"}</span
            >{/if}</span
        >
        <div class="pdep">
          {#if g.editable && isSegmentTask(g.task.locator)}
            <span
              class="muted"
              title="The tasks of a segment always wait for the tasks set up before them."
              >{dependsOnTitles(g)}</span
            >
          {:else if g.editable}
            <select
              class="pselect"
              bind:value={g.task.depends_on}
              aria-label="Depends on"
            >
              <option value="">—</option>
              {#if dependenciesOf(g.task.depends_on).length > 1}
                <option value={g.task.depends_on}
                  >{dependenciesOf(g.task.depends_on).join(", ")}</option
                >
              {/if}
              {#each groups as other (other.task.task_id)}
                {#if other.task.task_id !== g.task.task_id}
                  <option value={other.task.task_id}
                    >{titleOf(other)} ({other.task.task_id})</option
                  >
                {/if}
              {/each}
            </select>
          {:else}
            <span class="muted">{dependsOnTitles(g)}</span>
          {/if}
        </div>
        <span class="chip pstatus">{status}</span>
        <span class="pact">
          {#if g.editable}
            <button
              type="button"
              class="btn btn-icon btn-small btn-danger"
              aria-label="Remove task"
              title="Remove this task"
              onclick={() => removeTask(i)}
              disabled={busy}><Icon name="trash" /></button
            >
          {/if}
        </span>
      </div>
    {/each}
    <div class="pfoot">
      Completed and claimed tasks are shown greyed and cannot be edited; they
      free up when their claim is released.
    </div>
  </div>
</div>

<style>
  .plan {
    flex: 1;
    min-height: 0;
    margin: 0 32px 16px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 14px;
    box-shadow: var(--shadow);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .phead {
    height: 48px;
    flex: none;
    border-bottom: 1px solid var(--line);
    display: flex;
    align-items: center;
    padding: 0 16px;
    gap: 10px;
  }
  .pmode {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--info);
    background: var(--info-bg);
    border: 1px solid var(--info-line);
    border-radius: 999px;
    line-height: 1;
    padding: 4px 10px;
  }
  .pnote {
    font-size: 11.5px;
    color: var(--ink-faint);
  }
  .pspacer {
    flex: 1;
  }
  .prow {
    display: grid;
    grid-template-columns: 28px minmax(200px, 1fr) 150px 110px 250px 130px 80px;
    gap: 12px;
    align-items: center;
    padding: 10px 16px;
    border-bottom: 1px solid var(--bg-tint);
  }
  .phrow {
    background: var(--bg-alt);
    border-bottom: 1px solid var(--line);
    padding: 8px 16px;
  }
  .pbody {
    flex: 1;
    overflow: auto;
  }
  .prow.locked {
    opacity: 0.65;
  }
  .prow.picked {
    background: var(--accent-tint-strong);
    outline: 1.5px solid var(--accent);
  }
  .prow .grip {
    justify-self: center;
  }
  .ptitle {
    font-size: 13.5px;
    font-weight: 600;
  }
  .psub {
    display: flex;
    gap: 6px;
    margin-top: 4px;
    align-items: center;
  }
  .psub.muted,
  .muted {
    font-size: 11.5px;
  }
  .pselect,
  .pinput {
    font: 400 11.5px var(--font);
    color: var(--ink);
    background: var(--bg);
    border: 1px solid var(--line-input);
    border-radius: 6px;
    padding: 3px 6px;
    min-width: 0;
  }
  .pselect {
    max-width: 210px;
  }
  .pinput {
    width: 165px;
    max-width: 100%;
  }
  .ptype,
  .psize {
    font-size: 12px;
    color: var(--ink-soft);
  }
  .lockmark {
    color: var(--ink-faint);
  }
  .pstatus {
    justify-self: start;
  }
  .pact {
    text-align: right;
  }
  .pfoot {
    padding: 10px 16px;
    font-size: 12px;
    color: var(--ink-faint);
  }
</style>
