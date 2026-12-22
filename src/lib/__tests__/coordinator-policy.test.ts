import { test } from "node:test";
import assert from "node:assert/strict";

import { type TaskRow } from "../campaign-tables.ts";
import {
  buildFacsimileMei,
  initialFacsimileModel,
  parseScoreDef,
} from "../mei-facsimile.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";
import { applicationsIn, recordApplications } from "../mei-provenance.ts";
import {
  addedRowFromPatch,
  appendedCommentsFromPatch,
  assembleSubmission,
  AUTOMATION_CONTRACT,
  checksOpening,
  contractMarker,
  isCampaignOperation,
  rejectionOutcome,
  splitContract,
  spliceTaskPart,
  claimPullRequest,
  classifyPullRequest,
  heldByOpenOperation,
  isAutomaticCommit,
  isLeftoverOperationBranch,
  isReviewEdit,
  keptWorkSince,
  lockIntentFromRow,
  locksAtOpening,
  touchesCampaignPaths,
  pieceFieldForPath,
  MAX_REJECTION_DETAIL,
  priorDecision,
  rejectedSubmission,
  rejectionDetail,
  removedRowFromPatch,
  resolveEncodingTask,
  resolvedCommentFromPatch,
  shouldCleanupSubmission,
  validationIntentFromPatch,
  validationVerdict,
} from "../coordinator-policy.ts";
import { appendEnvelopeToPrBody } from "../command-envelope.ts";
import { splicePage, spliceSegment } from "../mei-page-splice.ts";
import { checkValidation } from "../campaign-submit.ts";

const STATE_HEADER = [
  "task_id",
  "subtask_id",
  "status",
  "encoder",
  "encoded_at",
  "validate_status_1",
];

test("claim intent accepts exactly one added row and no removals", () => {
  assert.equal(
    addedRowFromPatch(
      "--- a/tracking/lock.csv\n+++ b/tracking/lock.csv\n@@ -1 +1,2 @@\n context\n+T0001,,user,time,encoding",
    ),
    "T0001,,user,time,encoding",
  );
  assert.equal(addedRowFromPatch("@@\n+one\n+two"), null);
  assert.equal(addedRowFromPatch("@@\n-old\n+new"), null);
  assert.equal(addedRowFromPatch(undefined), null);
});

test("a lock row's intent is parsed as CSV", () => {
  assert.deepEqual(lockIntentFromRow("T0001,,42,time,encoding,"), {
    task_id: "T0001",
    subtask_id: "",
    kind: "encoding",
  });
  assert.deepEqual(lockIntentFromRow('"T0001",S0001,"4,2",time,validation'), {
    task_id: "T0001",
    subtask_id: "S0001",
    kind: "validation",
  });
  assert.deepEqual(lockIntentFromRow(""), {
    task_id: "",
    subtask_id: "",
    kind: "",
  });
});

test("release intent is exactly one removed row and no additions", () => {
  assert.equal(
    removedRowFromPatch(
      "--- a/tracking/lock.csv\n+++ b/tracking/lock.csv\n@@ -1,2 +1 @@\n context\n-T0001,,user,time,encoding",
    ),
    "T0001,,user,time,encoding",
  );
  assert.equal(removedRowFromPatch("@@\n-one\n-two"), null);
  assert.equal(removedRowFromPatch("@@\n-old\n+new"), null);
  assert.equal(removedRowFromPatch("@@\n+new"), null);
  assert.equal(removedRowFromPatch(undefined), null);
});

