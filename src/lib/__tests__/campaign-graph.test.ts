import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildGraph,
  blockedBy,
  canClaim,
  claimLabel,
  isPreTask,
  pageOfLocator,
  preTaskInstruction,
  preTaskKind,
  preTaskRoute,
  repeatsLocator,
  repeatsSegmentOfLocator,
  scoreDefLocator,
  scoreDefSegmentOfLocator,
  scoreDefTaskSegment,
  segmentLocator,
  segmentName,
  segmentOfLocator,
  taskAction,
  taskActionHref,
  taskDescription,
  taskHref,
  taskName,
  taskScope,
  workStage,
} from "../campaign-graph.ts";
import type { GraphData } from "../campaign-graph.ts";
import type { StateRow, TaskRow } from "../campaign-tables.ts";

const task = (task_id: string, locator = "", depends_on = ""): TaskRow => ({
  task_id,
  subtask_id: "",
  fragment: "sources/score.mei",
  locator,
  allowlist: "",
  blocklist: "",
  depends_on,
});
const subDef = (task_id: string): TaskRow => ({
  ...task(task_id),
  subtask_id: "S0001",
});

const state = (
  task_id: string,
  subtask_id: string,
  status: string,
  encoder = "",
  vals: string[] = [],
): StateRow => ({
  task_id,
  subtask_id,
  status,
  encoder,
  encoded_at: encoder ? "2026-07-14T08:12:00Z" : "",
  validate_status_1: vals[0] ?? "",
  validate_status_2: vals[1] ?? "",
});

// A facsimile campaign: a measure-correction pre-task P0001 (with a validation
// subtask), a subtask-less task P0002 depending on it, and one encoding task
// with one validation subtask, two validation slots.
function facsimileData(): GraphData {
  return {
    taskDefs: [
      task("P0001", "measure-zones"),
      subDef("P0001"),
      task("P0002", "", "P0001"),
      task("T0001", "", "P0002"),
      subDef("T0001"),
    ],
    rows: [
      state("P0001", "", "completed", "alice"),
      state("P0001", "S0001", "completed", "", [
        "pass|carol|2026-07-14T06:44:00Z",
      ]),
      state("P0002", "", "completed", "alice"),
      state("T0001", "", "validation_required", "bob", []),
      state("T0001", "S0001", "validation_required", "", [
        "pass|carol|2026-07-14T09:00:00Z",
      ]),
    ],
    validationColumns: ["validate_status_1", "validate_status_2"],
    locks: [
      {
        task_id: "T0001",
        subtask_id: "S0001",
        user_id: "dan",
        timestamp: "2026-07-14T09:30:00Z",
        kind: "validation",
        expires: "",
      },
    ],
    passThreshold: 2,
  };
}

test("buildGraph: one node per task in task.csv order, slots inside", () => {
  const nodes = buildGraph(facsimileData());
  assert.deepEqual(
    nodes.map((n) => n.task),
    ["P0001", "P0002", "T0001"],
  );
  assert.deepEqual(
    nodes.map((n) => n.slots.length),
    [2, 0, 2],
  );
  assert.deepEqual(
    nodes.map((n) => n.kind),
    ["pre", "encode", "encode"],
  );
});

test("buildGraph: slot states — final verdict, active review lock, open", () => {
  const nodes = buildGraph(facsimileData());
  const slots = nodes.find((n) => n.task === "T0001")!.slots;
  assert.equal(slots[0].key, "pass");
  assert.equal(slots[1].key, "review");
  assert.ok(slots[1].running);
});

