import { test } from "node:test";
import assert from "node:assert/strict";

import {
  parseCommentCsv,
  parseHistoryCsv,
  parseLockCsv,
  serializeStateCsv,
  COMMENT_PATH,
  HISTORY_PATH,
  LOCK_PATH,
  STATE_PATH,
  TASK_PATH,
} from "../campaign-tables.ts";
import {
  acceptedEncoding,
  assembleEncoding,
  decideValidation,
  encodingContributions,
  encodingInputGap,
  encodingPrecheck,
  encodingVerdict,
  outsideNote,
  submitComment,
  submitCommit,
  submittedSideFiles,
  validationIntent,
} from "../coordinator-submission.ts";
import type { ValidationIntent } from "../coordinator-submission.ts";
import {
  failComment,
  fileOf,
  historyRow,
  lock,
  NOW,
  pathsOf,
  PR,
  TRAILER,
} from "./coordinator-fixture.ts";
import { liedModel, scoreOf } from "./score-fixture.ts";
import { commentCsv, stateTable, taskTable } from "./tables-fixture.ts";

const TASKS = taskTable(
  "T0001,,sources/score.mei,segment-mdiv-1",
  "T0001,S0001,sources/score.mei,segment-mdiv-1",
  "P0001,,sources/piece/score.mei,measure-zones",
);
const encodingState = () =>
  stateTable(
    "T0001,,encoding_required",
    "T0001,S0001,pending",
    "P0001,,encoding_required",
  );
const reviewState = () =>
  stateTable(
    "T0001,,validation_required,99,2026-06-25T09:00:00Z",
    "T0001,S0001,validation_required",
  );

const reviewLock = lock({ subtask_id: "S0001", kind: "validation" });
const T0001 = TASKS[0];

// --- Encoding --------------------------------------------------------------

test("an encoding precheck resolves the task and rejects before the file is read", () => {
  const args = {
    tasks: TASKS,
    state: encodingState(),
    locks: [lock()],
    envelope: null,
    headRef: "encode-T0001",
    author: "42",
    changedPaths: ["sources/score.mei"],
    now: NOW,
    expired: [],
  };
  assert.deepEqual(encodingPrecheck(args), { task: T0001 });
  const envelope = {
    command: "campaign.submitEncoding",
    version: 1,
    user_id: "42",
    timestamp: NOW,
    input: { task_id: "T0001" },
  };
  assert.deepEqual(encodingPrecheck({ ...args, headRef: "x", envelope }), {
    task: T0001,
  });
  assert.deepEqual(encodingPrecheck({ ...args, headRef: "encode-T0009" }), {
    rejected: { ok: false, reason: "unknown_task" },
  });
  assert.deepEqual(encodingPrecheck({ ...args, locks: [] }), {
    rejected: {
      ok: false,
      reason: "not_lock_holder",
      detail: "",
      history: historyRow("submit_encoding", "rejected", "not_lock_holder"),
    },
  });
  const expired = encodingPrecheck({
    ...args,
    locks: [],
    expired: [lock()],
  });
  assert.equal(
    "rejected" in expired && expired.rejected.reason,
    "claim_expired",
  );
});

test("an encoding cannot be assembled without the fork's file, the score or config.yaml", () => {
  const args = {
    task: T0001,
    forkMei: "<mei/>",
    baseMei: "<mei/>",
    configText: null,
    needsConfig: false,
  };
  assert.equal(encodingInputGap(args), null);
  assert.deepEqual(
    encodingInputGap({ ...args, forkMei: null, baseMei: null }),
    {
      detail: "sources/score.mei is missing from the fork.",
      baseFailed: false,
    },
  );
  assert.deepEqual(encodingInputGap({ ...args, baseMei: null }), {
    detail: "sources/score.mei is missing from the campaign.",
    baseFailed: true,
  });
  assert.deepEqual(encodingInputGap({ ...args, needsConfig: true }), {
    detail: "config.yaml is missing from the campaign.",
    baseFailed: true,
  });
  assert.equal(
    encodingInputGap({ ...args, needsConfig: true, configText: "pieces:\n" }),
    null,
  );
});