test("validation intent is one changed cell in the PR patch (merge-base relative)", () => {
  const patch =
    "@@ -2,2 +2,2 @@\n" +
    " T0001,,validation_required,encoder,t,\n" +
    "-T0001,S0001,validation_required,encoder,t,\n" +
    "+T0001,S0001,validation_required,encoder,t,pass";
  assert.deepEqual(validationIntentFromPatch(patch, STATE_HEADER), {
    task_id: "T0001",
    subtask_id: "S0001",
    column: "validate_status_1",
    value: "pass",
  });

  // Two changed cells in one row are not a verdict.
  assert.equal(
    validationIntentFromPatch(
      "@@\n-T0001,S0001,validation_required,encoder,t,\n+T0001,S0001,completed,encoder,t,pass",
      STATE_HEADER,
    ),
    null,
  );
  // Two changed rows are not a verdict.
  assert.equal(
    validationIntentFromPatch(
      "@@\n-T0001,,validation_required,encoder,t,\n-T0001,S0001,validation_required,encoder,t,\n" +
        "+T0001,,completed,encoder,t,\n+T0001,S0001,validation_required,encoder,t,pass",
      STATE_HEADER,
    ),
    null,
  );
  // A row addition or removal is not a verdict.
  assert.equal(
    validationIntentFromPatch(
      "@@\n+T0002,S0001,validation_required,,,pass",
      STATE_HEADER,
    ),
    null,
  );
  assert.equal(validationIntentFromPatch(undefined, STATE_HEADER), null);
  // A second slot column leaves the intent on the changed column.
  assert.deepEqual(
    validationIntentFromPatch(
      "@@\n-T0001,S0001,validation_required,,,,\n+T0001,S0001,validation_required,,,pass,",
      [...STATE_HEADER, "validate_status_2"],
    ),
    {
      task_id: "T0001",
      subtask_id: "S0001",
      column: "validate_status_1",
      value: "pass",
    },
  );
});

test("validation verdicts are exact, not pass/fail prefixes", () => {
  assert.equal(validationVerdict("pass"), "pass");
  assert.equal(validationVerdict("fail"), "fail");
  assert.equal(validationVerdict("passing"), null);
  assert.equal(validationVerdict("fail|user|time"), null);
});

test("pull requests are classified by their mutation table", () => {
  assert.equal(touchesCampaignPaths(["README.md", "docs/x.md"]), false);
  assert.equal(
    touchesCampaignPaths(["README.md", "sources/piece-1/score.mei"]),
    true,
  );
  assert.equal(classifyPullRequest(["tracking/lock.csv"]), "claim");
  assert.equal(classifyPullRequest(["tracking/state.csv"]), "validation");
  assert.equal(classifyPullRequest(["sources/score.mei"]), "encoding");
  assert.equal(
    classifyPullRequest(["sources/score.mei", "tracking/lock.csv"]),
    "claim",
  );
  assert.equal(classifyPullRequest(["tracking/comment.csv"]), "comment");
  // A switch from review to editing: the review lock and the fail comment.
  assert.equal(
    classifyPullRequest(["tracking/lock.csv", "tracking/comment.csv"]),
    "review_edit",
  );
  // A fail validation carries its comment in the same PR — still a validation.
  assert.equal(
    classifyPullRequest(["tracking/state.csv", "tracking/comment.csv"]),
    "validation",
  );
});

test("a comment patch is a pure append or a set of resolve flips", () => {
  // One appended row; the base rows show up only as context.
  const added = appendedCommentsFromPatch(
    "@@ -1,2 +1,3 @@\n c1,T0001,S0001,comment,,,,carol,t1,,,Question?\n+,T0001,,comment,,,,me,,,,A note",
  );
  assert.equal(added?.length, 1);
  assert.equal(added?.[0].kind, "comment");
  assert.equal(added?.[0].body, "A note");
  // A quoted body spanning several patch lines is one appended row.
  const multiline = appendedCommentsFromPatch(
    '@@\n+,T0001,,comment,,,,me,,,,"line 1\n+line 2"',
  );
  assert.equal(multiline?.length, 1);
  assert.equal(multiline?.[0].body, "line 1\nline 2");
  // Inside a hunk, lines whose text starts with "++" or "--" are body lines,
  // not file headers.
  const ruled = appendedCommentsFromPatch(
    '@@ -1 +1,4 @@\n c1\n+,T0001,,comment,,,,me,,,,"first\n+++ second\n+--- third"',
  );
  assert.equal(ruled?.[0].body, "first\n++ second\n--- third");
  // Rewriting an existing row is not an append.
  assert.equal(
    appendedCommentsFromPatch(
      "@@\n-c1,T0001,S0001,comment,,,,carol,t1,,,Question?\n+c1,T0001,S0001,comment,,,,carol,t1,,,Edited",
    ),
    null,
  );
  assert.equal(appendedCommentsFromPatch(undefined), null);
});

