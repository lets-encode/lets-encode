import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildGraph,
  blockedBy,
  canClaim,
  claimLabel,
  claimTerm,
  isOldCampaign,
  isPreTask,
  preTaskInstruction,
  preTaskKind,
  preTaskRoute,
  isSegmentTask,
  knownLocator,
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
import {
  commentTable,
  historyTable,
  lockTable,
  stateTable,
  stateTable2,
  taskTable,
} from "./tables-fixture.ts";

// A facsimile campaign: a measure-correction pre-task P0001 (with a validation
// subtask), a subtask-less task P0002 depending on it, and one encoding task
// with one validation subtask, two validation slots.
const facsimileData = (): GraphData => ({
  taskDefs: taskTable(
    "P0001,,sources/score.mei,measure-zones",
    "P0001,S0001,sources/score.mei",
    "P0002,,sources/score.mei,,,,P0001",
    "T0001,,sources/score.mei,,,,P0002",
    "T0001,S0001,sources/score.mei",
  ),
  ...stateTable2(
    "P0001,,completed,alice,2026-07-14T08:12:00Z",
    "P0001,S0001,completed,,,pass|carol|2026-07-14T06:44:00Z",
    "P0002,,completed,alice,2026-07-14T08:12:00Z",
    "T0001,,validation_required,bob,2026-07-14T08:12:00Z",
    "T0001,S0001,validation_required,,,pass|carol|2026-07-14T09:00:00Z",
  ),
  locks: lockTable("T0001,S0001,dan,2026-07-14T09:30:00Z,validation"),
  passThreshold: 2,
});
/** A row of the state table with two review columns. */
const stateRow = (row: string) => stateTable2(row).rows[0];
const nodeOf = (d: GraphData, task: string, viewer?: string) =>
  buildGraph(d, viewer).find((n) => n.task === task)!;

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
});

test("buildGraph assigns concurrent validation locks to separate slots", () => {
  const d = facsimileData();
  d.rows[4] = stateRow("T0001,S0001,validation_required");
  d.locks = lockTable(
    "T0001,S0001,carol,t1,validation",
    "T0001,S0001,dan,t2,validation",
  );

  const slots = nodeOf(d, "T0001", "carol").slots;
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
  const available = nodeOf(d, "T0001", "you");
  assert.deepEqual(
    available.slots.map((slot) => slot.key),
    ["review", "open"],
  );
  assert.equal(available.slots[1].claimable, false);
  assert.equal(available.nextUp, false);
  // carol, holding the first slot, is not offered the second.
  assert.equal(
    nodeOf(d, "T0001", "carol").slots.some((slot) => slot.claimable),
    false,
  );
});

test("buildGraph: a blocked task is marked as such", () => {
  const d = facsimileData();
  // P0002 not completed → T0001 blocked.
  d.rows[2] = stateRow("P0002,,encoding_required");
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
  d.locks = lockTable("T0001,S0001,you,,validation");
  assert.deepEqual(
    buildGraph(d, "you").map((n) => n.nextUp),
    [false, false, true],
  );
});