test("an encoding's contributions name the kept work, then the author's newest message", () => {
  const kept = [
    {
      row: historyRow("reap", "released_with_work", "encoding", {
        timestamp: "2026-06-20T10:00:00Z",
        user_id: "77",
      }),
      login: "carol",
    },
    {
      row: historyRow("reap", "released_with_work", "encoding", {
        timestamp: "2026-06-21T10:00:00Z",
        user_id: "78",
      }),
      login: null,
    },
  ];
  const args = {
    task: T0001,
    kept,
    commitMessages: [
      "Fix the slurs",
      "Transcription draft of page 2",
      "Let's Encode: start from kept work",
    ],
    pr: PR,
    pastHistory: [historyRow("claim_encoding", "accepted")],
    now: NOW,
  };
  assert.deepEqual(encodingContributions(args), [
    {
      name: "carol",
      id: "77",
      message: "Unsubmitted work on T0001, kept when the claim expired.",
      isodate: "2026-06-20",
      application: "mei-friend",
    },
    {
      name: "ghost",
      id: "78",
      message: "Unsubmitted work on T0001, kept when the claim expired.",
      isodate: "2026-06-21",
      application: "mei-friend",
    },
    {
      name: "bob",
      id: "42",
      message: "Fix the slurs",
      isodate: "2026-06-25",
      application: "mei-friend",
    },
  ]);

  const [own] = encodingContributions({
    ...args,
    kept: [],
    commitMessages: [],
    pastHistory: [historyRow("review_edit", "accepted")],
  });
  assert.equal(
    own.message,
    "Corrected during review: Encoding of T0001 accepted.",
  );
  const [preTask] = encodingContributions({
    ...args,
    task: TASKS[2],
    kept: [],
  });
  assert.equal(preTask.application, undefined);
  assert.throws(
    () => encodingContributions({ ...args, pr: { ...PR, authorLogin: "" } }),
    /^Error: Pull request #7 names no author login\.$/,
  );
});

test("an encoding is assembled, or its failure says whose side failed", () => {
  const base = scoreOf(liedModel(1));
  const fork = base.replace(
    /<mRest\b[^>]*\/>/g,
    '<note dur="4" oct="4" pname="c"/>',
  );
  const contributions = [
    { name: "bob", message: "Encoding of T0001", isodate: "2026-06-25" },
  ];
  const args = {
    task: T0001,
    tasks: TASKS,
    baseMei: base,
    forkMei: fork,
    contributions,
  };
  const whole = assembleEncoding(args);
  assert.equal(whole.detail, "");
  assert.equal(whole.baseFailed, false);
  assert.match(whole.mei ?? "", /<note /);
  assert.match(whole.mei ?? "", /Encoding of T0001/);

  const baseFault = assembleEncoding({ ...args, baseMei: "<mei></mei>" });
  assert.deepEqual(baseFault, {
    mei: null,
    detail:
      "Could not join Movement 1 into the campaign's score: The score has no Movement 1.",
    baseFailed: true,
    spliceError: "The score has no Movement 1.",
  });
  const forkFault = assembleEncoding({ ...args, forkMei: "<mei></mei>" });
  assert.equal(forkFault.mei, null);
  assert.equal(forkFault.baseFailed, false);
});

test("an encoding's verdict names a join fault splice_invalid and keeps its detail", () => {
  const args = {
    tasks: TASKS,
    state: encodingState(),
    locks: [lock()],
    task: T0001,
    author: "42",
    changedPaths: ["sources/score.mei"],
    meiValid: true,
    joinFailed: false,
    detail: "",
    now: NOW,
    expired: [],
  };
  const accepted = encodingVerdict(args);
  assert.ok(!("rejected" in accepted));
  assert.deepEqual(accepted.locks, []);
  assert.equal(accepted.history.outcome, "accepted");
  assert.equal(accepted.history.detail, "");

  const invalid = encodingVerdict({
    ...args,
    meiValid: false,
    detail: "sources/score.mei:bad",
  });
  assert.deepEqual(invalid, {
    rejected: {
      ok: false,
      reason: "mei_invalid",
      detail: "sources/score.mei:bad",
      history: historyRow("submit_encoding", "rejected", "mei_invalid"),
    },
  });
  const join = encodingVerdict({
    ...args,
    meiValid: false,
    joinFailed: true,
    detail: "d",
  });
  assert.equal("rejected" in join && join.rejected.reason, "splice_invalid");
  assert.equal("rejected" in join && join.rejected.detail, "d");
  // Only the MEI rejections carry the detail; joinFailed changes no other.
  const noClaim = encodingVerdict({
    ...args,
    locks: [],
    meiValid: false,
    joinFailed: true,
    detail: "d",
  });
  assert.equal(
    "rejected" in noClaim && noClaim.rejected.reason,
    "not_lock_holder",
  );
  assert.equal("rejected" in noClaim && noClaim.rejected.detail, "");
});