test("a resolve patch flips resolved on one top-level comment (replies may ride along)", () => {
  const c1 = "c1,T0001,S0001,comment,,,,carol,t1,,,Question?";
  const c1Resolved = "c1,T0001,S0001,comment,,,,carol,t1,true,,Question?";
  const reply = "c2,T0001,S0001,reply,,,,dave,t2,,c1,An answer";
  const replyResolved = "c2,T0001,S0001,reply,,,,dave,t2,true,c1,An answer";

  assert.deepEqual(resolvedCommentFromPatch(`@@\n-${c1}\n+${c1Resolved}`), {
    comment_id: "c1",
  });
  // The app flips the root and its replies together — the root is the intent.
  assert.deepEqual(
    resolvedCommentFromPatch(
      `@@\n-${c1}\n-${reply}\n+${c1Resolved}\n+${replyResolved}`,
    ),
    { comment_id: "c1" },
  );
  // Any other edit alongside the flip is rejected.
  assert.equal(
    resolvedCommentFromPatch(
      `@@\n-${c1}\n+c1,T0001,S0001,comment,,,,carol,t1,true,,Edited`,
    ),
    null,
  );
  // Two top-level flips carry no single intent.
  const c3 = "c3,T0001,,comment,,,,erin,t3,,,A note";
  const c3Resolved = "c3,T0001,,comment,,,,erin,t3,true,,A note";
  assert.equal(
    resolvedCommentFromPatch(
      `@@\n-${c1}\n-${c3}\n+${c1Resolved}\n+${c3Resolved}`,
    ),
    null,
  );
  // A reply-only flip has no top-level intent.
  assert.equal(
    resolvedCommentFromPatch(`@@\n-${reply}\n+${replyResolved}`),
    null,
  );
  assert.equal(resolvedCommentFromPatch(undefined), null);
});

test("a resolve patch that rewrites a table without the fragment column still names its root", () => {
  const oldHeader =
    "comment_id,task_id,subtask_id,kind,page,measure_start,measure_end,author_id,timestamp,resolved,parent_id,body";
  const c1 = "c1,T0001,,comment,,,,carol,t1,,,Question?";
  const c3 = "c3,T0001,,comment,,,,erin,t3,,,A note";
  assert.deepEqual(
    resolvedCommentFromPatch(
      `@@\n-${oldHeader}\n-${c1}\n-${c3}\n+${oldHeader},fragment\n+c1,T0001,,comment,,,,carol,t1,true,,Question?,\n+${c3},`,
    ),
    { comment_id: "c1" },
  );
});

test("rejected encoding branches are retained for correction", () => {
  assert.equal(shouldCleanupSubmission("encoding", false), false);
  assert.equal(shouldCleanupSubmission("encoding", true), true);
  assert.equal(shouldCleanupSubmission("validation", false), true);
});

test("an encoding submission resolves by its envelope, else its task branch", () => {
  const task = (task_id: string, locator = ""): TaskRow => ({
    task_id,
    subtask_id: "",
    fragment: "sources/score.mei",
    locator,
    allowlist: "",
    blocklist: "",
    depends_on: "",
  });
  const tasks = [task("P0001", "omr-layout"), task("T0001", "surface-1")];
  const envelope = (task_id: string) => ({
    command: "campaign.submitZones",
    version: 2,
    user_id: "alice",
    timestamp: "2026-01-01T00:00:00.000Z",
    input: { task_id },
  });

  assert.equal(
    resolveEncodingTask({
      tasks,
      envelope: envelope("P0001"),
      headRef: "encode-T0001",
    })?.task_id,
    "P0001",
  );
  assert.equal(
    resolveEncodingTask({ tasks, envelope: null, headRef: "encode-T0001" })
      ?.task_id,
    "T0001",
  );
  assert.equal(
    resolveEncodingTask({ tasks, envelope: null, headRef: "unrelated" }),
    undefined,
  );
  assert.equal(
    resolveEncodingTask({
      tasks,
      envelope: envelope("T9999"),
      headRef: "encode-T0001",
    }),
    undefined,
  );
});

