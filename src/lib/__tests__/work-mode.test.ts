import { test } from "node:test";
import assert from "node:assert/strict";

import { buildBoard } from "../campaign-board.ts";
import { parseStateCsv, parseTaskCsv } from "../campaign-tables.ts";
import type { LockRow } from "../campaign-tables.ts";
import { workMode } from "../work-mode.ts";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const lock = (user_id: string, kind: "encoding" | "validation"): LockRow => ({
  task_id: "P1",
  subtask_id: kind === "validation" ? "S1" : "",
  user_id,
  timestamp: "2026-12-23T11:00:00Z",
  kind,
  expires: "2026-12-24T11:00:00Z",
});

/** The card of a piece's first task, encoded by user 1 once submitted. */
function cardOf(
  status: string,
  {
    viewer = "2",
    locator = "segmentation",
    locks = [] as LockRow[],
    pass = "",
  } = {},
) {
  const encoder = status === "encoding_required" ? "" : "1";
  const at = encoder && "2026-12-23T10:00:00Z";
  const { rows, validationColumns } = parseStateCsv(
    "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n" +
      `P1,,${status},${encoder},${at},\n` +
      `P1,S1,${status},,,${pass}\n`,
  );
  const board = buildBoard(
    {
      taskDefs: parseTaskCsv(
        "task_id,subtask_id,fragment,locator,assignee,difficulty,depends_on\n" +
          `P1,,sources/piece-1/score.mei,${locator},,,\n` +
          `P1,S1,sources/piece-1/score.mei,${locator},,,\n`,
      ),
      rows,
      validationColumns,
      locks,
      passThreshold: 1,
    },
    [],
    [],
    viewer,
    { "1": "anna", "2": "ben" },
    {},
    NOW,
  );
  return board.columns.flatMap((c) => c.cards)[0];
}
const logins = { "1": "anna", "2": "ben" };
const brief = (m: ReturnType<typeof workMode>) => [
  m.kind,
  m.stage,
  m.heading,
  m.detail,
];

test("the holder of a task edits it, in the preparation's colour", () => {
  const card = cardOf("encoding_required", { locks: [lock("2", "encoding")] });
  assert.deepEqual(brief(workMode(card, { viewer: "2", editing: true })), [
    "edit",
    "pre",
    "You are editing",
    "",
  ]);
});

test("the holder of a review reviews, and whose work is named", () => {
  const locks = [lock("2", "validation")];
  const card = cardOf("validation_required", { locks });
  assert.deepEqual(
    brief(workMode(card, { viewer: "2", logins, encoder: "1" })),
    ["review", "review", "Reviewing the work of anna", ""],
  );
  const own = cardOf("validation_required", {
    viewer: "1",
    locks: [lock("1", "validation")],
  });
  assert.equal(
    workMode(own, { viewer: "1", logins, encoder: "1" }).heading,
    "Reviewing your own work",
  );
});

test("everyone else reads, in the colour of the task's stage, with the reason", () => {
  const read = (
    card: ReturnType<typeof cardOf>,
    viewer: string,
    rest: Partial<Parameters<typeof workMode>[1]> = {},
  ) => brief(workMode(card, { viewer, logins, encoder: "1", ...rest }));
  const open = cardOf("encoding_required");
  const held = cardOf("encoding_required", { locks: [lock("1", "encoding")] });
  const submitted = (viewer: string, locks: LockRow[] = []) =>
    cardOf("validation_required", { viewer, locks });
  const reads = (stage: string, detail: string) => [
    "read",
    stage,
    "Read-only",
    detail,
  ];
  assert.deepEqual(read(open, "2"), reads("pre", "Claim the task to edit it"));
  assert.deepEqual(read(held, "2"), reads("pre", "anna is editing"));
  assert.deepEqual(
    read(submitted("2"), "2"),
    reads("review", "Claim the task to review it"),
  );
  assert.deepEqual(
    read(submitted("1"), "1"),
    reads("review", "Waits for a review by another volunteer"),
  );
  assert.deepEqual(
    read(submitted("2", [lock("3", "validation")]), "2"),
    reads("review", "Another volunteer is reviewing it"),
  );
  assert.deepEqual(
    read(cardOf("completed", { pass: "pass|2|2026-12-23T11:00:00Z" }), "2"),
    reads("done", "The task is done"),
  );
  // Logged out the page offers the login itself.
  assert.deepEqual(read(submitted(""), ""), reads("review", ""));
  const ranOut = workMode(open, { viewer: "2", claimRanOut: true });
  assert.deepEqual(brief(ranOut), reads("pre", "Your claim has run out"));
  assert.equal(ranOut.lost, true);
  assert.deepEqual(
    read(held, "1", { submitting: true }),
    reads("pre", "Your submission is being processed"),
  );
});

test("an encoding is edited in mei-friend, not on its page", () => {
  const card = cardOf("encoding_required", {
    locator: "segment-mdiv-1",
    locks: [lock("2", "encoding")],
  });
  assert.deepEqual(brief(workMode(card, { viewer: "2" })), [
    "read",
    "encode",
    "Read-only",
    "You edit this task in mei-friend",
  ]);
});