test("only the side files a submission changed are taken from the fork", () => {
  const layout = TASKS[2];
  assert.deepEqual(submittedSideFiles(T0001, ["sources/score.mei"]), []);
  const sides = submittedSideFiles(layout, [
    "sources/piece/score.mei",
    "sources/piece/layout.json",
    "sources/piece/layout-corrected.json",
  ]);
  assert.ok(sides.length > 0);
  assert.ok(sides.every((p) => p.startsWith("sources/piece/")));
  assert.deepEqual(submittedSideFiles(layout, ["sources/piece/score.mei"]), []);
});

test("an accepted encoding commits the score, side files, state and locks", () => {
  const state = encodingState();
  const held = lock({ task_id: "T0005" });
  const accepted = {
    state,
    locks: [lock({ task_id: "T0002" })],
    history: historyRow("submit_encoding", "accepted"),
  };
  const decision = acceptedEncoding({
    pr: PR,
    task: T0001,
    tasks: TASKS,
    mei: "<mei/>",
    sideFiles: [
      { path: "a.json", content: "{}" },
      { path: "b.json", content: null },
    ],
    accepted,
    held: [held],
    pastHistory: [],
  });
  assert.equal(decision.ok, true);
  assert.equal(decision.history, accepted.history);
  assert.deepEqual(pathsOf(decision.files!), [
    "sources/score.mei",
    "a.json",
    STATE_PATH,
    LOCK_PATH,
  ]);
  assert.equal(fileOf(decision.files!, STATE_PATH), serializeStateCsv(state));
  assert.deepEqual(parseLockCsv(fileOf(decision.files!, LOCK_PATH)!), [
    ...accepted.locks,
    held,
  ]);
  assert.equal(decision.message, "Accept encoding of T0001 by bob");

  // Only a segmentation plans tasks.
  const layout = acceptedEncoding({
    pr: PR,
    task: TASKS[2],
    tasks: TASKS,
    mei: scoreOf(liedModel(1)),
    sideFiles: [],
    accepted,
    held: [],
    pastHistory: [],
  });
  assert.ok(!layout.files!.some((f) => f.path === TASK_PATH));
});

// --- Validation ------------------------------------------------------------

const PASS_PATCH =
  "@@ -3 +3 @@\n-T0001,S0001,validation_required,,,\n+T0001,S0001,validation_required,,,pass";
const FAIL_PATCH = PASS_PATCH.replace(/pass$/, "fail");
const COMMENT_APPEND =
  "@@ -1 +1,3 @@\n+,T0001,S0001,fail,,,,,,,,Slur missing.,\n+,T0001,S0001,fail,12,134,,,,,,Repeat end missing.,";