test("pieceFieldForPath reads one field of the piece at a path", () => {
  const config =
    "pieces:\n" +
    '  - id: "piece-01"\n' +
    '    kind: "facsimile"\n' +
    '    preparation: "omr-instruments"\n' +
    '    path: "sources/piece-01/score.mei"\n' +
    "    zones: []\n" +
    '  - id: "piece-02"\n' +
    '    kind: "facsimile"\n' +
    '    path: "sources/piece-02/score.mei"\n' +
    "    zones: []\n";
  assert.equal(
    pieceFieldForPath(config, "sources/piece-01/score.mei", "kind"),
    "facsimile",
  );
  assert.equal(
    pieceFieldForPath(config, "sources/piece-01/score.mei", "preparation"),
    "omr-instruments",
  );
  // A piece without the field, and a path no piece carries.
  assert.equal(
    pieceFieldForPath(config, "sources/piece-02/score.mei", "preparation"),
    null,
  );
  assert.equal(
    pieceFieldForPath(config, "sources/piece-03/score.mei", "kind"),
    null,
  );
  assert.equal(
    pieceFieldForPath(null, "sources/piece-01/score.mei", "kind"),
    null,
  );
});

test("pieceFieldForPath reads an unquoted field as the board does", () => {
  const config =
    "pieces:\n" +
    "  - id: piece-01\n" +
    "    kind: facsimile\n" +
    "    preparation: omr-instruments  # set by hand\n" +
    "    path: sources/piece-01/score.mei\n" +
    "    zones: []\n" +
    "fragmentation:\n" +
    "  strategy: page\n";
  assert.equal(
    pieceFieldForPath(config, "sources/piece-01/score.mei", "kind"),
    "facsimile",
  );
  assert.equal(
    pieceFieldForPath(config, "sources/piece-01/score.mei", "preparation"),
    "omr-instruments",
  );
});

test("priorDecision: the last history row of the pull request, or null", () => {
  const row = (pr: string, outcome: string) => ({
    timestamp: "t",
    task_id: "T0001",
    subtask_id: "",
    user_id: "7",
    action: "claim_encoding",
    outcome,
    detail: "",
    pr,
  });
  const history = [
    row("", "released"),
    row("12", "rejected"),
    row("4", "accepted"),
    row("12", "accepted"),
  ];
  assert.equal(priorDecision(history, 12), history[3]);
  assert.equal(priorDecision(history, 4), history[2]);
  assert.equal(priorDecision(history, 5), null);
  assert.equal(priorDecision([row("", "released")], 0), null);
});

test("isReviewEdit: the author's latest encoding claim came from a review edit", () => {
  const row = (action: string, user_id: string, outcome = "accepted") => ({
    timestamp: "t",
    task_id: "T0001",
    subtask_id: "",
    user_id,
    action,
    outcome,
    detail: "",
  });
  const edit = [row("claim_encoding", "7"), row("review_edit", "8")];
  assert.equal(isReviewEdit(edit, "T0001", "8"), true);
  assert.equal(isReviewEdit(edit, "T0001", "7"), false);
  assert.equal(isReviewEdit(edit, "T0002", "8"), false);
  // Abandoned, then claimed again: an ordinary encoding.
  assert.equal(
    isReviewEdit(
      [...edit, row("release_encoding", "8"), row("claim_encoding", "8")],
      "T0001",
      "8",
    ),
    false,
  );
  assert.equal(
    isReviewEdit([row("review_edit", "8", "rejected")], "T0001", "8"),
    false,
  );
});

test("claimPullRequest and keptWorkSince read the claim and the kept work from the history", () => {
  const row = (
    action: string,
    user_id: string,
    outcome = "accepted",
    pr = "",
  ) => ({
    timestamp: "t",
    task_id: "T0001",
    subtask_id: "",
    user_id,
    action,
    outcome,
    detail: "encoding",
    pr,
  });
  const history = [
    row("submit_encoding", "6"),
    row("claim_encoding", "7", "accepted", "11"),
    row("reap", "7", "released_with_work"),
    row("review_edit", "8", "rejected", "12"),
    row("claim_encoding", "8", "accepted", "13"),
    row("reap", "8", "released"),
  ];
  assert.equal(claimPullRequest(history, "T0001", "7"), 11);
  assert.equal(claimPullRequest(history, "T0001", "8"), 13);
  assert.equal(claimPullRequest(history, "T0001", "9"), null);
  assert.deepEqual(
    keptWorkSince(history, "T0001").map((h) => h.user_id),
    ["7"],
  );
  assert.deepEqual(
    keptWorkSince([...history, row("submit_encoding", "9")], "T0001"),
    [],
  );
});