test("buildGraph: after a change request the task comes first for who submitted it and last for who requested it", () => {
  // Three open tasks; ada submitted T0002, ben and cem requested changes.
  const tasks = ["T0001", "T0002", "T0003"];
  const d: GraphData = {
    taskDefs: taskTable(...tasks.map((t) => `${t},,sources/${t}.mei`)),
    ...stateTable(...tasks.map((t) => `${t},,encoding_required`)),
    locks: [],
    passThreshold: 1,
  };
  const history = historyTable(
    "2026-01-01T00:00:00Z,T0002,,old,submit_encoding,accepted",
    "2026-01-02T00:00:00Z,T0002,,ada,submit_encoding,accepted",
    "2026-01-03T00:00:00Z,T0002,,dan,submit_encoding,rejected",
  );
  const request = (task: string, by: string, resolved = "") =>
    `${by}-${task},${task},S0001,fail,,,,${by},2026-01-04T00:00:00Z,${resolved},,Wrong clef`;
  const next = (
    viewer: string,
    requests = [request("T0002", "ben"), request("T0002", "cem")],
    over: Partial<GraphData> = {},
  ) =>
    buildGraph(
      { ...d, ...over },
      viewer,
      {},
      { comments: commentTable(...requests), history },
    ).find((n) => n.nextUp)?.task;

  assert.equal(next("ada"), "T0002");
  // Resolved, it is a task like any other, for its submitter too.
  assert.equal(next("ada", [request("T0002", "ben", "true")]), "T0001");
  assert.equal(next("old"), "T0001");

  // Requested by the viewer, alone or with others: after all other tasks.
  const first = [request("T0001", "ben"), request("T0001", "cem")];
  assert.equal(next("ben", first), "T0002");
  assert.equal(next("cem", first), "T0002");
  // By others only, it keeps its place.
  assert.equal(next("eve", first), "T0001");
  // It is still offered when nothing else is open.
  const others = lockTable(
    "T0002,,eve,2026-01-05T00:00:00Z,encoding",
    "T0003,,eve,2026-01-05T00:00:00Z,encoding",
  );
  assert.equal(next("ben", first, { locks: others }), "T0001");
  // Requested on one's own submission.
  assert.equal(next("ada", [request("T0002", "ada")]), "T0002");
  // Work held comes before all of it, also a correction of what the viewer
  // requested.
  const held = (task: string, by: string) => ({
    locks: lockTable(`${task},,${by},2026-01-05T00:00:00Z,encoding`),
  });
  assert.equal(next("ada", undefined, held("T0003", "ada")), "T0003");
  assert.equal(next("ben", first, held("T0001", "ben")), "T0001");
});

test("buildGraph: the corrected task is offered for review to who requested the changes", () => {
  const d: GraphData = {
    taskDefs: taskTable(
      "T0001,,sources/a.mei",
      "T0001,S0001,sources/a.mei",
      "T0002,,sources/b.mei",
    ),
    ...stateTable(
      "T0001,,validation_required,ada,2026-01-05T00:00:00Z",
      "T0001,S0001,validation_required",
      "T0002,,encoding_required",
    ),
    locks: [],
    passThreshold: 1,
  };
  const comments = commentTable(
    "c1,T0001,S0001,fail,,,,ben,2026-01-04T00:00:00Z,,,Wrong clef",
  );
  assert.deepEqual(
    buildGraph(d, "ben", {}, { comments, history: [] }).map((n) => n.nextUp),
    [true, false],
  );
});

test("buildGraph: passes count against the threshold, malformed cells excluded", () => {
  const d = facsimileData();
  // A pass-like but malformed cell must not count in the UI when campaign
  // decisions would still treat it as an open validation slot.
  d.rows[4].validate_status_2 = "pass||2026-07-14T09:30:00Z";
  const node = nodeOf(d, "T0001");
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
  const asCarol = nodeOf(d, "T0001", "carol").slots;
  assert.equal(asCarol[1].claimable, false);
  assert.equal(asCarol[1].who, "open — needs another volunteer");
  assert.equal(asCarol[1].needsAnother, true);
  const asOther = nodeOf(d, "T0001", "you").slots;
  assert.equal(asOther[1].claimable, true);
  // The self-validation flag lifts the rule.
  d.allowSelfValidation = true;
  const allowed = nodeOf(d, "T0001", "carol").slots;
  assert.equal(allowed[1].claimable, true);
});