test("a review verdict's intent is one validation cell and the notes of a fail", () => {
  const args = {
    prFiles: [{ filename: STATE_PATH, patch: PASS_PATCH }],
    changedPaths: [STATE_PATH],
    state: reviewState(),
    author: "42",
    now: NOW,
  };
  assert.deepEqual(validationIntent(args), {
    task_id: "T0001",
    subtask_id: "S0001",
    status: "pass",
    failComments: [],
    wantsComments: true,
  });
  const fail = validationIntent({
    ...args,
    prFiles: [
      { filename: STATE_PATH, patch: FAIL_PATCH },
      { filename: COMMENT_PATH, patch: COMMENT_APPEND },
    ],
    changedPaths: [STATE_PATH, COMMENT_PATH],
  });
  assert.ok(!("rejected" in fail));
  assert.equal(fail.status, "fail");
  assert.deepEqual(
    fail.failComments.map((c) => c.body),
    ["Slur missing.", "Repeat end missing."],
  );
  assert.equal(fail.wantsComments, true);
  const bareFail = validationIntent({
    ...args,
    prFiles: [{ filename: STATE_PATH, patch: FAIL_PATCH }],
  });
  assert.ok(!("rejected" in bareFail));
  assert.equal(bareFail.wantsComments, false);

  assert.deepEqual(validationIntent({ ...args, prFiles: [] }), {
    rejected: { ok: false, reason: "malformed_validation" },
  });
  // A changed status cell is not a validation column.
  assert.deepEqual(
    validationIntent({
      ...args,
      prFiles: [
        {
          filename: STATE_PATH,
          patch:
            "@@\n-T0001,S0001,validation_required,,,\n+T0001,S0001,completed,,,",
        },
      ],
    }),
    { rejected: { ok: false, reason: "malformed_validation" } },
  );
  assert.deepEqual(
    validationIntent({
      ...args,
      prFiles: [
        { filename: STATE_PATH, patch: PASS_PATCH.replace(/pass$/, "maybe") },
      ],
    }),
    {
      rejected: {
        ok: false,
        reason: "invalid_verdict",
        history: historyRow(
          "submit_validation",
          "rejected",
          "invalid_verdict",
          { subtask_id: "S0001" },
        ),
      },
    },
  );
});

const intent = (over: Partial<ValidationIntent> = {}): ValidationIntent => ({
  task_id: "T0001",
  subtask_id: "S0001",
  status: "pass",
  failComments: [],
  wantsComments: true,
  ...over,
});

/** What a review verdict on T0001/S0001 is decided against. */
const reviewArgs = () => ({
  pr: PR,
  state: reviewState(),
  locks: [reviewLock],
  configText: null,
  baseCommentCsv: null,
  changedPaths: [STATE_PATH],
  now: NOW,
  expired: [],
  held: [],
  newId: () => "abcd1234",
});

test("an accepted pass records the verdict and resolves the change requests", () => {
  const held = lock({ task_id: "T0005" });
  const args = {
    ...reviewArgs(),
    intent: intent(),
    baseCommentCsv: commentCsv("c1,T0001,S0001,fail,,,,99,t,,,Fix it"),
    held: [held],
  };
  const pass = decideValidation(args);
  assert.equal(pass.ok, true);
  assert.equal(pass.history?.detail, "pass");
  assert.equal(pass.history?.action, "submit_validation");
  assert.deepEqual(parseLockCsv(fileOf(pass.files!, LOCK_PATH)!), [held]);
  assert.equal(
    parseCommentCsv(fileOf(pass.files!, COMMENT_PATH)!)[0].resolved,
    "true",
  );
  assert.equal(pass.message, "Record pass validation of T0001/S0001 by bob");
  // No open change request: the comment table is not written.
  const clean = decideValidation({ ...args, baseCommentCsv: null });
  assert.deepEqual(pathsOf(clean.files!), [STATE_PATH, LOCK_PATH]);
});

let ids = 0;
test("an accepted fail records the verdict with its re-authored notes", () => {
  const fail = decideValidation({
    ...reviewArgs(),
    intent: intent({
      status: "fail",
      failComments: [
        failComment({ comment_id: "forged", author_id: "1" }),
        failComment({ page: "12", measure_start: "134" }),
      ],
    }),
    baseCommentCsv: commentCsv("c1,T0001,,comment,,,,99,t,,,Hi"),
    changedPaths: [STATE_PATH, COMMENT_PATH],
    newId: () => `id${++ids}`,
  });
  assert.equal(fail.ok, true);
  assert.equal(fail.history?.detail, "fail");
  const comments = parseCommentCsv(fileOf(fail.files!, COMMENT_PATH)!);
  assert.equal(comments.length, 3);
  assert.deepEqual(comments[1], {
    ...failComment(),
    comment_id: "id1",
    author_id: "42",
    timestamp: NOW,
  });
  assert.deepEqual(comments[2], {
    ...failComment({ page: "12", measure_start: "134" }),
    comment_id: "id2",
    author_id: "42",
    timestamp: NOW,
  });
  assert.equal(fail.message, "Record fail validation of T0001/S0001 by bob");
});