test("buildGraph assigns concurrent validation locks to separate slots", () => {
  const d = facsimileData();
  d.rows[4] = state("T0001", "S0001", "validation_required");
  d.locks = [
    {
      task_id: "T0001",
      subtask_id: "S0001",
      user_id: "carol",
      timestamp: "t1",
      kind: "validation",
      expires: "",
    },
    {
      task_id: "T0001",
      subtask_id: "S0001",
      user_id: "dan",
      timestamp: "t2",
      kind: "validation",
      expires: "",
    },
  ];

  const slots = buildGraph(d, "carol").find((n) => n.task === "T0001")!.slots;
  assert.deepEqual(
    slots.map((slot) => [slot.key, slot.who]),
    [
      ["review", "@carol · in review"],
      ["review", "@dan · in review"],
    ],
  );

  // With one of two slots reserved, the other is open but not claimable:
  // reviews of a task run one at a time. Parsed tables are replaced, never
  // mutated — lookups are indexed per array identity.
  d.locks = d.locks.slice(0, -1);
  const available = buildGraph(d, "you").find((n) => n.task === "T0001")!;
  assert.deepEqual(
    available.slots.map((slot) => slot.key),
    ["review", "open"],
  );
  assert.equal(available.slots[1].claimable, false);
  assert.equal(available.nextUp, false);
  // carol, holding the first slot, is not offered the second.
  assert.equal(
    buildGraph(d, "carol")
      .find((n) => n.task === "T0001")!
      .slots.some((slot) => slot.claimable),
    false,
  );
});

test("buildGraph: a blocked task is marked as such", () => {
  const d = facsimileData();
  // P0002 not completed → T0001 blocked.
  d.rows[2] = state("P0002", "", "encoding_required");
  assert.equal(blockedBy(d, "T0001"), "P0002");
  const nodes = buildGraph(d);
  assert.equal(nodes.find((n) => n.task === "T0001")?.statusKey, "blocked");
});

test("buildGraph: nextUp marks the first task the viewer can act on", () => {
  // dan holds T0001's validation lock, so nothing is claimable for "you" —
  // except once the lock is gone, the open T0001 slot is next.
  const d = facsimileData();
  assert.deepEqual(
    buildGraph(d, "you").map((n) => n.nextUp),
    [false, false, false],
  );
  d.locks = [];
  assert.deepEqual(
    buildGraph(d, "you").map((n) => n.nextUp),
    [false, false, true],
  );
  // The encoder cannot validate their own work, so bob has no next step.
  assert.deepEqual(
    buildGraph(d, "bob").map((n) => n.nextUp),
    [false, false, false],
  );
  // Held work wins: a lock of yours is always your next step.
  d.locks = [
    {
      task_id: "T0001",
      subtask_id: "S0001",
      user_id: "you",
      timestamp: "",
      kind: "validation",
      expires: "",
    },
  ];
  assert.deepEqual(
    buildGraph(d, "you").map((n) => n.nextUp),
    [false, false, true],
  );
});

test("buildGraph: passes count against the threshold, malformed cells excluded", () => {
  const d = facsimileData();
  // A pass-like but malformed cell must not count in the UI when campaign
  // decisions would still treat it as an open validation slot.
  d.rows[4].validate_status_2 = "pass||2026-07-14T09:30:00Z";
  const node = buildGraph(d).find((n) => n.task === "T0001")!;
  assert.equal(node.passes, 1);
  assert.equal(node.threshold, 2);
  assert.equal(node.slots[1].key, "pending");
});

test("anonymous viewers can inspect the projection but cannot claim work", () => {
  const nodes = buildGraph(facsimileData(), "");
  assert.equal(
    nodes.some((node) => node.nextUp),
    false,
  );
  assert.equal(
    nodes.flatMap((node) => node.slots).some((slot) => slot.claimable),
    false,
  );
});

test("buildGraph: a validator with a recorded verdict is not offered the next slot", () => {
  const d = facsimileData();
  d.locks = [];
  // carol recorded the slot-1 pass on T0001/S0001; the open slot needs
  // someone else.
  const asCarol = buildGraph(d, "carol").find((n) => n.task === "T0001")!.slots;
  assert.equal(asCarol[1].claimable, false);
  assert.equal(asCarol[1].who, "open — needs another volunteer");
  assert.equal(asCarol[1].needsAnother, true);
  const asOther = buildGraph(d, "you").find((n) => n.task === "T0001")!.slots;
  assert.equal(asOther[1].claimable, true);
  // The self-validation flag lifts the rule.
  d.allowSelfValidation = true;
  const allowed = buildGraph(d, "carol").find((n) => n.task === "T0001")!.slots;
  assert.equal(allowed[1].claimable, true);
});