test("rejectedSubmission finds a rejected submission under the holder's current claim", () => {
  const row = (
    action: string,
    outcome: string,
    pr: string,
    user_id = "7",
    subtask_id = "",
  ) => ({
    timestamp: "t",
    task_id: "T0002",
    subtask_id,
    user_id,
    action,
    outcome,
    detail: outcome === "rejected" ? "mei_invalid" : "",
    pr,
  });
  const lock = {
    task_id: "T0002",
    subtask_id: "",
    user_id: "7",
    timestamp: "t",
    kind: "encoding",
    expires: "t",
  };
  const claimed = [row("claim_encoding", "accepted", "10")];
  const rejected = [...claimed, row("submit_encoding", "rejected", "12")];
  assert.equal(rejectedSubmission(claimed, lock), null);
  assert.equal(rejectedSubmission(rejected, lock)?.pr, "12");
  // Another person's rows and other subtasks do not count.
  assert.equal(
    rejectedSubmission(
      [...rejected, row("submit_encoding", "accepted", "13", "8")],
      lock,
    )?.pr,
    "12",
  );
  assert.equal(
    rejectedSubmission(rejected, {
      ...lock,
      kind: "validation",
      subtask_id: "S0001",
    }),
    null,
  );
  // A claim after the rejection starts over.
  assert.equal(
    rejectedSubmission(
      [...rejected, row("claim_encoding", "accepted", "14")],
      lock,
    ),
    null,
  );
  // So does an encoding claim from a review edit, on the review's subtask.
  assert.equal(
    rejectedSubmission(
      [...rejected, row("review_edit", "accepted", "15", "7", "S0001")],
      lock,
    ),
    null,
  );
  // A rejected claim does not.
  assert.equal(
    rejectedSubmission(
      [...rejected, row("claim_encoding", "rejected", "14")],
      lock,
    )?.pr,
    "12",
  );
});

test("isAutomaticCommit tells the console's commits from the claimer's", () => {
  assert.equal(isAutomaticCommit("Transcription draft of page 3 (x 1)"), true);
  assert.equal(
    isAutomaticCommit("Let's Encode: T0001 completed without changes"),
    true,
  );
  assert.equal(isAutomaticCommit("Draft of T0001"), false);
  assert.equal(isAutomaticCommit("Fix the slur in m. 4"), false);
});

test("a rejection detail is one capped line of inline code", () => {
  assert.equal(
    rejectionDetail('x.mei: facs="#a`b"\n@someone'),
    '`x.mei: facs="#a\'b" @someone`',
  );
  assert.equal(
    rejectionDetail("é".repeat(MAX_REJECTION_DETAIL + 1)),
    `\`${"é".repeat(MAX_REJECTION_DETAIL)}…\``,
  );
});

test("checksOpening: the encoding task of an omr-instruments piece that waits for its layout task", () => {
  const row = (task_id: string, locator: string, depends_on = ""): TaskRow => ({
    task_id,
    subtask_id: "",
    fragment: "sources/piece-01/score.mei",
    locator,
    allowlist: "",
    blocklist: "",
    depends_on,
  });
  const tasks = [
    row("P0001", "omr-layout"),
    row("T0001", "surface-1", "P0001"),
    row("T0002", "surface-2", "T0001"),
  ];
  assert.equal(checksOpening(tasks[1], tasks, "omr-instruments"), true);
  assert.equal(checksOpening(tasks[2], tasks, "omr-instruments"), false);
  assert.equal(checksOpening(tasks[1], tasks, "omr"), false);
  assert.equal(checksOpening(tasks[0], tasks, "omr-instruments"), false);
  const aligned = [
    row("P0001", "omr-layout"),
    row("P0002", "encoding-align", "P0001"),
    row("T0001", "surface-1", "P0002"),
  ];
  assert.equal(
    checksOpening(aligned[2], aligned, "omr-instruments"),
    true,
    "after the encoding alignment",
  );
  assert.equal(
    checksOpening(aligned[1], aligned, "omr-instruments"),
    false,
    "the alignment itself is a pre-task",
  );
  // The whole-file task of a piece that is not divided by page.
  const whole = [row("P0001", "omr-layout"), row("T0001", "", "P0001")];
  assert.equal(checksOpening(whole[1], whole, "omr-instruments"), true);
  assert.equal(checksOpening(whole[1], whole, "omr"), false);
});

