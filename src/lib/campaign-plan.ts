// Plan editing: pure decision logic for rewriting task.csv from the app's
// plan editor. Given the current tables and the proposed plan (the complete
// new task table, task rows with their subtask rows, in order), decide whether
// the rewrite is allowed and, if so, produce the matching state rows. Only
// untouched tasks — unclaimed, never encoded, no validation activity — may be
// added, removed, reordered or rewired; every started task must be carried
// over verbatim. No GitHub.

import { dependenciesOf, findRow, isPassVerdict } from "./campaign-tables.ts";
import {
  isDivided,
  isSegmentTask,
  knownLocator,
  pageOfLocator,
  segmentLocator,
  segmentOfLocator,
} from "./campaign-graph.ts";
import type {
  HistoryRow,
  LockRow,
  ParsedState,
  StateRow,
  TaskRow,
} from "./campaign-tables.ts";

/** Whether any work has touched the task: a claim, an encoding, or a verdict.
 * An encoding accepted earlier counts even after a failed review reset the
 * task's state rows: the score still holds it. */
export function taskStarted(
  state: ParsedState,
  locks: LockRow[],
  history: HistoryRow[],
  task: string,
): boolean {
  if (locks.some((l) => l.task_id === task)) return true;
  if (
    history.some(
      (h) =>
        h.task_id === task &&
        h.action === "submit_encoding" &&
        h.outcome === "accepted",
    )
  )
    return true;
  const row = findRow(state.rows, task, "");
  if (row && (row.status !== "encoding_required" || row.encoder !== ""))
    return true;
  return state.rows
    .filter((r) => r.task_id === task && r.subtask_id !== "")
    .some((r) =>
      state.validationColumns.some((c) => isPassVerdict(r[c] ?? "")),
    );
}

export type PlanResult =
  | { ok: true; stateRows: StateRow[] }
  | { ok: false; reason: string };

const reject = (reason: string): PlanResult => ({ ok: false, reason });

const groupIds = (rows: TaskRow[]): string[] => [
  ...new Set(rows.filter((r) => r.subtask_id === "").map((r) => r.task_id)),
];

const rowsOf = (rows: TaskRow[], task: string): TaskRow[] =>
  rows.filter((r) => r.task_id === task);

const sameRows = (a: TaskRow[], b: TaskRow[]): boolean =>
  a.length === b.length &&
  a.every((row, i) => {
    const other = b[i];
    return (
      row.task_id === other.task_id &&
      row.subtask_id === other.subtask_id &&
      row.fragment === other.fragment &&
      row.locator === other.locator &&
      row.allowlist === other.allowlist &&
      row.blocklist === other.blocklist &&
      row.depends_on === other.depends_on
    );
  });

/**
 * Validate a proposed plan against the current tables and build the state rows
 * that go with it: existing tasks keep their state rows (reordered to the
 * plan), new tasks start at encoding_required with pending subtasks and empty
 * validation cells.
 */
export function checkPlan(
  current: TaskRow[],
  state: ParsedState,
  locks: LockRow[],
  history: HistoryRow[],
  plan: TaskRow[],
): PlanResult {
  const planTasks = groupIds(plan);
  const currentTasks = groupIds(current);
  if (planTasks.length === 0) return reject("empty_plan");
  if (
    new Set(plan.map((r) => `${r.task_id}/${r.subtask_id}`)).size !==
    plan.length
  ) {
    return reject("duplicate_row");
  }

  // Every row needs a task row and a fragment; subtask rows need their task.
  for (const row of plan) {
    if (!row.task_id) return reject("missing_task_id");
    if (row.subtask_id === "" && !row.fragment)
      return reject("missing_fragment");
    if (row.subtask_id !== "" && !planTasks.includes(row.task_id))
      return reject("orphan_subtask");
  }

  // Dependencies must stay within the plan and free of cycles.
  const dependsOn = new Map(
    plan
      .filter((r) => r.subtask_id === "")
      .map((r) => [r.task_id, dependenciesOf(r.depends_on)]),
  );
  for (const deps of dependsOn.values())
    if (deps.some((dep) => !dependsOn.has(dep)))
      return reject("unknown_dependency");
  // A task reachable from itself is on a cycle. `clear` holds the tasks
  // already found to lead to none.
  const clear = new Set<string>();
  const onCycle = (task: string, trail: Set<string>): boolean => {
    if (trail.has(task)) return true;
    if (clear.has(task)) return false;
    trail.add(task);
    const found = (dependsOn.get(task) ?? []).some((dep) =>
      onCycle(dep, trail),
    );
    trail.delete(task);
    if (!found) clear.add(task);
    return found;
  };
  for (const task of dependsOn.keys())
    if (onCycle(task, new Set())) return reject("dependency_cycle");

  // Started tasks are untouchable: they must be carried over verbatim, in
  // particular they cannot be removed.
  for (const task of currentTasks) {
    if (!taskStarted(state, locks, history, task)) continue;
    if (!planTasks.includes(task)) return reject("task_in_progress");
    if (!sameRows(rowsOf(plan, task), rowsOf(current, task)))
      return reject("task_in_progress");
  }

  // The new state table: existing rows carried over in plan order, new tasks
  // starting fresh. The validation columns keep the current header.
  const empty = Object.fromEntries(state.validationColumns.map((c) => [c, ""]));
  const stateRows: StateRow[] = [];
  for (const row of plan) {
    const existing = findRow(state.rows, row.task_id, row.subtask_id);
    if (existing) {
      stateRows.push(existing);
    } else {
      stateRows.push({
        task_id: row.task_id,
        subtask_id: row.subtask_id,
        status: row.subtask_id === "" ? "encoding_required" : "pending",
        encoder: "",
        encoded_at: "",
        ...empty,
      });
    }
  }
  return { ok: true, stateRows };
}