test("buildGraph: the encoder sees an open slot needs another volunteer, not a claim", () => {
  const d = facsimileData();
  // Alice encoded P0001; her open validation slot is not hers to claim.
  d.rows[0] = state("P0001", "", "validation_required", "alice");
  d.rows[1] = state("P0001", "S0001", "validation_required", "");
  const slotFor = (viewer: string) =>
    buildGraph(d, viewer).find((n) => n.task === "P0001")!.slots[0];
  const asEncoder = slotFor("alice");
  assert.equal(asEncoder.claimable, false);
  assert.equal(asEncoder.who, "open — needs another volunteer");
  assert.equal(asEncoder.needsAnother, true);
  const asOther = slotFor("you");
  assert.equal(asOther.claimable, true);
  assert.equal(asOther.who, "open — claim to review");
});

// The tables key people by their stable numeric id; slot text shows a login
// when one is supplied, and falls back to the raw id when it isn't resolved.
test("buildGraph: numeric user ids render as logins via the map", () => {
  const data: GraphData = {
    taskDefs: [task("T0001"), subDef("T0001")],
    rows: [
      state("T0001", "", "validation_required", "bob"),
      state("T0001", "S0001", "validation_required", "", [
        "pass|12345|2026-07-14T09:00:00Z",
      ]),
    ],
    validationColumns: ["validate_status_1"],
    locks: [],
    passThreshold: 1,
  };
  const logins = { "12345": "octocat" };

  const withLogin = buildGraph(data, "", logins).find(
    (n) => n.task === "T0001",
  );
  assert.equal(withLogin?.slots[0].who, "@octocat · approved");
  // No map entry → the id stands in for the login, never a blank.
  const withoutLogin = buildGraph(data, "").find((n) => n.task === "T0001");
  assert.equal(withoutLogin?.slots[0].who, "@12345 · approved");
});

test("claimLabel names mei-friend for an encoding only", () => {
  assert.equal(claimLabel("surface-3"), "Claim & open in mei-friend");
  assert.equal(claimLabel(""), "Claim & open in mei-friend");
  assert.equal(claimLabel("score-setup"), "Claim & open score definition");
  assert.equal(claimLabel("omr-layout"), "Claim & open measure correction");
  assert.equal(claimLabel("measure-zones"), "Claim & open measure correction");
});

test("canClaim offers only the claims the campaign automation grants", () => {
  const d: GraphData = {
    taskDefs: [task("T0001"), subDef("T0001"), task("T0002")],
    rows: [
      state("T0001", "", "validation_required", "7"),
      state("T0001", "S0001", "validation_required", "7", ["pass|8|t"]),
      // A status the app does not know is shown as pending, never as open.
      state("T0002", "", "archived"),
    ],
    validationColumns: ["validate_status_1", "validate_status_2"],
    locks: [],
    passThreshold: 1,
  };
  // T0002's unknown status refuses an encoding claim.
  assert.equal(canClaim(d, "9", "T0002"), false);
  // The single pass the threshold asks for is in: no review is left to claim.
  assert.equal(canClaim(d, "9", "T0001", "S0001"), false);
  assert.equal(
    canClaim({ ...d, passThreshold: 2 }, "9", "T0001", "S0001"),
    true,
  );
  // The encoder may not review their own work.
  assert.equal(
    canClaim({ ...d, passThreshold: 2 }, "7", "T0001", "S0001"),
    false,
  );
  // Nobody signed in claims nothing.
  assert.equal(
    canClaim({ ...d, passThreshold: 2 }, "", "T0001", "S0001"),
    false,
  );
});

