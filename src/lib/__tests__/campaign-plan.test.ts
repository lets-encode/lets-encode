import { test } from "node:test";
import assert from "node:assert/strict";

import {
  parseTaskCsv,
  parseStateCsv,
  parseLockCsv,
} from "../campaign-tables.ts";
import type { HistoryRow, TaskRow } from "../campaign-tables.ts";
import {
  checkPlan,
  locatorProblem,
  nextTaskId,
  planSegmentTasks,
  replanPageTasks,
  taskStarted,
  withSegmentDependencies,
} from "../campaign-plan.ts";

const STATE_HEADER =
  "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n";
const TASK_HEADER =
  "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n";
const LOCK_HEADER = "task_id,subtask_id,user_id,timestamp,kind,expires\n";

const twoTasks = parseTaskCsv(
  TASK_HEADER +
    "T0001,,sources/score.mei,surface-1,,,\n" +
    "T0001,S0001,sources/score.mei,surface-1,,,\n" +
    "T0002,,sources/score.mei,surface-2,,,T0001\n" +
    "T0002,S0001,sources/score.mei,surface-2,,,\n",
);
const freshState = parseStateCsv(
  STATE_HEADER +
    "T0001,,encoding_required,,,\n" +
    "T0001,S0001,pending,,,\n" +
    "T0002,,encoding_required,,,\n" +
    "T0002,S0001,pending,,,\n",
);
const startedState = parseStateCsv(
  STATE_HEADER +
    "T0001,,validation_required,42,2026-07-01T09:00:00Z,\n" +
    "T0001,S0001,validation_required,,,\n" +
    "T0002,,encoding_required,,,\n" +
    "T0002,S0001,pending,,,\n",
);
const encodingLock = parseLockCsv(
  LOCK_HEADER + "T0001,,42,2026-07-01T09:00:00Z,encoding\n",
);

const copy = (rows: TaskRow[]): TaskRow[] => rows.map((r) => ({ ...r }));
const row = (
  task_id: string,
  subtask_id: string,
  locator: string,
  depends_on: string,
): TaskRow => ({
  task_id,
  subtask_id,
  fragment: "sources/score.mei",
  locator,
  allowlist: "",
  blocklist: "",
  depends_on,
});

const historyRow = (
  task_id: string,
  action: string,
  outcome: string,
): HistoryRow => ({
  timestamp: "2026-07-01T09:00:00Z",
  task_id,
  subtask_id: "",
  user_id: "42",
  action,
  outcome,
  detail: "",
});

test("taskStarted: untouched, locked, and encoded tasks", () => {
  assert.equal(taskStarted(freshState, [], [], "T0001"), false);
  assert.equal(taskStarted(freshState, encodingLock, [], "T0001"), true);
  assert.equal(taskStarted(startedState, [], [], "T0001"), true);
});

test("taskStarted: a task reset by a failed review after an accepted encoding counts as started", () => {
  const accepted = [historyRow("T0001", "submit_encoding", "accepted")];
  assert.equal(taskStarted(freshState, [], accepted, "T0001"), true);
  assert.equal(
    taskStarted(
      freshState,
      [],
      [historyRow("T0001", "submit_encoding", "rejected")],
      "T0001",
    ),
    false,
  );
  const removed = copy(twoTasks).filter((r) => r.task_id !== "T0001");
  removed[0].depends_on = "";
  assert.deepEqual(checkPlan(twoTasks, freshState, [], accepted, removed), {
    ok: false,
    reason: "task_in_progress",
  });
});

test("a fresh plan may reorder, rewire, remove and add tasks", () => {
  const plan = copy(twoTasks);
  plan[2].depends_on = ""; // unwire T0002 from T0001
  const v = checkPlan(twoTasks, freshState, [], [], plan);
  assert.equal(v.ok, true);
});

test("state rows follow the plan: kept rows carried over, new tasks start fresh", () => {
  const plan = copy(twoTasks).concat([
    row("T0003", "", "surface-3", "T0002"),
    row("T0003", "S0001", "surface-3", ""),
  ]);
  const v = checkPlan(twoTasks, startedState, [], [], plan);
  assert.equal(v.ok, true);
  if (!v.ok) return;
  assert.equal(v.stateRows.length, 6);
  // The encoded task keeps its state row untouched.
  assert.equal(v.stateRows[0].status, "validation_required");
  assert.equal(v.stateRows[0].encoder, "42");
  // The new task starts at encoding_required with a pending subtask.
  assert.equal(v.stateRows[4].status, "encoding_required");
  assert.equal(v.stateRows[5].status, "pending");
  assert.equal(v.stateRows[5].validate_status_1, "");
});

