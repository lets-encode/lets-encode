import { test } from "node:test";
import assert from "node:assert/strict";

import type { HistoryRow, TaskRow } from "../campaign-tables.ts";
import {
  checkPlan,
  nextTaskId,
  planSegmentTasks,
  taskStarted,
  type PlannedSegment,
} from "../campaign-plan.ts";
import { historyRow } from "./coordinator-fixture.ts";
import { lockTable, stateTable, taskTable } from "./tables-fixture.ts";

const twoTasks = taskTable(
  "T0001,,sources/score.mei,segment-mdiv-1",
  "T0001,S0001,sources/score.mei,segment-mdiv-1",
  "T0002,,sources/score.mei,segment-mdiv-2,,,T0001",
  "T0002,S0001,sources/score.mei,segment-mdiv-2",
);
const freshState = stateTable(
  "T0001,,encoding_required",
  "T0001,S0001,pending",
  "T0002,,encoding_required",
  "T0002,S0001,pending",
);
const startedState = stateTable(
  "T0001,,validation_required,42,2026-07-01T09:00:00Z",
  "T0001,S0001,validation_required",
  "T0002,,encoding_required",
  "T0002,S0001,pending",
);
const encodingLock = lockTable("T0001,,42,2026-07-01T09:00:00Z,encoding");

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

const refused = (reason: string) => ({ ok: false, reason });

test("taskStarted: untouched, locked, and encoded tasks", () => {
  assert.equal(taskStarted(freshState, [], [], "T0001"), false);
  assert.equal(taskStarted(freshState, encodingLock, [], "T0001"), true);
  assert.equal(taskStarted(startedState, [], [], "T0001"), true);
});

test("taskStarted: a task reset by a failed review after an accepted encoding counts as started", () => {
  const accepted = [historyRow("submit_encoding", "accepted")];
  assert.equal(taskStarted(freshState, [], accepted, "T0001"), true);
  assert.equal(
    taskStarted(
      freshState,
      [],
      [historyRow("submit_encoding", "rejected")],
      "T0001",
    ),
    false,
  );
  const removed = copy(twoTasks).filter((r) => r.task_id !== "T0001");
  removed[0].depends_on = "";
  assert.deepEqual(
    checkPlan(twoTasks, freshState, [], accepted, removed),
    refused("task_in_progress"),
  );
});

test("a fresh plan may reorder, rewire, remove and add tasks", () => {
  const plan = copy(twoTasks);
  plan[2].depends_on = ""; // unwire T0002 from T0001
  const v = checkPlan(twoTasks, freshState, [], [], plan);
  assert.equal(v.ok, true);
});