test("isLeftoverOperationBranch takes old operation branches without an open pull request", () => {
  const now = Date.parse("2026-10-29T12:00:00Z");
  const old = "2026-10-29T10:00:00Z";
  const left = (name: string, committedAt = old, open: string[] = []) =>
    isLeftoverOperationBranch({ name, committedAt }, new Set(open), now);
  assert.equal(left("claim-T0001-8fe2db55"), true);
  assert.equal(left("claim-T0001-S0001-450a7323"), true);
  assert.equal(left("review-edit-T0002-0a1b2c3d"), true);
  assert.equal(left("layout-P0001-662a10a7"), true);
  assert.equal(left("align-P0002-1f2e3d4c"), true);
  assert.equal(left("resolve-C0004-9b8a7c6d"), true);
  // younger than the grace period: its pull request may still be opening
  assert.equal(left("claim-T0001-8fe2db55", "2026-10-29T11:30:00Z"), false);
  // the head of an open pull request
  assert.equal(
    left("claim-T0001-8fe2db55", old, ["claim-T0001-8fe2db55"]),
    false,
  );
  // task branches, kept work, the default branch and other names
  assert.equal(left("encode-T0001"), false);
  assert.equal(left("wip-T0001"), false);
  assert.equal(left("main"), false);
  assert.equal(left("claim-T0001"), false);
});

test("an expired lock stays while its holder's submission opened in time is open", () => {
  const lock = {
    task_id: "T0001",
    subtask_id: "",
    user_id: "7",
    timestamp: "2026-11-02T12:00:00Z",
    kind: "encoding",
    expires: "2026-11-03T12:00:00Z",
  };
  const envelope = (command: string, task_id: string) =>
    appendEnvelopeToPrBody("", {
      command,
      version: 1,
      user_id: "7",
      timestamp: "2026-11-03T11:59:50Z",
      input: { task_id },
    });
  const pr = (overrides: object) => ({
    number: 5,
    created_at: "2026-11-03T11:59:50Z",
    draft: false,
    user: { id: 7 },
    head: { ref: "zones-T0001-abcd" },
    body: envelope("campaign.submitZones", "T0001"),
    ...overrides,
  });
  const now = Date.parse("2026-11-03T12:00:30Z");
  const week = 7 * 24 * 60 * 60_000;
  const held = (prs: object[]) =>
    heldByOpenOperation(lock, prs as never, now, week);

  assert.equal(held([pr({})]), true);
  // The head branch names the task when there is no envelope.
  assert.equal(held([pr({ body: "", head: { ref: "encode-T0001" } })]), true);
  assert.equal(held([pr({ created_at: "2026-11-03T12:00:10Z" })]), false);
  assert.equal(held([pr({ user: { id: 8 } })]), false);
  assert.equal(
    held([pr({ body: envelope("campaign.submitZones", "T0002") })]),
    false,
  );
  assert.equal(
    held([pr({ body: envelope("campaign.submitComment", "T0001") })]),
    false,
  );
  assert.equal(held([pr({ draft: true })]), false);
  assert.equal(
    heldByOpenOperation(lock, [pr({})] as never, now + week, week),
    false,
  );
});

test("a pull request is decided against the locks in force when it was opened", () => {
  // A review lock that ran out at 10:00, kept in lock.csv for the holder's
  // pull request opened at 09:59 (heldByOpenOperation).
  const lock = {
    task_id: "T0001",
    subtask_id: "a",
    user_id: "7",
    timestamp: "2026-11-03T09:00:00Z",
    kind: "validation",
    expires: "2026-11-03T10:00:00Z",
  };
  const other = { ...lock, task_id: "T0002", user_id: "8" };
  const kept = [lock, other];
  const state = {
    header: STATE_HEADER,
    validationColumns: ["validate_status_1"],
    rows: [
      {
        task_id: "T0001",
        subtask_id: "",
        status: "validation_required",
        encoder: "9",
        encoded_at: "2026-11-02T12:00:00Z",
        validate_status_1: "",
      },
      {
        task_id: "T0001",
        subtask_id: "a",
        status: "validation_required",
        encoder: "",
        encoded_at: "",
        validate_status_1: "",
      },
    ],
  };
  const decide = (openedAt: string) => {
    const opening = locksAtOpening(kept, "7", openedAt);
    return {
      opening,
      verdict: checkValidation({
        state,
        locks: opening.decide,
        intent: { task_id: "T0001", subtask_id: "a", verdict: "pass" },
        author: "7",
        changedPaths: ["tracking/state.csv"],
        passThreshold: 1,
        failComment: null,
        now: "2026-11-03T10:40:00Z",
        expired: opening.expired,
      }),
    };
  };

  // Opened at 09:59, decided by a run at 10:40: accepted.
  const early = decide("2026-11-03T09:59:00Z");
  assert.deepEqual(early.opening, { decide: kept, expired: [] });
  assert.equal(early.verdict.ok, true);

  // Opened at 10:30 while the older pull request keeps the lock: the lock
  // counts as expired for it. Another person's lock stays in the decision.
  const late = decide("2026-11-03T10:30:00Z");
  assert.deepEqual(late.opening, { decide: [other], expired: [lock] });
  assert.equal(late.verdict.ok, false);
  assert.equal(!late.verdict.ok && late.verdict.reason, "claim_expired");
});