test("buildGraph: the encoder sees an open slot needs another volunteer, not a claim", () => {
  const d = facsimileData();
  // Alice encoded P0001; her open validation slot is not hers to claim.
  d.rows[0] = stateRow("P0001,,validation_required,alice,t");
  d.rows[1] = stateRow("P0001,S0001,validation_required");
  const slotFor = (viewer: string) => nodeOf(d, "P0001", viewer).slots[0];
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
    taskDefs: taskTable("T0001,,sources/a.mei", "T0001,S0001,sources/a.mei"),
    ...stateTable(
      "T0001,,validation_required,bob,t",
      "T0001,S0001,validation_required,,,pass|12345|2026-07-14T09:00:00Z",
    ),
    locks: [],
    passThreshold: 1,
  };
  const logins = { "12345": "octocat" };

  const withLogin = buildGraph(data, "", logins).find(
    (n) => n.task === "T0001",
  );
  assert.equal(withLogin?.slots[0].who, "@octocat · approved");
  // No map entry → the id stands in for the login, never a blank.
  const withoutLogin = nodeOf(data, "T0001", "");
  assert.equal(withoutLogin.slots[0].who, "@12345 · approved");
});

test("claimLabel names mei-friend for an encoding only", () => {
  assert.equal(claimLabel("segment-mdiv-3"), "Claim & open in mei-friend");
  assert.equal(claimLabel("scoredef-mdiv-1"), "Claim & open score definition");
  assert.equal(claimLabel("measure-zones"), "Claim & open measure correction");
});