test("taskAction: one button per task and mode, wherever the task is offered", () => {
  const encode = { locator: "surface-2", pre: false, checksOpening: false };
  const check = { locator: "surface-1", pre: false, checksOpening: true };
  const pre = { locator: "omr-layout", pre: true, checksOpening: false };

  assert.equal(taskAction(encode, "claim").label, "Claim & open in mei-friend");
  assert.equal(taskAction(encode, "claim").target, "mei-friend");
  assert.equal(taskAction(encode, "continue").label, "Continue in mei-friend");
  // A held score-check task continues in the score check, not in mei-friend.
  assert.equal(taskAction(check, "continue").label, "Continue in score check");
  assert.match(taskAction(check, "claim").title, /score check/);
  assert.equal(taskAction(check, "claim").stage, "enc");
  assert.equal(taskAction(pre, "claim").stage, "pre");
  // A held review says so, for a pre-task and an encoding alike.
  assert.equal(taskAction(pre, "continue-review").label, "Continue review");
  assert.equal(taskAction(encode, "continue-review").label, "Continue review");
  assert.equal(
    taskAction(encode, "claim-review").title,
    "Claims a review of this task for you and opens the review.",
  );
  assert.equal(
    taskActionHref(
      "c",
      { task: "T0001", ...check },
      taskAction(check, "claim"),
    ),
    "/c/check/T0001",
  );
  assert.equal(
    taskActionHref("c", { task: "P0001", ...pre }, taskAction(pre, "continue")),
    "/c/zones/P0001",
  );
  assert.equal(
    taskActionHref(
      "c",
      { task: "T0002", ...encode },
      taskAction(encode, "claim"),
    ),
    null,
  );
});

test("taskHref: the campaign page, with the task open when given", () => {
  assert.equal(taskHref("verdi-requiem"), "/verdi-requiem");
  assert.equal(taskHref("verdi-requiem", null), "/verdi-requiem");
  assert.equal(taskHref("verdi-requiem", "T0003"), "/verdi-requiem?task=T0003");
});

test("a segment's locators name it by xml:id and are told apart from a page's", () => {
  assert.equal(segmentLocator("Walzer-1"), "segment-Walzer-1");
  assert.equal(segmentOfLocator("segment-Walzer-1"), "Walzer-1");
  assert.equal(repeatsLocator("mdiv-2"), "repeats-mdiv-2");
  assert.equal(repeatsSegmentOfLocator("repeats-mdiv-2"), "mdiv-2");
  // A segment whose xml:id reads like a page's locator stays a segment.
  assert.equal(segmentOfLocator(segmentLocator("surface-3")), "surface-3");
  assert.equal(pageOfLocator(segmentLocator("surface-3")), null);
  assert.equal(scoreDefLocator("mdiv-2"), "scoredef-mdiv-2");
  assert.equal(scoreDefSegmentOfLocator("scoredef-mdiv-2"), "mdiv-2");
  for (const other of ["surface-3", "score-setup", "", "segment-"]) {
    assert.equal(segmentOfLocator(other), null);
    assert.equal(repeatsSegmentOfLocator(other), null);
    assert.equal(scoreDefSegmentOfLocator(other), null);
  }
  assert.equal(segmentOfLocator("repeats-A"), null);
  assert.equal(repeatsSegmentOfLocator("segment-A"), null);
  assert.equal(scoreDefSegmentOfLocator("segment-A"), null);
});

test("a setup task's segment is read from its locator, not its id", () => {
  const definition = { task: "P0007", locator: "scoredef-mdiv-2" };
  assert.equal(scoreDefTaskSegment(definition), "mdiv-2");
  assert.equal(scoreDefTaskSegment({ locator: definition.task }), null);
  const setup = { task: "P0002", locator: "score-setup" };
  assert.equal(scoreDefTaskSegment(setup), null);
});

test("preTaskKind finds a pre-task by the kind of its locator", () => {
  for (const [locator, kind] of [
    ["score-setup", "score-setup"],
    ["measure-zones", "measure-zones"],
    ["omr-layout", "omr-layout"],
    ["encoding-align", "encoding-align"],
    ["segmentation", "segmentation"],
    ["repeats-mdiv-1", "repeats"],
    ["scoredef-section-2-1", "scoredef"],
    // Encoding tasks and unknown locators are of no pre-task kind.
    ["", null],
    ["surface-3", null],
    ["segment-mdiv-1", null],
    ["repeats", null],
    ["repeats-", null],
    ["scoredef", null],
    ["scoredef-", null],
    ["constructor", null],
    ["setup", null],
  ] as const) {
    assert.equal(preTaskKind(locator), kind, locator);
    assert.equal(isPreTask(locator), kind !== null, locator);
  }
});

