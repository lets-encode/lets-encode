import { test } from "node:test";
import assert from "node:assert/strict";

import {
  parseHistoryCsv,
  parseLockCsv,
  parseStateCsv,
  HISTORY_PATH,
  LOCK_PATH,
  STATE_PATH,
} from "../campaign-tables.ts";
import {
  CATCHUP_MAX_AGE_MS,
  CATCHUP_MIN_AGE_MS,
  catchUpDue,
  expiredLocks,
  expiryRows,
  reachedReviews,
  reapCommit,
  undecidedPullRequests,
  UNDECIDED_COMMENT,
} from "../coordinator-maintenance.ts";
import {
  fileOf,
  historyRow,
  lock,
  NOW,
  pathsOf,
} from "./coordinator-fixture.ts";
import { stateCsv2 } from "./tables-fixture.ts";

/** A claim that ran out before NOW. */
const expiredLock = (over: Parameters<typeof lock>[0] = {}) =>
  lock({ expires: "2026-06-25T09:00:00Z", ...over });

test("an expired lock's history row says whether its work was kept", () => {
  const a = expiredLock();
  const b = expiredLock({
    task_id: "T0002",
    subtask_id: "S0001",
    kind: "validation",
  });
  assert.deepEqual(expiryRows([a, b], NOW, new Set([a])), [
    historyRow("reap", "released_with_work", "encoding"),
    historyRow("reap", "released", "validation", {
      task_id: "T0002",
      subtask_id: "S0001",
    }),
  ]);
  assert.deepEqual(expiryRows([], NOW, new Set()), []);
});

test("without a history table the expired locks are the dropped ones", () => {
  const removed = [expiredLock()];
  assert.deepEqual(expiredLocks(removed, null), removed);
});

const LOWERED_STATE = stateCsv2(
  "T0001,,validation_required,99,t",
  "T0001,S0001,validation_required,,,pass|77|t",
);

test("reviews reaching a lowered pass threshold are completed", () => {
  assert.equal(reachedReviews(null, "pass_threshold: 1\n", []), null);
  assert.equal(reachedReviews(LOWERED_STATE, null, []), null);
  const reached = reachedReviews(LOWERED_STATE, "pass_threshold: 1\n", [])!;
  assert.deepEqual(
    reached.completed.map((r) => [r.task_id, r.subtask_id]),
    [["T0001", "S0001"]],
  );
  // A held review claim leaves the completion to its verdict.
  assert.equal(
    reachedReviews(LOWERED_STATE, "pass_threshold: 1\n", [
      lock({ subtask_id: "S0001", kind: "validation" }),
    ]),
    null,
  );
});

test("the reaper commits expiries, the kept locks and completed reviews", () => {
  const expired = expiredLock();
  const kept = lock({ task_id: "T0002" });
  const reached = reachedReviews(LOWERED_STATE, "pass_threshold: 1\n", []);
  const args = { keptWork: new Set<never>(), historyCsv: "", now: NOW };
  const both = reapCommit({
    ...args,
    kept: [kept],
    removed: [expired],
    reached,
  });
  assert.deepEqual(pathsOf(both.files), [HISTORY_PATH, LOCK_PATH, STATE_PATH]);
  assert.deepEqual(
    parseHistoryCsv(fileOf(both.files, HISTORY_PATH)!).map((r) => [
      r.task_id,
      r.subtask_id,
      r.user_id,
      r.action,
      r.outcome,
      r.detail,
    ]),
    [
      ["T0001", "", "42", "reap", "released", "encoding"],
      ["T0001", "S0001", "", "complete_review", "accepted", "pass_threshold"],
    ],
  );
  assert.deepEqual(parseLockCsv(fileOf(both.files, LOCK_PATH)!), [kept]);
  assert.equal(
    parseStateCsv(fileOf(both.files, STATE_PATH)!).rows[1].status,
    "completed",
  );
  assert.equal(
    both.message,
    "Release 1 stale lock(s): T0001; Complete 1 review(s) at the pass threshold: T0001/S0001",
  );

  const locksOnly = reapCommit({
    ...args,
    kept: [],
    removed: [expired, expiredLock({ task_id: "T0004" })],
    reached: null,
  });
  assert.deepEqual(pathsOf(locksOnly.files), [HISTORY_PATH, LOCK_PATH]);
  assert.equal(locksOnly.message, "Release 2 stale lock(s): T0001, T0004");

  const reviewsOnly = reapCommit({
    ...args,
    kept: [kept],
    removed: [],
    reached,
  });
  assert.deepEqual(pathsOf(reviewsOnly.files), [HISTORY_PATH, STATE_PATH]);
  assert.equal(
    reviewsOnly.message,
    "Complete 1 review(s) at the pass threshold: T0001/S0001",
  );
});

const nowMs = Date.parse(NOW);
const aged = (
  number: number,
  ageMs: number,
  over: { draft?: boolean; type?: string } = {},
) => ({
  number,
  created_at: new Date(nowMs - ageMs).toISOString(),
  draft: over.draft ?? false,
  user: { type: over.type ?? "User" },
});

test("the catch-up pass closes the oldest and processes the due, oldest first", () => {
  const open = [
    aged(1, CATCHUP_MIN_AGE_MS - 1),
    aged(2, CATCHUP_MIN_AGE_MS),
    aged(3, CATCHUP_MAX_AGE_MS),
    aged(4, CATCHUP_MAX_AGE_MS + 1),
    aged(5, 60 * 60_000),
    aged(6, 60 * 60_000, { draft: true }),
    aged(7, 60 * 60_000, { type: "Bot" }),
    aged(8, CATCHUP_MAX_AGE_MS + 1, { draft: true }),
    aged(9, CATCHUP_MAX_AGE_MS + 1, { type: "Bot" }),
  ];
  assert.deepEqual(
    undecidedPullRequests(open, nowMs).map((pr) => pr.number),
    [4],
  );
  assert.deepEqual(
    catchUpDue(open, nowMs).map((pr) => pr.number),
    [3, 5, 2],
  );
  assert.deepEqual(catchUpDue([], nowMs), []);
});

test("an undecided pull request's comment is a rejection", () => {
  assert.match(UNDECIDED_COMMENT, /^❌ Not processed: /);
  assert.match(UNDECIDED_COMMENT, /No changes were made\. Submit it again\.$/);
});