test("removing or editing a started task is rejected", () => {
  // Removed: only T0002 remains.
  const removed = copy(twoTasks).filter((r) => r.task_id !== "T0001");
  removed[0].depends_on = "";
  assert.deepEqual(checkPlan(twoTasks, startedState, [], [], removed), {
    ok: false,
    reason: "task_in_progress",
  });
  // Edited: the started task's locator changes.
  const edited = copy(twoTasks);
  edited[0].locator = "surface-9";
  assert.deepEqual(checkPlan(twoTasks, startedState, [], [], edited), {
    ok: false,
    reason: "task_in_progress",
  });
  // A lock alone also counts as started.
  assert.deepEqual(checkPlan(twoTasks, freshState, encodingLock, [], removed), {
    ok: false,
    reason: "task_in_progress",
  });
});

test("dependency validation: unknown targets and cycles are rejected", () => {
  const unknown = copy(twoTasks);
  unknown[2].depends_on = "T0009";
  assert.deepEqual(checkPlan(twoTasks, freshState, [], [], unknown), {
    ok: false,
    reason: "unknown_dependency",
  });
  const cycle = copy(twoTasks);
  cycle[0].depends_on = "T0002"; // T0001 → T0002 → T0001
  assert.deepEqual(checkPlan(twoTasks, freshState, [], [], cycle), {
    ok: false,
    reason: "dependency_cycle",
  });
  const self = copy(twoTasks);
  self[0].depends_on = "T0001";
  assert.deepEqual(checkPlan(twoTasks, freshState, [], [], self), {
    ok: false,
    reason: "dependency_cycle",
  });
});

test("structural validation: empty plans, duplicates and orphans are rejected", () => {
  assert.deepEqual(checkPlan(twoTasks, freshState, [], [], []), {
    ok: false,
    reason: "empty_plan",
  });
  const dupe = copy(twoTasks).concat([{ ...twoTasks[0] }]);
  assert.deepEqual(checkPlan(twoTasks, freshState, [], [], dupe), {
    ok: false,
    reason: "duplicate_row",
  });
  const orphan = copy(twoTasks).concat([row("T0009", "S0001", "", "")]);
  assert.deepEqual(checkPlan(twoTasks, freshState, [], [], orphan), {
    ok: false,
    reason: "orphan_subtask",
  });
});

test("nextTaskId continues after the highest T#### in use", () => {
  assert.equal(nextTaskId(twoTasks), "T0003");
  assert.equal(nextTaskId([]), "T0001");
  const withPre = parseTaskCsv(
    TASK_HEADER + "P0001,,sources/score.mei,measure-zones,,,\n",
  );
  assert.equal(nextTaskId(withPre), "T0001");
});

test("nextTaskId skips the ids the history names", () => {
  assert.equal(nextTaskId(twoTasks, ["T0005", "", "P0001"]), "T0006");
});

const pieceTasks = parseTaskCsv(
  TASK_HEADER +
    "P0001,,sources/score.mei,omr-layout,,,\n" +
    "P0001,S0001,sources/score.mei,omr-layout,,,\n" +
    "P0002,,sources/score.mei,score-setup,,,P0001\n" +
    "P0002,S0001,sources/score.mei,score-setup,,,\n" +
    "T0001,,sources/score.mei,surface-1,,,P0002\n" +
    "T0001,S0001,sources/score.mei,surface-1,,,\n" +
    "T0002,,sources/score.mei,surface-2,,,P0002\n" +
    "T0002,S0001,sources/score.mei,surface-2,,,\n" +
    "T0003,,sources/score.mei,surface-3,,,P0002\n" +
    "T0003,S0001,sources/score.mei,surface-3,,,\n" +
    "T0004,,sources/other.mei,,,,\n" +
    "T0004,S0001,sources/other.mei,,,,\n",
);
const pieceState = parseStateCsv(
  STATE_HEADER +
    "P0001,,validation_required,42,2026-07-01T09:00:00Z,\n" +
    "P0001,S0001,validation_required,,,\n" +
    "P0002,,encoding_required,,,\n" +
    "P0002,S0001,pending,,,\n" +
    ["T0001", "T0002", "T0003", "T0004"]
      .map((t) => `${t},,encoding_required,,,\n${t},S0001,pending,,,\n`)
      .join(""),
);
const locatorsOf = (rows: TaskRow[]) =>
  rows
    .filter((r) => r.subtask_id === "")
    .map((r) => `${r.task_id}:${r.locator}`);