test("canClaim offers only the claims the campaign automation grants", () => {
  const d: GraphData = {
    taskDefs: taskTable(
      "T0001,,sources/a.mei",
      "T0001,S0001,sources/a.mei",
      "T0002,,sources/a.mei",
    ),
    ...stateTable2(
      "T0001,,validation_required,7,t",
      "T0001,S0001,validation_required,7,t,pass|8|t",
      // A status the app does not know is shown as pending, never as open.
      "T0002,,archived",
    ),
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
  const encode = { locator: "segment-mdiv-2", pre: false, threshold: 1 };
  const pre = { locator: "measure-zones", pre: true, threshold: 1 };

  assert.match(
    taskAction(encode, "continue").title,
    / submits it for review\.$/,
  );
  assert.match(
    taskAction({ ...encode, threshold: 0 }, "continue").title,
    / submits it\.$/,
  );
  assert.equal(taskAction(encode, "claim").label, "Claim & open in mei-friend");
  assert.equal(taskAction(encode, "claim").target, "mei-friend");
  assert.match(
    taskAction(encode, "claim").title,
    / GitHub asks for access to all your repositories, private ones too\.$/,
  );
  assert.equal(taskAction(encode, "continue").label, "Continue in mei-friend");
  assert.equal(taskAction(encode, "claim").stage, "enc");
  assert.equal(taskAction(pre, "claim").stage, "pre");
  // A held review says so, for a pre-task and an encoding alike.
  assert.equal(taskAction(pre, "continue-review").label, "Continue review");
  assert.equal(taskAction(encode, "continue-review").label, "Continue review");
  assert.equal(
    taskAction(encode, "claim-review").title,
    "Claims a review of this task and opens the review.",
  );
  assert.equal(
    taskAction({ ...pre, claimMinutes: 1440 }, "claim").title,
    "Claims this task and opens the measure correction. Reserved for you for 1 day. You can give it back at any time.",
  );
  assert.equal(claimTerm(2880), "2 days");
  assert.equal(claimTerm(720), "12 hours");
  assert.equal(claimTerm(90), "90 minutes");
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

test("a segment's locators name it by xml:id and are told apart from the others", () => {
  assert.equal(segmentLocator("Walzer-1"), "segment-Walzer-1");
  assert.equal(segmentOfLocator("segment-Walzer-1"), "Walzer-1");
  for (const other of ["segmentation", "scoredef-mdiv-1", "", "segment-"]) {
    assert.equal(segmentOfLocator(other), null);
  }
  assert.equal(segmentOfLocator("repeats"), null);
});

test("the tasks planned with a segmentation are told apart from the others", () => {
  for (const locator of ["repeats", "scoredef-mdiv-1", "segment-mdiv-1"]) {
    assert.equal(isSegmentTask(locator), true, locator);
  }
  for (const locator of ["segmentation", "measure-zones", "staff-naming", ""])
    assert.equal(isSegmentTask(locator), false, locator);
});

test("knownLocator tells the tasks the app knows from any other", () => {
  for (const locator of ["measure-zones", "scoredef-mdiv-1", "segment-mdiv-1"])
    assert.equal(knownLocator(locator), true, locator);
  for (const locator of ["", "surface-1", "segment-"])
    assert.equal(knownLocator(locator), false, locator);
});

test("isOldCampaign: a task table without a segmentation or a segment's task", () => {
  const old = (...locators: string[]) =>
    isOldCampaign(locators.map((locator) => ({ locator })));
  assert.equal(old("measure-zones", "score-setup", "surface-1"), true);
  assert.equal(old("measure-zones", ""), true);
  assert.equal(old("measure-zones", "segmentation"), false);
  assert.equal(old("repeats-mdiv-1", "segment-mdiv-1"), false);
  assert.equal(old(), false);
});

test("preTaskKind finds a pre-task by the kind of its locator", () => {
  for (const [locator, kind] of [
    ["measure-zones", "measure-zones"],
    ["staff-layout", "staff-layout"],
    ["staff-naming", "staff-naming"],
    ["encoding-align", "encoding-align"],
    ["segmentation", "segmentation"],
    ["repeats", "repeats"],
    ["scoredef-mdiv-1", "scoredef"],
    // Encoding tasks and unknown locators are of no pre-task kind.
    ["", null],
    ["segment-mdiv-1", null],
    ["repeats-mdiv-1", null],
    ["scoredef", null],
    ["constructor", null],
    ["setup", null],
  ] as const) {
    assert.equal(preTaskKind(locator), kind, locator);
    assert.equal(isPreTask(locator), kind !== null, locator);
  }
});

test("the segmentation, repeats and endings, and score definition pre-tasks", () => {
  assert.equal(preTaskRoute("segmentation"), "zones");
  assert.equal(preTaskRoute("repeats"), "zones");
  assert.equal(preTaskRoute("scoredef-mdiv-1"), "setup");
  assert.equal(workStage("segmentation"), "segmentation");
  assert.equal(workStage("repeats"), "repeats and endings");
  assert.equal(workStage("scoredef-mdiv-1"), "score definition");
  assert.equal(workStage("segment-mdiv-1"), "encoding");
  assert.equal(taskDescription("segmentation"), "Segmentation");
  assert.equal(taskDescription("repeats"), "Repeats and endings");
  assert.equal(taskDescription("scoredef-mdiv-1"), "Score definition");
  assert.equal(
    preTaskInstruction("segmentation"),
    "Mark where the movements and sections of the piece start.",
  );
  assert.match(
    preTaskInstruction("segmentation", true),
    /start, and name them\. Each segment/,
  );
  assert.equal(
    preTaskInstruction("repeats", true),
    "Mark the barlines, repeats, endings and signs of the piece.",
  );
  assert.equal(
    preTaskInstruction("scoredef-mdiv-1"),
    "Check or enter the movement's staves, clefs, key and time signature, and changes of key or time.",
  );
  assert.equal(preTaskInstruction("segment-mdiv-1"), "");
  assert.equal(claimLabel("repeats"), "Claim & open repeats and endings");
  assert.equal(claimLabel("segmentation"), "Claim & open segmentation");
  assert.equal(claimLabel("segment-mdiv-1"), "Claim & open in mei-friend");
  const pre = { locator: "scoredef-mdiv-1", pre: true, threshold: 1 };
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
  assert.equal(taskName("repeats"), "Repeats and endings");
  assert.equal(taskName("scoredef-mdiv-2"), "Score definition · Movement 2");
  assert.equal(
    taskName("segment-section-1-3"),
    "Encode · Movement 1 · Section 3",
  );
  assert.equal(taskName("segmentation"), "Segmentation");
  assert.equal(taskScope("segmentation"), "");
  assert.equal(taskScope(""), "");
});