test("assembleSubmission splices the page, takes a checked opening and records the contribution", () => {
  const box = (i: number) => ({
    ulx: 100 * i,
    uly: 10,
    lrx: 100 * i + 90,
    lry: 90,
  });
  const base = buildFacsimileMei(
    {
      ...initialFacsimileModel([
        {
          image: "img/01.jpg",
          width: 400,
          height: 200,
          measures: [box(0), box(1)],
        },
        { image: "img/02.jpg", width: 400, height: 200, measures: [box(0)] },
      ]),
      headXml: buildPieceHead(
        { title: "Lied", composer: "" },
        emptySourceMetadata(),
        { date: "2026-11-06" },
      ),
    },
    { withBreaks: true },
  );
  // The volunteer encoded every page and changed the opening clef.
  const fork = base
    .replace(/<mRest\b[^>]*\/>/g, '<note dur="4" oct="4" pname="c"/>')
    .replace('clef.shape="G" clef.line="2"', 'clef.shape="F" clef.line="4"');
  const row = (task_id: string, locator: string, depends_on = ""): TaskRow => ({
    task_id,
    subtask_id: "",
    fragment: "sources/piece-01/score.mei",
    locator,
    allowlist: "",
    blocklist: "",
    depends_on,
  });
  const tasks = [
    row("P0001", "omr-layout"),
    row("T0001", "surface-1", "P0001"),
  ];
  const config =
    "pieces:\n" +
    '  - id: "piece-01"\n' +
    '    kind: "facsimile"\n' +
    '    preparation: "omr-instruments"\n' +
    '    path: "sources/piece-01/score.mei"\n' +
    "    zones: []\n";

  const mei = assembleSubmission({
    task: tasks[1],
    tasks,
    configYaml: config,
    baseMei: base,
    forkMei: fork,
    contributions: [
      {
        name: "volunteer",
        message: "Encoding of T0001",
        isodate: "2026-11-06",
      },
    ],
  });

  // Page 1's two measures come from the fork, page 2 stays as in the base.
  assert.equal((mei.match(/<note /g) ?? []).length, 2);
  assert.equal((mei.match(/<mRest\b/g) ?? []).length, 1);
  assert.equal(parseScoreDef(mei).staves[0].clefShape, "F");
  assert.match(mei, /volunteer/);
  assert.match(mei, /Encoding of T0001/);
});