test("replanPageTasks: a page without measures gets no task, the other pages keep their task ids", () => {
  const r = replanPageTasks(
    pieceTasks,
    pieceState,
    [],
    [],
    "sources/score.mei",
    ["surface-2", "surface-3"],
  );
  assert.ok(r);
  assert.deepEqual(locatorsOf(r.tasks), [
    "P0001:omr-layout",
    "P0002:score-setup",
    "T0002:surface-2",
    "T0003:surface-3",
    "T0004:",
  ]);
  assert.equal(r.tasks.find((t) => t.task_id === "T0002")?.depends_on, "P0002");
  assert.deepEqual(
    r.stateRows.map((row) => `${row.task_id}/${row.subtask_id}`),
    r.tasks.map((row) => `${row.task_id}/${row.subtask_id}`),
  );
});

test("replanPageTasks: an extra measured page gets the next free id", () => {
  const r = replanPageTasks(
    pieceTasks,
    pieceState,
    [],
    [],
    "sources/score.mei",
    ["surface-1", "surface-2", "surface-3", "surface-4"],
  );
  assert.ok(r);
  assert.deepEqual(locatorsOf(r.tasks).slice(2), [
    "T0001:surface-1",
    "T0002:surface-2",
    "T0003:surface-3",
    "T0005:surface-4",
    "T0004:",
  ]);
});

test("replanPageTasks: dropping a middle page leaves the later pages' task ids", () => {
  const r = replanPageTasks(
    pieceTasks,
    pieceState,
    [],
    [],
    "sources/score.mei",
    ["surface-1", "surface-3"],
  );
  assert.ok(r);
  assert.deepEqual(locatorsOf(r.tasks).slice(2), [
    "T0001:surface-1",
    "T0003:surface-3",
    "T0004:",
  ]);
});

test("replanPageTasks: an extra page takes no id of a dropped task the history names", () => {
  const r = replanPageTasks(
    pieceTasks,
    pieceState,
    [],
    [historyRow("T0006", "submit_encoding", "rejected")],
    "sources/score.mei",
    ["surface-1", "surface-2", "surface-3", "surface-4"],
  );
  assert.ok(r);
  assert.equal(locatorsOf(r.tasks)[5], "T0007:surface-4");
});

test("replanPageTasks: page tasks chained to the first page task stay chained", () => {
  const chained = parseTaskCsv(
    TASK_HEADER +
      "P0001,,sources/score.mei,omr-layout,,,\n" +
      "P0001,S0001,sources/score.mei,omr-layout,,,\n" +
      "T0001,,sources/score.mei,surface-1,,,P0001\n" +
      "T0001,S0001,sources/score.mei,surface-1,,,\n" +
      "T0002,,sources/score.mei,surface-2,,,T0001\n" +
      "T0002,S0001,sources/score.mei,surface-2,,,\n" +
      "T0003,,sources/score.mei,surface-3,,,T0001\n" +
      "T0003,S0001,sources/score.mei,surface-3,,,\n",
  );
  const state = parseStateCsv(
    STATE_HEADER +
      "P0001,,validation_required,42,2026-07-01T09:00:00Z,\n" +
      "P0001,S0001,validation_required,,,\n" +
      ["T0001", "T0002", "T0003"]
        .map((t) => `${t},,encoding_required,,,\n${t},S0001,pending,,,\n`)
        .join(""),
  );
  const r = replanPageTasks(chained, state, [], [], "sources/score.mei", [
    "surface-2",
    "surface-3",
    "surface-4",
  ]);
  assert.ok(r);
  assert.deepEqual(
    r.tasks
      .filter((t) => t.subtask_id === "")
      .map((t) => `${t.task_id}:${t.locator}:${t.depends_on}`),
    [
      "P0001:omr-layout:",
      "T0002:surface-2:P0001",
      "T0003:surface-3:T0002",
      "T0004:surface-4:T0002",
    ],
  );
  assert.ok(
    r.tasks
      .filter((t) => t.subtask_id !== "")
      .every((t) => t.depends_on === ""),
  );
});