test("a rejected verdict carries only its history row", () => {
  const rejected = decideValidation({
    ...reviewArgs(),
    intent: intent({ status: "fail" }),
  });
  assert.deepEqual(rejected, {
    ok: false,
    reason: "fail_without_comment",
    history: historyRow(
      "submit_validation",
      "rejected",
      "fail_without_comment",
      { subtask_id: "S0001" },
    ),
  });
});

// --- Commit and comment ----------------------------------------------------

test("a submission commits its files, history and the kept locks", () => {
  const expired = lock({ task_id: "T0009" });
  const kept = lock({ task_id: "T0002" });
  const base = {
    pr: PR,
    kind: "encoding" as const,
    locks: [kept],
    removed: [expired],
    keptWork: new Set([expired]),
    historyCsv: "",
    now: NOW,
    envelope: null,
  };
  const accepted = submitCommit({
    ...base,
    outcome: {
      ok: true,
      history: historyRow("submit_encoding", "accepted"),
      files: [
        { path: "sources/score.mei", content: "<mei/>" },
        { path: LOCK_PATH, content: "own" },
      ],
      message: "Accept encoding of T0001 by bob",
    },
  });
  assert.deepEqual(pathsOf(accepted.files), [
    "sources/score.mei",
    LOCK_PATH,
    HISTORY_PATH,
  ]);
  assert.equal(fileOf(accepted.files, LOCK_PATH), "own");
  const rows = parseHistoryCsv(fileOf(accepted.files, HISTORY_PATH)!);
  assert.deepEqual(
    rows.map((r) => [r.task_id, r.action, r.outcome]),
    [
      ["T0009", "reap", "released_with_work"],
      ["T0001", "submit_encoding", "accepted"],
    ],
  );
  assert.equal(rows[1].pr, "7");
  assert.equal(accepted.history.pr, "7");
  assert.equal(accepted.message, `Accept encoding of T0001 by bob${TRAILER}`);

  const rejected = submitCommit({
    ...base,
    kind: "validation",
    outcome: {
      ok: false,
      reason: "claim_expired",
      history: historyRow("submit_validation", "rejected"),
    },
  });
  assert.deepEqual(pathsOf(rejected.files), [HISTORY_PATH, LOCK_PATH]);
  assert.deepEqual(parseLockCsv(fileOf(rejected.files, LOCK_PATH)!), [kept]);
  assert.equal(
    rejected.message,
    "Reject validation submission by bob (claim_expired)",
  );
  const noExpiry = submitCommit({
    ...base,
    removed: [],
    outcome: {
      ok: false,
      reason: "mei_invalid",
      history: historyRow("submit_encoding", "rejected"),
    },
  });
  assert.deepEqual(pathsOf(noExpiry.files), [HISTORY_PATH]);
});

test("a submission's comment says what was accepted or why not, with its detail", () => {
  assert.equal(
    submitComment("validation", { ok: true }),
    "✅ Submission accepted (review).",
  );
  assert.equal(
    submitComment("encoding", { ok: true }),
    "✅ Submission accepted (encoding).",
  );
  assert.equal(
    submitComment("encoding", {
      ok: true,
      detail: outsideNote("measures 7–9", "segment-mdiv-1"),
    }),
    "✅ Submission accepted (encoding). Your changes in measures 7–9 were not kept, because they are outside this task's segment.",
  );
  assert.equal(
    submitComment("encoding", {
      ok: false,
      reason: "mei_invalid",
      detail: "sources/score.mei:bad `x`",
    }),
    "❌ Submission rejected: `mei_invalid` — the automatic check found errors in the score. No changes were made. `sources/score.mei:bad 'x'`",
  );
  assert.equal(
    submitComment("encoding", { ok: false, reason: "wrong_state" }),
    "❌ Submission rejected: `wrong_state` — this task was already submitted. No changes were made.",
  );
  assert.match(
    submitComment("validation", { ok: false, reason: "wrong_state" }),
    /this is not possible now/,
  );
  assert.match(
    submitComment("encoding", {
      ok: false,
      reason: "claim_expired",
      work: "kept",
    }),
    /any unsubmitted changes were kept\.$/,
  );
  assert.match(
    submitComment("validation", { ok: false, reason: "claim_expired" }),
    /The review was given back\.$/,
  );
});