test("assembleSubmission keeps the campaign's header for a whole-file task", () => {
  const base = buildFacsimileMei(
    {
      ...initialFacsimileModel([
        {
          image: "img/01.jpg",
          width: 400,
          height: 200,
          measures: [{ ulx: 0, uly: 10, lrx: 90, lry: 90 }],
        },
      ]),
      headXml: buildPieceHead(
        { title: "Lied", composer: "" },
        emptySourceMetadata(),
        { date: "2026-11-06" },
      ),
    },
    { withBreaks: true },
  );
  // The fork renames the piece, credits someone and adds three applications.
  const fork = recordApplications(
    base
      .replace(/<mRest\b[^>]*\/>/g, '<note dur="4" oct="4" pname="c"/>')
      .replace(">Lied</title>", ">Mallory's Lied</title>"),
    [
      { name: "Uploaded encoding" },
      { name: "Other tool" },
      {
        name: "Musibot mzk-staff 2",
        isodate: "2026-11-20",
        description: "Staff transcription by the pipeline mzk-staff 2.",
      },
    ],
  );
  const task: TaskRow = {
    task_id: "T0001",
    subtask_id: "",
    fragment: "sources/piece-01/score.mei",
    locator: "",
    allowlist: "",
    blocklist: "",
    depends_on: "",
  };
  const input = {
    task,
    tasks: [task],
    configYaml: null,
    forkMei: fork,
    contributions: [
      {
        name: "volunteer",
        message: "Encoding of T0001",
        isodate: "2026-11-06",
      },
    ],
  };

  const mei = assembleSubmission({ ...input, baseMei: base });
  assert.match(mei, /<note /);
  assert.match(mei, />Lied<\/title>/);
  assert.doesNotMatch(mei, /Mallory/);
  const apps = applicationsIn(mei);
  // The template's own entry, then the two the coordinator carries over.
  assert.deepEqual(apps, [
    { name: "Let's Encode!" },
    { name: "Uploaded encoding" },
    {
      name: "Musibot mzk-staff 2",
      isodate: "2026-11-20",
      description: "Staff transcription by the pipeline mzk-staff 2.",
    },
  ]);
  assert.match(mei, /Encoding of T0001/);
  assert.throws(
    () => assembleSubmission({ ...input, baseMei: null }),
    /missing from the campaign/,
  );
  // The whole file would replace the work of the piece's page tasks.
  assert.throws(
    () =>
      assembleSubmission({
        ...input,
        tasks: [task, { ...task, task_id: "T0002", locator: "surface-1" }],
        baseMei: base,
      }),
    /would replace their work/,
  );
  assert.throws(
    () =>
      assembleSubmission({
        ...input,
        task: { ...task, locator: "suface-1" },
        baseMei: base,
      }),
    /addresses no part of the score/,
  );
});

test("a verdict comment's contract line is split off", () => {
  assert.deepEqual(splitContract(`✅ Claim accepted.\n\n${contractMarker()}`), {
    text: "✅ Claim accepted.",
    contract: AUTOMATION_CONTRACT,
  });
  assert.deepEqual(splitContract("✅ Claim accepted."), {
    text: "✅ Claim accepted.",
    contract: null,
  });
});

test("a rejection says when an expired claim was released", () => {
  assert.equal(rejectionOutcome("mei_invalid", true), "No changes were made.");
  assert.match(
    rejectionOutcome("claim_expired", true),
    /released; any unsubmitted work on its task branch was kept/,
  );
  assert.equal(
    rejectionOutcome("claim_expired", false),
    "The claim had run out and has been released.",
  );
});

test("a campaign operation is told from any other pull request", () => {
  assert.equal(isCampaignOperation(["tracking/lock.csv"], null, "x"), true);
  assert.equal(isCampaignOperation(["README.md"], null, "encode-T0001"), true);
  assert.equal(isCampaignOperation(["README.md"], null, "fix-typo"), false);
});

test("spliceTaskPart splices a page for a page locator and a segment for a segment locator", () => {
  const measure = (n: number) =>
    `<measure xml:id="m${n}"><staff><layer><mRest/></layer></staff></measure>`;
  const base =
    `<mei><music><body><mdiv xml:id="mv"><score>` +
    `<section xml:id="A"><pb facs="#surface-1"/>${measure(1)}${measure(2)}</section>` +
    `<section xml:id="B">${measure(3)}<pb facs="#surface-2"/>${measure(4)}</section>` +
    `</score></mdiv></body></music></mei>`;
  const fork = base.replaceAll("<mRest/>", "<note/>");
  const notesIn = (mei: string | null) =>
    [...(mei ?? "").matchAll(/<measure xml:id="(m\d)"><staff><layer><note/g)]
      .map((m) => m[1])
      .join(" ");
  assert.equal(notesIn(spliceTaskPart(base, fork, "surface-1")), "m1 m2 m3");
  assert.equal(
    spliceTaskPart(base, fork, "surface-1"),
    splicePage(base, fork, "surface-1"),
  );
  assert.equal(notesIn(spliceTaskPart(base, fork, "segment-B")), "m3 m4");
  assert.equal(
    spliceTaskPart(base, fork, "segment-B"),
    spliceSegment(base, fork, "B"),
  );
  for (const other of ["", "score-setup", "repeats-B"])
    assert.equal(spliceTaskPart(base, fork, other), null);
  assert.throws(
    () => spliceTaskPart(base, fork, "segment-C"),
    /The score has no C\./,
  );
});