// The piece's page tasks with T0010, a task outside the pages, depending on
// page task `dependency`.
const withOutsideDependent = (dependency: string) => ({
  tasks: parseTaskCsv(
    TASK_HEADER +
      "T0001,,sources/score.mei,surface-1,,,\n" +
      "T0002,,sources/score.mei,surface-2,,,\n" +
      "T0003,,sources/score.mei,surface-3,,,\n" +
      `T0010,,sources/other.mei,,,,${dependency}\n`,
  ),
  state: parseStateCsv(
    STATE_HEADER +
      ["T0001", "T0002", "T0003", "T0010"]
        .map((t) => `${t},,encoding_required,,,\n`)
        .join(""),
  ),
});

test("replanPageTasks: a task depending on a dropped first page depends on the first rebuilt page task", () => {
  const { tasks, state } = withOutsideDependent("T0001");
  const r = replanPageTasks(tasks, state, [], [], "sources/score.mei", [
    "surface-2",
    "surface-3",
  ]);
  assert.ok(r);
  assert.deepEqual(
    r.tasks.map((t) => `${t.task_id}:${t.locator}:${t.depends_on}`),
    ["T0002:surface-2:", "T0003:surface-3:", "T0010::T0002"],
  );
});

test("replanPageTasks: a task depending on a dropped later page depends on the first rebuilt page task", () => {
  const { tasks, state } = withOutsideDependent("T0002");
  const r = replanPageTasks(tasks, state, [], [], "sources/score.mei", [
    "surface-1",
    "surface-3",
  ]);
  assert.ok(r);
  assert.deepEqual(
    r.tasks.map((t) => `${t.task_id}:${t.locator}:${t.depends_on}`),
    ["T0001:surface-1:", "T0003:surface-3:", "T0010::T0001"],
  );
});

test("replanPageTasks: matching or started page tasks are left as they are", () => {
  const same = ["surface-1", "surface-2", "surface-3"];
  assert.equal(
    replanPageTasks(pieceTasks, pieceState, [], [], "sources/score.mei", same),
    null,
  );
  const claimed = parseLockCsv(
    LOCK_HEADER + "T0001,,42,2026-07-01T09:00:00Z,encoding\n",
  );
  assert.equal(
    replanPageTasks(pieceTasks, pieceState, claimed, [], "sources/score.mei", [
      "surface-2",
    ]),
    null,
  );
});

test("nextTaskId with the prefix P continues after the highest P####", () => {
  assert.equal(nextTaskId(pieceTasks, ["P0007", "T0009"], "P"), "P0008");
  assert.equal(nextTaskId(pieceTasks, [], "P"), "P0003");
  assert.equal(nextTaskId(pieceTasks, ["P0007"]), "T0005");
});

// A piece after its segmentation: measure correction and segmentation, with
// a score setup and page tasks as a plan edited by hand may have them; a
// second piece beside it.
const SCORE = "sources/score.mei";
const segmentedTasks = parseTaskCsv(
  TASK_HEADER +
    `P0001,,${SCORE},measure-zones,,,\n` +
    `P0001,S0001,${SCORE},measure-zones,,,\n` +
    `P0002,,${SCORE},segmentation,,,P0001\n` +
    `P0002,S0001,${SCORE},segmentation,,,\n` +
    `P0003,,${SCORE},score-setup,,,P0002\n` +
    `P0003,S0001,${SCORE},score-setup,,,\n` +
    `T0001,,${SCORE},surface-1,,,P0003\n` +
    `T0001,S0001,${SCORE},surface-1,,,\n` +
    `T0002,,${SCORE},surface-2,,,P0003\n` +
    `T0002,S0001,${SCORE},surface-2,,,\n` +
    "P0004,,sources/other.mei,measure-zones,,,\n" +
    "P0004,S0001,sources/other.mei,measure-zones,,,\n" +
    "T0003,,sources/other.mei,surface-1,,,P0004\n" +
    "T0003,S0001,sources/other.mei,surface-1,,,\n",
);
const stateOf = (tasks: TaskRow[], started: string[] = []) =>
  parseStateCsv(
    STATE_HEADER +
      tasks
        .map((t) =>
          t.subtask_id !== ""
            ? `${t.task_id},${t.subtask_id},pending,,,\n`
            : started.includes(t.task_id)
              ? `${t.task_id},,validation_required,42,2026-07-01T09:00:00Z,\n`
              : `${t.task_id},,encoding_required,,,\n`,
        )
        .join(""),
  );