test("the segmentation, repeats and endings, and score definition pre-tasks", () => {
  assert.equal(preTaskRoute("segmentation"), "zones");
  assert.equal(preTaskRoute("repeats-mdiv-1"), "zones");
  assert.equal(preTaskRoute("scoredef-mdiv-1"), "setup");
  assert.equal(preTaskRoute("score-setup"), "setup");
  assert.equal(workStage("segmentation"), "segmentation");
  assert.equal(workStage("repeats-mdiv-1"), "repeats and endings");
  assert.equal(workStage("scoredef-mdiv-1"), "score definition");
  assert.equal(workStage("score-setup"), "score definition");
  assert.equal(workStage("segment-mdiv-1"), "encoding");
  assert.equal(taskDescription("segmentation"), "Segmentation");
  assert.equal(taskDescription("repeats-mdiv-1"), "Repeats and endings");
  assert.equal(taskDescription("scoredef-mdiv-1"), "Score definition");
  assert.equal(taskDescription("score-setup"), "Score definition");
  assert.equal(
    preTaskInstruction("segmentation"),
    "Mark where the movements and sections of the piece start.",
  );
  assert.match(
    preTaskInstruction("segmentation", true),
    /name them, and mark where the key or time signature changes/,
  );
  assert.equal(
    preTaskInstruction("repeats-mdiv-1", true),
    "Mark the repeat barlines, endings and signs of this segment.",
  );
  assert.equal(
    preTaskInstruction("scoredef-mdiv-1"),
    "Enter the staves, clefs, key signature and time signature where this segment starts.",
  );
  assert.equal(preTaskInstruction("segment-mdiv-1"), "");
  assert.equal(
    claimLabel("repeats-mdiv-1"),
    "Claim & open repeats and endings",
  );
  assert.equal(claimLabel("segmentation"), "Claim & open segmentation");
  assert.equal(claimLabel("segment-mdiv-1"), "Claim & open in mei-friend");
  const pre = { locator: "scoredef-mdiv-2", pre: true, checksOpening: false };
  assert.equal(
    taskActionHref("c", { task: "P0007", ...pre }, taskAction(pre, "claim")),
    "/c/setup/P0007",
  );
  assert.equal(
    taskAction(pre, "continue").label,
    "Continue in score definition",
  );
});

test("a segment task's scope and name come from the segment's id", () => {
  assert.equal(segmentName("mdiv-2"), "Movement 2");
  assert.equal(segmentName("section-2-1"), "Movement 2 · Section 1");
  assert.equal(segmentName("Walzer-1"), "Walzer-1");
  assert.equal(segmentName("section-2"), "section-2");
  assert.equal(
    taskName("repeats-section-2-1"),
    "Repeats and endings · Movement 2 · Section 1",
  );
  assert.equal(taskName("scoredef-mdiv-2"), "Score definition · Movement 2");
  // A movement's first section defines the whole movement; a later one
  // only a marked change.
  assert.equal(
    taskName("scoredef-section-2-1"),
    "Score definition · Movement 2",
  );
  assert.equal(
    taskName("scoredef-section-2-3"),
    "Score definition · Movement 2 · Section 3",
  );
  assert.equal(taskScope("scoredef-section-12-1"), "Movement 12");
  assert.equal(taskScope("scoredef-section-2-10"), "Movement 2 · Section 10");
  assert.equal(
    taskName("segment-section-1-3"),
    "Encode · Movement 1 · Section 3",
  );
  assert.equal(taskName("segmentation"), "Segmentation");
  assert.equal(taskScope("segmentation"), "");
  assert.equal(taskScope("surface-3"), "p. 3");
  assert.equal(taskName("surface-3"), "Encode · p. 3");
  assert.equal(taskScope(""), "");
});
