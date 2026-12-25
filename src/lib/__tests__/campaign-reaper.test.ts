import { test } from "node:test";
import assert from "node:assert/strict";

import {
  claimMissing,
  liveLocks,
  reapedLocks,
  reapLocks,
} from "../campaign-reaper.ts";
import type { HistoryRow, LockRow } from "../campaign-tables.ts";

const NOW = "2026-06-25T12:00:00Z";
const lock = (
  task_id: string,
  expires: string,
  kind = "encoding",
): LockRow => ({
  task_id,
  subtask_id: kind === "validation" ? "S0001" : "",
  user_id: "bob",
  timestamp: "2026-06-25T08:00:00Z",
  kind,
  expires,
});

test("the boundary is strict: exactly at expires is kept, just after is removed", () => {
  const at = reapLocks({
    locks: [lock("T1", "2026-06-25T12:00:00Z")],
    now: NOW,
  });
  assert.equal(at.removed.length, 0);

  const over = reapLocks({
    locks: [lock("T1", "2026-06-25T11:59:00Z")],
    now: NOW,
  });
  assert.equal(over.removed.length, 1);
});

test("removes locks whose expires is unparseable or empty; keeps all when now is unparseable", () => {
  const { kept, removed } = reapLocks({
    locks: [lock("T1", "not-a-date"), lock("T2", "")],
    now: NOW,
  });
  assert.equal(kept.length, 0);
  assert.equal(removed.length, 2);

  const invalidNow = reapLocks({
    locks: [lock("T1", "2026-06-25T09:00:00Z")],
    now: "not-a-date",
  });
  assert.equal(invalidNow.kept.length, 1);
  assert.equal(invalidNow.removed.length, 0);
});

test("liveLocks keeps the locks in force at the given time", () => {
  const locks = [
    lock("T1", "2026-06-25T13:00:00Z"),
    lock("T2", "2026-06-25T11:00:00Z"),
  ];
  assert.deepEqual(
    liveLocks(locks, Date.parse(NOW)).map((l) => l.task_id),
    ["T1"],
  );
});

test("claimMissing matches only the author's own lock on the row and kind", () => {
  const expired = [lock("T1", "2026-06-25T11:00:00Z")];
  const key = { task_id: "T1", subtask_id: "", kind: "encoding" };
  assert.equal(claimMissing([], expired, key, "bob"), "claim_expired");
  assert.equal(claimMissing([], expired, key, "carol"), "not_lock_holder");
  assert.equal(
    claimMissing([], expired, { ...key, kind: "validation" }, "bob"),
    "not_lock_holder",
  );
  assert.equal(claimMissing(expired, [], key, "bob"), null);
});

test("reapedLocks lists reaped locks not claimed again by their holder", () => {
  const row = (
    task_id: string,
    user_id: string,
    action: string,
    outcome: string,
    detail = "",
  ): HistoryRow => ({
    timestamp: NOW,
    task_id,
    subtask_id: "",
    user_id,
    action,
    outcome,
    detail,
  });
  const reaped = reapedLocks([
    row("T1", "bob", "claim_encoding", "accepted"),
    row("T1", "bob", "reap", "released", "encoding"),
    row("T2", "bob", "reap", "released_with_work", "encoding"),
    row("T2", "bob", "claim_encoding", "accepted"),
    row("T3", "bob", "reap", "released", "encoding"),
    row("T3", "bob", "claim_encoding", "rejected", "max_claims"),
    row("T4", "bob", "reap", "released", "encoding"),
    row("T4", "carol", "claim_encoding", "accepted"),
  ]);
  assert.deepEqual(
    reaped.map((l) => `${l.task_id}:${l.user_id}:${l.kind}`),
    ["T1:bob:encoding", "T3:bob:encoding", "T4:bob:encoding"],
  );
  const key = { task_id: "T1", subtask_id: "", kind: "encoding" };
  assert.equal(claimMissing([], reaped, key, "bob"), "claim_expired");
  assert.equal(
    claimMissing([], reaped, { ...key, task_id: "T2" }, "bob"),
    "not_lock_holder",
  );
});