const planned = (rows: TaskRow[]) =>
  rows
    .filter((r) => r.subtask_id === "")
    .map((r) => `${r.task_id}:${r.locator}:${r.depends_on}`);
// The segments of the piece: a movement, then a movement of two sections.
// The first two start a score definition.
const S1 = "mdiv-1";
const S2 = "section-2-1";
const S3 = "section-2-2";
const S4 = "section-2-3";
const segs = (...list: [string, boolean][]) =>
  list.map(([id, definition]) => ({ id, definition }));
const threeSegments = segs([S1, true], [S2, true], [S3, false]);
const planPiece = (
  tasks: TaskRow[],
  segments: { id: string; definition: boolean }[],
  started: string[] = [],
  segmentation = "P0002",
  history: HistoryRow[] = [],
) =>
  planSegmentTasks(
    tasks,
    stateOf(tasks, started),
    [],
    history,
    SCORE,
    segments,
    segmentation,
  );

test("planSegmentTasks: per segment a repeats and endings task, a score definition task where one starts, and an encoding task that waits for both", () => {
  const r = planPiece(segmentedTasks, threeSegments, ["P0001", "P0002"]);
  assert.ok(r.ok);
  // The score setup and the page tasks are gone; the other piece's rows are
  // as they were.
  assert.deepEqual(planned(r.tasks), [
    "P0001:measure-zones:",
    "P0002:segmentation:P0001",
    `P0005:repeats-${S1}:P0002`,
    `P0006:repeats-${S2}:P0002`,
    `P0007:repeats-${S3}:P0002`,
    // The chain of score definition tasks.
    `P0008:scoredef-${S1}:P0002`,
    `P0009:scoredef-${S2}:P0008`,
    `T0004:segment-${S1}:P0005 P0008`,
    `T0005:segment-${S2}:P0006 P0009`,
    // No definition starts in S3: its encoding waits for the one before it.
    `T0006:segment-${S3}:P0007 P0009`,
    "P0004:measure-zones:",
    "T0003:surface-1:P0004",
  ]);
  assert.deepEqual(
    r.tasks.filter((t) => t.fragment !== SCORE),
    segmentedTasks.filter((t) => t.fragment !== SCORE),
  );
  // Every task has its subtask row, and a state row per task row.
  assert.deepEqual(
    r.tasks.filter((t) => t.task_id === "T0005"),
    [
      row("T0005", "", `segment-${S2}`, "P0006 P0009"),
      row("T0005", "S0001", `segment-${S2}`, ""),
    ],
  );
  assert.deepEqual(
    r.stateRows.map((s) => `${s.task_id}/${s.subtask_id}`),
    r.tasks.map((t) => `${t.task_id}/${t.subtask_id}`),
  );
  assert.equal(
    r.stateRows.find((s) => s.task_id === "P0009" && s.subtask_id === "")
      ?.status,
    "encoding_required",
  );
  // The same segments again give the same table.
  const again = planSegmentTasks(
    r.tasks,
    { ...stateOf(r.tasks), rows: r.stateRows },
    [],
    [],
    SCORE,
    threeSegments,
    "P0002",
  );
  assert.ok(again.ok);
  assert.deepEqual(again.tasks, r.tasks);
});

test("planSegmentTasks: ids the history names are not given out again", () => {
  const r = planPiece(segmentedTasks, segs(["A", true]), [], "P0002", [
    historyRow("P0009", "claim", "accepted"),
    historyRow("T0020", "claim", "accepted"),
  ]);
  assert.ok(r.ok);
  assert.deepEqual(planned(r.tasks).slice(2, 5), [
    "P0010:repeats-A:P0002",
    "P0011:scoredef-A:P0002",
    "T0021:segment-A:P0010 P0011",
  ]);
});