test("state rows follow the plan: kept rows carried over, new tasks start fresh", () => {
  const plan = copy(twoTasks).concat([
    row("T0003", "", "segment-mdiv-3", "T0002"),
    row("T0003", "S0001", "segment-mdiv-3", ""),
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
  assert.deepEqual(
    checkPlan(twoTasks, startedState, [], [], removed),
    refused("task_in_progress"),
  );
  // Edited: the started task's locator changes.
  const edited = copy(twoTasks);
  edited[0].locator = "segment-mdiv-9";
  assert.deepEqual(
    checkPlan(twoTasks, startedState, [], [], edited),
    refused("task_in_progress"),
  );
  // A lock alone also counts as started.
  assert.deepEqual(
    checkPlan(twoTasks, freshState, encodingLock, [], removed),
    refused("task_in_progress"),
  );
});

test("dependency validation: unknown targets and cycles are rejected", () => {
  const unknown = copy(twoTasks);
  unknown[2].depends_on = "T0009";
  assert.deepEqual(
    checkPlan(twoTasks, freshState, [], [], unknown),
    refused("unknown_dependency"),
  );
  const cycle = copy(twoTasks);
  cycle[0].depends_on = "T0002"; // T0001 → T0002 → T0001
  assert.deepEqual(
    checkPlan(twoTasks, freshState, [], [], cycle),
    refused("dependency_cycle"),
  );
  const self = copy(twoTasks);
  self[0].depends_on = "T0001";
  assert.deepEqual(
    checkPlan(twoTasks, freshState, [], [], self),
    refused("dependency_cycle"),
  );
});

test("structural validation: empty plans, duplicates and orphans are rejected", () => {
  assert.deepEqual(
    checkPlan(twoTasks, freshState, [], [], []),
    refused("empty_plan"),
  );
  const dupe = copy(twoTasks).concat([{ ...twoTasks[0] }]);
  assert.deepEqual(
    checkPlan(twoTasks, freshState, [], [], dupe),
    refused("duplicate_row"),
  );
  const orphan = copy(twoTasks).concat([row("T0009", "S0001", "", "")]);
  assert.deepEqual(
    checkPlan(twoTasks, freshState, [], [], orphan),
    refused("orphan_subtask"),
  );
});

test("nextTaskId continues after the highest T#### in use", () => {
  assert.equal(nextTaskId(twoTasks), "T0003");
  assert.equal(nextTaskId([]), "T0001");
  const withPre = taskTable("P0001,,sources/score.mei,measure-zones");
  assert.equal(nextTaskId(withPre), "T0001");
});

test("nextTaskId skips the ids the history names", () => {
  assert.equal(nextTaskId(twoTasks, ["T0005", "", "P0001"]), "T0006");
});

const pieceTasks = taskTable(
  "P0001,,sources/score.mei,measure-zones",
  "P0002,,sources/score.mei,segmentation,,,P0001",
  "T0004,,sources/score.mei,segment-mdiv-1,,,P0002",
);

test("nextTaskId with the prefix P continues after the highest P####", () => {
  assert.equal(nextTaskId(pieceTasks, ["P0007", "T0009"], "P"), "P0008");
  assert.equal(nextTaskId(pieceTasks, [], "P"), "P0003");
  assert.equal(nextTaskId(pieceTasks, ["P0007"]), "T0005");
});

// A piece whose segmentation is submitted, and a second one, divided before.
const SCORE = "sources/score.mei";
const segmentedTasks = taskTable(
  `P0001,,${SCORE},measure-zones`,
  `P0001,S0001,${SCORE},measure-zones`,
  `P0002,,${SCORE},segmentation,,,P0001`,
  `P0002,S0001,${SCORE},segmentation`,
  "P0004,,sources/other.mei,measure-zones",
  "P0004,S0001,sources/other.mei,measure-zones",
  "T0003,,sources/other.mei,segment-mdiv-1,,,P0004",
  "T0003,S0001,sources/other.mei,segment-mdiv-1",
);
const stateOf = (tasks: TaskRow[], started: string[] = []) =>
  stateTable(
    ...tasks.map((t) =>
      t.subtask_id !== ""
        ? `${t.task_id},${t.subtask_id},pending`
        : started.includes(t.task_id)
          ? `${t.task_id},,validation_required,42,2026-07-01T09:00:00Z`
          : `${t.task_id},,encoding_required`,
    ),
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
  list.map(([id, definition]) => ({
    id,
    mdiv: id.replace(/^section-(\d+)-\d+$/, "mdiv-$1"),
    definition,
  }));
const threeSegments = segs([S1, true], [S2, true], [S3, false]);
const planPiece = (
  tasks: TaskRow[],
  segments: PlannedSegment[],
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

test("planSegmentTasks: one repeats and endings task, per movement a score definition task that waits for the one before it, and per segment an encoding task that waits for its movement's", () => {
  const r = planPiece(segmentedTasks, threeSegments, ["P0001", "P0002"]);
  assert.ok(r.ok);
  // The other piece's rows are as they were.
  assert.deepEqual(planned(r.tasks), [
    "P0001:measure-zones:",
    "P0002:segmentation:P0001",
    "P0005:repeats:P0002",
    "P0006:scoredef-mdiv-1:P0002",
    "P0007:scoredef-mdiv-2:P0006",
    `T0004:segment-${S1}:P0005 P0006`,
    `T0005:segment-${S2}:P0005 P0007`,
    `T0006:segment-${S3}:P0005 P0007`,
    "P0004:measure-zones:",
    "T0003:segment-mdiv-1:P0004",
  ]);
  assert.deepEqual(
    r.tasks.filter((t) => t.fragment !== SCORE),
    segmentedTasks.filter((t) => t.fragment !== SCORE),
  );
  // Every task has its subtask row, and a state row per task row.
  assert.deepEqual(
    r.tasks.filter((t) => t.task_id === "T0005"),
    [
      row("T0005", "", `segment-${S2}`, "P0005 P0007"),
      row("T0005", "S0001", `segment-${S2}`, ""),
    ],
  );
  assert.deepEqual(
    r.stateRows.map((s) => `${s.task_id}/${s.subtask_id}`),
    r.tasks.map((t) => `${t.task_id}/${t.subtask_id}`),
  );
  assert.equal(
    r.stateRows.find((s) => s.task_id === "P0006" && s.subtask_id === "")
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
    historyRow("claim", "accepted", "", { task_id: "P0009" }),
    historyRow("claim", "accepted", "", { task_id: "T0020" }),
  ]);
  assert.ok(r.ok);
  assert.deepEqual(planned(r.tasks).slice(2, 5), [
    "P0010:repeats:P0002",
    "P0011:scoredef-A:P0002",
    "T0021:segment-A:P0010 P0011",
  ]);
});

test("planSegmentTasks: after a changed segmentation a started task is carried over as it stands, the others are rebuilt", () => {
  const first = planPiece(segmentedTasks, threeSegments);
  assert.ok(first.ok);
  // The plan was edited by hand since: the repeats and endings wait for the
  // measure correction, and they were submitted.
  const edited = first.tasks.map((t) =>
    t.task_id === "P0005" && t.subtask_id === ""
      ? { ...t, depends_on: "P0001" }
      : t,
  );
  // S4 is added after S3.
  const four = segs([S1, true], [S2, true], [S3, false], [S4, false]);
  const r = planPiece(edited, four, ["P0005"]);
  assert.ok(r.ok);
  assert.deepEqual(planned(r.tasks).slice(2, 10), [
    // Started: the row as it stood.
    "P0005:repeats:P0001",
    "P0006:scoredef-mdiv-1:P0002",
    "P0007:scoredef-mdiv-2:P0006",
    `T0004:segment-${S1}:P0005 P0006`,
    `T0005:segment-${S2}:P0005 P0007`,
    `T0006:segment-${S3}:P0005 P0007`,
    `T0007:segment-${S4}:P0005 P0007`,
    "P0004:measure-zones:",
  ]);
  assert.equal(
    r.stateRows.find((s) => s.task_id === "P0005" && s.subtask_id === "")
      ?.status,
    "validation_required",
  );

  // A segmentation without S2 would drop its started encoding: not allowed.
  const without = segs([S1, true], [S3, false]);
  assert.deepEqual(
    planPiece(edited, without, ["T0005"]),
    refused("task_in_progress"),
  );
  const dropped = planPiece(edited, without);
  assert.ok(dropped.ok);
  assert.deepEqual(planned(dropped.tasks).slice(5, 7), [
    `T0004:segment-${S1}:P0005 P0006`,
    `T0006:segment-${S3}:P0005 P0007`,
  ]);
});

test("planSegmentTasks refuses no segments, a segment twice, a first segment without a score definition and an unknown task", () => {
  const plan = (
    segments: PlannedSegment[],
    started: string[] = [],
    segmentation = "P0002",
  ) => planPiece(segmentedTasks, segments, started, segmentation);
  assert.deepEqual(plan([]), refused("no_segments"));
  assert.deepEqual(
    plan(segs(["A", true], ["A", false])),
    refused("duplicate_segment"),
  );
  assert.deepEqual(
    plan(segs(["A", false], ["B", true])),
    refused("no_first_definition"),
  );
  assert.deepEqual(
    plan(segs(["A", true]), [], "P0099"),
    refused("unknown_dependency"),
  );
  // A task of another piece, or none, is not this piece's segmentation.
  assert.deepEqual(
    plan(segs(["A", true]), [], "P0004"),
    refused("unknown_dependency"),
  );
  assert.deepEqual(
    plan(segs(["A", true]), [], ""),
    refused("unknown_dependency"),
  );
  // The other piece's started encoding does not stand in the way.
  assert.equal(plan(segs(["A", true]), ["T0003"]).ok, true);
});

test("planSegmentTasks: the score definition of a piece prepared by OMR waits for its staff naming", () => {
  const omr = taskTable(
    `P0001,,${SCORE},measure-zones`,
    `P0002,,${SCORE},segmentation,,,P0001`,
    `P0003,,${SCORE},staff-layout,,,P0002`,
    `P0004,,${SCORE},staff-naming,,,P0003`,
  );
  const r = planPiece(omr, threeSegments, ["P0001", "P0002"]);
  assert.ok(r.ok);
  assert.deepEqual(planned(r.tasks), [
    "P0001:measure-zones:",
    "P0002:segmentation:P0001",
    "P0003:staff-layout:P0002",
    "P0004:staff-naming:P0003",
    "P0005:repeats:P0002",
    "P0006:scoredef-mdiv-1:P0004",
    "P0007:scoredef-mdiv-2:P0006",
    `T0001:segment-${S1}:P0005 P0006`,
    `T0002:segment-${S2}:P0005 P0007`,
    `T0003:segment-${S3}:P0005 P0007`,
  ]);
});