/**
 * The next free `T####` id after every id the plan uses and every id in
 * `used` (the task ids history.csv names): the id of a dropped task, which
 * comments may still name, is not given out again. With the prefix "P", the
 * next free pre-task id `P####`.
 */
export function nextTaskId(
  rows: TaskRow[],
  used: Iterable<string> = [],
  prefix: "T" | "P" = "T",
): string {
  const max = [...rows.map((r) => r.task_id), ...used].reduce((n, id) => {
    const m = /^([TP])(\d+)$/.exec(id);
    return m?.[1] === prefix ? Math.max(n, Number(m[2])) : n;
  }, 0);
  return `${prefix}${String(max + 1).padStart(4, "0")}`;
}

/**
 * Rebuild one piece's page tasks (locator `surface-N`) for the pages that
 * carry measures, in page order: a page that already has a task keeps its
 * task id, so its comments and history stay with it; a page without one gets
 * the next free id (nextTaskId, past the ids `history` names); the tasks of pages
 * without measures are dropped. Each rebuilt task keeps the first existing
 * page task's dependency and subtask rows, except where the later page tasks
 * depend on the first one: then every rebuilt task after the first depends on
 * the first rebuilt task. A task outside the pages that depends on a dropped
 * page task depends on the first rebuilt task. Returns null — the tables stay
 * as they are — when the piece has no page tasks, when they already match, or
 * when the rewrite is not allowed (a page task has started, or a started task
 * depends on a dropped one).
 */
export function replanPageTasks(
  current: TaskRow[],
  state: ParsedState,
  locks: LockRow[],
  history: HistoryRow[],
  fragment: string,
  measuredSurfaces: string[],
): { tasks: TaskRow[]; stateRows: StateRow[] } | null {
  const isPageRow = (r: TaskRow) =>
    r.fragment === fragment && pageOfLocator(r.locator) !== null;
  const pageTasks = current.filter((r) => isPageRow(r) && r.subtask_id === "");
  if (pageTasks.length === 0 || measuredSurfaces.length === 0) return null;
  if (
    pageTasks.length === measuredSurfaces.length &&
    pageTasks.every((t, i) => t.locator === measuredSurfaces[i])
  )
    return null;

  const template = rowsOf(current, pageTasks[0].task_id);
  const ids = pageTasks.map((t) => t.task_id);
  const chained = pageTasks.slice(1).some((t) => t.depends_on === ids[0]);
  const idOf = new Map(pageTasks.map((t) => [t.locator, t.task_id]));
  const rebuilt: TaskRow[] = [];
  const used = history.map((h) => h.task_id);
  let firstId = "";
  measuredSurfaces.forEach((locator, i) => {
    const id = idOf.get(locator) ?? nextTaskId([...current, ...rebuilt], used);
    if (i === 0) firstId = id;
    for (const row of template) {
      const dependsOn =
        chained && i > 0 && row.subtask_id === "" ? firstId : row.depends_on;
      rebuilt.push({ ...row, task_id: id, locator, depends_on: dependsOn });
    }
  });

  const first = current.findIndex((r) => r.task_id === ids[0]);
  // A task outside the pages that depends on a dropped page task depends on
  // the first rebuilt task instead.
  const rebuiltIds = new Set(rebuilt.map((r) => r.task_id));
  const dropped = new Set(ids.filter((id) => !rebuiltIds.has(id)));
  const kept = current
    .filter((r) => !ids.includes(r.task_id))
    .map((r) =>
      dropped.has(r.depends_on) ? { ...r, depends_on: firstId } : r,
    );
  const at = current
    .slice(0, first)
    .filter((r) => !ids.includes(r.task_id)).length;
  const tasks = [...kept.slice(0, at), ...rebuilt, ...kept.slice(at)];
  const result = checkPlan(current, state, locks, history, tasks);
  return result.ok ? { tasks, stateRows: result.stateRows } : null;
}