test("planSegmentTasks: after a changed segmentation a started repeats and endings task is carried over as it stands, the others are rebuilt", () => {
  const first = planPiece(segmentedTasks, threeSegments);
  assert.ok(first.ok);
  // The plan was edited by hand since: the repeats and endings task of S2
  // waits for the measure correction, and it was submitted.
  const edited = first.tasks.map((t) =>
    t.task_id === "P0006" && t.subtask_id === ""
      ? { ...t, depends_on: "P0001" }
      : t,
  );
  // S4 is added after S3.
  const r = planPiece(
    edited,
    segs([S1, true], [S2, true], [S3, false], [S4, false]),
    ["P0006"],
  );
  assert.ok(r.ok);
  assert.deepEqual(planned(r.tasks).slice(2, 13), [
    `P0005:repeats-${S1}:P0002`,
    // Started: the row as it stood.
    `P0006:repeats-${S2}:P0001`,
    `P0007:repeats-${S3}:P0002`,
    `P0010:repeats-${S4}:P0002`,
    `P0008:scoredef-${S1}:P0002`,
    `P0009:scoredef-${S2}:P0008`,
    `T0004:segment-${S1}:P0005 P0008`,
    `T0005:segment-${S2}:P0006 P0009`,
    `T0006:segment-${S3}:P0007 P0009`,
    `T0007:segment-${S4}:P0010 P0009`,
    "P0004:measure-zones:",
  ]);
  assert.equal(
    r.stateRows.find((s) => s.task_id === "P0006" && s.subtask_id === "")
      ?.status,
    "validation_required",
  );

  // A segmentation without S2 would drop its started task: not allowed.
  assert.deepEqual(
    planPiece(edited, segs([S1, true], [S3, false]), ["P0006"]),
    { ok: false, reason: "task_in_progress" },
  );
  // Without the started task it is: the tasks of S2 go, and S3 follows the
  // score definition of S1.
  const dropped = planPiece(edited, segs([S1, true], [S3, false]));
  assert.ok(dropped.ok);
  assert.deepEqual(planned(dropped.tasks).slice(2, 7), [
    `P0005:repeats-${S1}:P0002`,
    `P0007:repeats-${S3}:P0002`,
    `P0008:scoredef-${S1}:P0002`,
    `T0004:segment-${S1}:P0005 P0008`,
    `T0006:segment-${S3}:P0007 P0008`,
  ]);
});

test("planSegmentTasks: a segment that gains or loses its score definition gains or loses its task", () => {
  const first = planPiece(segmentedTasks, threeSegments);
  assert.ok(first.ok);
  // The definition starts in S3 instead of S2.
  const moved = segs([S1, true], [S2, false], [S3, true]);
  const r = planPiece(first.tasks, moved);
  assert.ok(r.ok);
  assert.deepEqual(planned(r.tasks).slice(2, 10), [
    `P0005:repeats-${S1}:P0002`,
    `P0006:repeats-${S2}:P0002`,
    `P0007:repeats-${S3}:P0002`,
    `P0008:scoredef-${S1}:P0002`,
    `P0010:scoredef-${S3}:P0008`,
    `T0004:segment-${S1}:P0005 P0008`,
    `T0005:segment-${S2}:P0006 P0008`,
    `T0006:segment-${S3}:P0007 P0010`,
  ]);
  // The score definition of S2 has started: it cannot be dropped.
  assert.deepEqual(planPiece(first.tasks, moved, ["P0009"]), {
    ok: false,
    reason: "task_in_progress",
  });
});

test("planSegmentTasks refuses a started page task, no segments, a segment twice, a first segment without a score definition and an unknown task", () => {
  const plan = (
    segments: { id: string; definition: boolean }[],
    started: string[] = [],
    segmentation = "P0002",
  ) => planPiece(segmentedTasks, segments, started, segmentation);
  assert.deepEqual(plan(segs(["A", true]), ["T0001"]), {
    ok: false,
    reason: "task_in_progress",
  });
  assert.deepEqual(plan([]), { ok: false, reason: "no_segments" });
  assert.deepEqual(plan(segs(["A", true], ["A", false])), {
    ok: false,
    reason: "duplicate_segment",
  });
  assert.deepEqual(plan(segs(["A", false], ["B", true])), {
    ok: false,
    reason: "no_first_definition",
  });
  assert.deepEqual(plan(segs(["A", true]), [], "P0099"), {
    ok: false,
    reason: "unknown_dependency",
  });
  // A task of another piece, or none, is not this piece's segmentation.
  assert.deepEqual(plan(segs(["A", true]), [], "P0004"), {
    ok: false,
    reason: "unknown_dependency",
  });
  assert.deepEqual(plan(segs(["A", true]), [], ""), {
    ok: false,
    reason: "unknown_dependency",
  });
  // The other piece's started page task does not stand in the way.
  assert.equal(plan(segs(["A", true]), ["T0003"]).ok, true);
});

