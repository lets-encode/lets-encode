import { test } from "node:test";
import assert from "node:assert/strict";

import "./svelte-modules.ts";
import type { CommentRow } from "../campaign-tables.ts";

const { acceptedNote, pendingVerdicts } =
  await import("../pending-verdicts.svelte.ts");

const target = { repoId: 1, owner: "o", repo: "r", viewer: "7" };
const at = "2026-08-01T10:00:00Z";
const sent = {
  kind: "comment",
  body: "A slur is missing",
  parent_id: "",
  page: "",
  measure_start: "",
  measure_end: "",
  timestamp: at,
};
const row = (over: Partial<CommentRow>): CommentRow =>
  ({ ...sent, task_id: "T0001", author_id: "7", ...over }) as CommentRow;

test("a sent comment is listed until it is in the log or rejected", () => {
  const id = pendingVerdicts.begin({
    label: "Comment on T0001",
    key: { kind: "comment", task: "T0001", sent },
    target,
  });
  const bodies = (log: CommentRow[], task = "T0001") =>
    pendingVerdicts.sentComments(task, 1, log).map((c) => c.sent.body);

  assert.deepEqual(bodies([]), [sent.body]);
  assert.deepEqual(bodies([], "T0002"), []);
  // The same words by someone else, or by the viewer an hour before.
  assert.deepEqual(bodies([row({ author_id: "9" })]), [sent.body]);
  assert.deepEqual(bodies([row({ timestamp: "2026-08-01T09:00:00Z" })]), [
    sent.body,
  ]);
  assert.deepEqual(bodies([row({ timestamp: "2026-08-01T10:00:05Z" })]), []);

  pendingVerdicts.settle(id, "rejected", "");
  assert.deepEqual(bodies([]), []);
});

test("an acceptance's note is read in its present and its earlier words", () => {
  for (const note of [
    "Your changes in measures 7–9 were not kept, because they are outside this task's segment.",
    "Not taken over: your changes in measures 7–9, outside this task's segment.",
  ])
    assert.equal(
      acceptedNote(`✅ Submission accepted (encoding). ${note}`),
      note,
    );
  assert.equal(acceptedNote("✅ Submission accepted (encoding)."), "");
});