/** Setup tasks whose submission is merged onto the campaign's score. */
const MERGED = new Set([
  "segmentation",
  "staff-layout",
  "staff-naming",
  "repeats",
  "scoredef",
]);

/**
 * The task the score definition of a piece waits for: the staff naming
 * where the piece has one, which gives the score its staves, else the
 * segmentation; '' without either. `tasks` are the piece's task rows.
 */
const beforeDefinition = (tasks: TaskRow[]): string =>
  ["staff-naming", "segmentation"]
    .map((locator) => tasks.find((r) => r.locator === locator)?.task_id)
    .find(Boolean) ?? "";

/**
 * The first task of an edited plan whose locator would have it replace other
 * tasks' work, or null. Read for every task that is new or whose locator or
 * score file differs from `current`: `unknown_locator` when the locator
 * addresses nothing, a segment the piece has no task of, or the repeats and
 * endings or the score definition of a piece not divided by segment;
 * `duplicate_locator` when another task of the piece has the same one;
 * `overlapping_locator` for a task of the whole file, whose submission
 * replaces the score, beside tasks of pages or segments, and for a page task
 * beside a task of the whole file or of segments.
 */
export function locatorProblem(
  current: TaskRow[],
  plan: TaskRow[],
): { task: string; reason: string } | null {
  const tasksOf = (rows: TaskRow[]) => rows.filter((r) => r.subtask_id === "");
  for (const row of tasksOf(plan)) {
    const { task_id: task, fragment, locator } = row;
    const before = findRow(current, task, "");
    if (before?.locator === locator && before.fragment === fragment) continue;
    const segment = segmentOfLocator(locator);
    const pieceHas = (test: (locator: string) => boolean) =>
      tasksOf(current).some((r) => r.fragment === fragment && test(r.locator));
    if (
      !knownLocator(locator) ||
      (segment !== null && !pieceHas((other) => other === locator)) ||
      (isSegmentTask(locator) && !pieceHas(isSegmentTask))
    )
      return { task, reason: "unknown_locator" };
    const others = tasksOf(plan)
      .filter((r) => r.fragment === fragment && r.task_id !== task)
      .map((r) => r.locator);
    if (others.includes(locator)) return { task, reason: "duplicate_locator" };
    if (segment !== null || MERGED.has(locator)) continue;
    const beside =
      pageOfLocator(locator) === null
        ? others
        : others.filter((other) => pageOfLocator(other) === null);
    if (
      isDivided(beside) ||
      (pageOfLocator(locator) !== null && others.includes(""))
    )
      return { task, reason: "overlapping_locator" };
  }
  return null;
}

/**
 * What the tasks of a piece divided by segment wait for, computed from the
 * piece's task rows `piece`: the repeats and endings for the segmentation,
 * the score definition for beforeDefinition, and an encoding for both; null
 * for any other locator and in a piece without a segmentation task. Where the
 * piece has no score definition task, an encoding waits for what that task
 * would wait for.
 */
function segmentDependencies(locator: string, piece: TaskRow[]): string | null {
  const idOf = (other: string) =>
    piece.find((r) => r.locator === other)?.task_id;
  const segmentation = idOf("segmentation");
  if (!segmentation) return null;
  if (locator === "repeats") return segmentation;
  if (locator === "scoredef") return beforeDefinition(piece);
  if (segmentOfLocator(locator) === null) return null;
  return [idOf("repeats"), idOf("scoredef") ?? beforeDefinition(piece)]
    .filter(Boolean)
    .join(" ");
}

/**
 * An edited plan with the dependencies its segment tasks need, as
 * planSegmentTasks gives them, computed from the tasks the plan holds
 * (segmentDependencies). A submission of a setup task is refused once a
 * segment holds notation, so an encoding must not start before them. Tasks
 * for which `started` holds are left as they are.
 */
export function withSegmentDependencies(
  plan: TaskRow[],
  started: (task: string) => boolean,
): TaskRow[] {
  return plan.map((row) => {
    if (row.subtask_id !== "" || started(row.task_id)) return row;
    const depends_on = segmentDependencies(
      row.locator,
      plan.filter((r) => r.subtask_id === "" && r.fragment === row.fragment),
    );
    return depends_on === null ? row : { ...row, depends_on };
  });
}

/** One larger segment of a piece as planSegmentTasks reads it. */
export interface PlannedSegment {
  /** The segment's xml:id (scoreSegments, mei-segments.ts). */
  id: string;
  /** A score definition starts in the segment. */
  definition: boolean;
}