test("locatorProblem: a task that would replace other tasks' work is refused", () => {
  const problem = (tasks: TaskRow[], locator: string) =>
    locatorProblem(tasks, [...tasks, row("T0099", "", locator, "")])?.reason;
  // Beside page tasks.
  assert.equal(problem(twoTasks, ""), "overlapping_locator");
  assert.equal(problem(twoTasks, "score-setup"), "overlapping_locator");
  assert.equal(problem(twoTasks, "suface-3"), "unknown_locator");
  assert.equal(problem(twoTasks, "segment-mdiv-1"), "unknown_locator");
  assert.equal(problem(twoTasks, "surface-2"), "duplicate_locator");
  assert.equal(problem(twoTasks, "surface-3"), undefined);
  // Beside a task of the whole file.
  const whole = [row("T0001", "", "", "")];
  assert.equal(problem(whole, ""), "duplicate_locator");
  assert.equal(problem(whole, "surface-1"), "overlapping_locator");
  // A piece to be divided by segment.
  const segmentation = [row("P0001", "", "segmentation", "")];
  assert.equal(problem(segmentation, ""), "overlapping_locator");
  assert.equal(problem(segmentation, "surface-1"), "overlapping_locator");
});

test("locatorProblem reads only the tasks the edit adds or readdresses", () => {
  const odd = [...copy(twoTasks), row("T0003", "", "", "")];
  assert.equal(locatorProblem(odd, odd), null);
  const moved = copy(odd);
  moved[0].locator = "surface-x";
  assert.deepEqual(locatorProblem(odd, moved), {
    task: "T0001",
    reason: "unknown_locator",
  });
});

test("planSegmentTasks: the first score definition of a piece prepared by OMR waits for its staff naming", () => {
  const omr = parseTaskCsv(
    TASK_HEADER +
      `P0001,,${SCORE},measure-zones,,,\n` +
      `P0002,,${SCORE},segmentation,,,P0001\n` +
      `P0003,,${SCORE},staff-layout,,,P0002\n` +
      `P0004,,${SCORE},staff-naming,,,P0003\n`,
  );
  const r = planPiece(omr, threeSegments, ["P0001", "P0002"]);
  assert.ok(r.ok);
  assert.deepEqual(planned(r.tasks), [
    "P0001:measure-zones:",
    "P0002:segmentation:P0001",
    "P0003:staff-layout:P0002",
    "P0004:staff-naming:P0003",
    `P0005:repeats-${S1}:P0002`,
    `P0006:repeats-${S2}:P0002`,
    `P0007:repeats-${S3}:P0002`,
    `P0008:scoredef-${S1}:P0004`,
    `P0009:scoredef-${S2}:P0008`,
    `T0001:segment-${S1}:P0005 P0008`,
    `T0002:segment-${S2}:P0006 P0009`,
    `T0003:segment-${S3}:P0007 P0009`,
  ]);
  assert.deepEqual(
    withSegmentDependencies(r.tasks, () => false),
    r.tasks,
  );
});

test("withSegmentDependencies: with a score definition task removed, the encodings after it wait for the one before", () => {
  const divided = planPiece(segmentedTasks, threeSegments, ["P0001", "P0002"]);
  assert.ok(divided.ok);
  const none = () => false;
  // The planned dependencies are the computed ones.
  assert.deepEqual(withSegmentDependencies(divided.tasks, none), divided.tasks);
  const without = divided.tasks
    .filter((r) => r.task_id !== "P0009")
    .map((r) => ({ ...r, depends_on: "" }));
  const encodings = (rows: TaskRow[]) =>
    planned(rows).filter((r) => r.includes(":segment-"));
  assert.deepEqual(encodings(withSegmentDependencies(without, none)), [
    `T0004:segment-${S1}:P0005 P0008`,
    `T0005:segment-${S2}:P0006 P0008`,
    `T0006:segment-${S3}:P0007 P0008`,
  ]);
  // A started task stays as it is.
  assert.deepEqual(
    encodings(withSegmentDependencies(without, (task) => task === "T0005"))[1],
    `T0005:segment-${S2}:`,
  );
});