/**
 * The task table of a campaign after the segmentation of one piece is
 * accepted. `segments` are the piece's larger segments in score order;
 * `segmentationTask` is the id of the piece's segmentation task.
 *
 * The piece gets a repeats and endings pre-task (locator `repeats`) that
 * depends on the segmentation task, a score definition pre-task (locator
 * `scoredef`) that depends on the staff naming task where the piece has one,
 * else on the segmentation task, and per segment an encoding task (locator
 * `segment-<xml:id>`) that depends on both.
 *
 * A task the piece already has keeps its id, and a started task is carried
 * over as it stands; a new pre-task gets the next free `P####` id and a new
 * encoding task the next free `T####` id (nextTaskId, past the ids `history`
 * names). Every new or rebuilt task gets the subtask rows of the segmentation
 * task.
 *
 * The piece's other tasks after the segmentation are dropped: its page tasks
 * (`surface-N`), its whole-file task (empty locator), its `score-setup`
 * task and the encoding tasks of segments that no longer exist. The tasks
 * stand after the piece's remaining rows: the repeats and endings, the score
 * definition, then the encoding tasks in score order.
 *
 * Not ok, and the tables stay as they are: `no_segments`;
 * `duplicate_segment`; `no_first_definition` when the first segment has no
 * score definition; `unknown_dependency` when the piece has no task
 * `segmentationTask`; and when the rewrite is not allowed (checkPlan), among
 * others `task_in_progress` when a task to drop has started and
 * `unknown_dependency` when a task that stays depends on a dropped one.
 */
export function planSegmentTasks(
  current: TaskRow[],
  state: ParsedState,
  locks: LockRow[],
  history: HistoryRow[],
  fragment: string,
  segments: PlannedSegment[],
  segmentationTask: string,
):
  | { ok: true; tasks: TaskRow[]; stateRows: StateRow[] }
  | { ok: false; reason: string } {
  if (segments.length === 0) return { ok: false, reason: "no_segments" };
  if (new Set(segments.map((s) => s.id)).size !== segments.length)
    return { ok: false, reason: "duplicate_segment" };
  if (!segments[0].definition)
    return { ok: false, reason: "no_first_definition" };
  if (
    !current.some(
      (r) =>
        r.task_id === segmentationTask &&
        r.subtask_id === "" &&
        r.fragment === fragment,
    )
  )
    return { ok: false, reason: "unknown_dependency" };
  const isSegmentRow = (r: TaskRow) => isSegmentTask(r.locator);
  // What goes: the piece's score setup, its encoding tasks by page or whole
  // file, and its segment tasks, which are built again below.
  const isReplaced = (r: TaskRow) =>
    r.fragment === fragment &&
    (isSegmentRow(r) ||
      r.locator === "" ||
      r.locator === "score-setup" ||
      pageOfLocator(r.locator) !== null);
  const kept = current.filter((r) => !isReplaced(r));
  const existing = new Map(
    current
      .filter(
        (r) =>
          r.fragment === fragment && isSegmentRow(r) && r.subtask_id === "",
      )
      .map((r) => [r.locator, r.task_id]),
  );
  const subtasks = rowsOf(current, segmentationTask).filter(
    (r) => r.subtask_id !== "",
  );
  const used = history.map((h) => h.task_id);
  const built: TaskRow[] = [];
  const build = (
    locator: string,
    prefix: "T" | "P",
    dependsOn: string,
  ): string => {
    const had = existing.get(locator);
    const id = had ?? nextTaskId([...current, ...built], used, prefix);
    if (had && taskStarted(state, locks, history, had)) {
      built.push(...rowsOf(current, had));
      return id;
    }
    for (const row of [
      { subtask_id: "", depends_on: dependsOn },
      ...subtasks.map((r) => ({ subtask_id: r.subtask_id, depends_on: "" })),
    ])
      built.push({
        task_id: id,
        fragment,
        locator,
        allowlist: "",
        blocklist: "",
        ...row,
      });
    return id;
  };
  const setup = kept.filter(
    (r) => r.fragment === fragment && r.subtask_id === "",
  );
  const repeats = build("repeats", "P", segmentationTask);
  const definition = build(
    "scoredef",
    "P",
    beforeDefinition(setup) || segmentationTask,
  );
  for (const s of segments)
    build(segmentLocator(s.id), "T", `${repeats} ${definition}`);

  const last = kept.map((r) => r.fragment).lastIndexOf(fragment);
  const at = last < 0 ? kept.length : last + 1;
  const tasks = [...kept.slice(0, at), ...built, ...kept.slice(at)];
  const result = checkPlan(current, state, locks, history, tasks);
  return result.ok ? { ok: true, tasks, stateRows: result.stateRows } : result;
}
