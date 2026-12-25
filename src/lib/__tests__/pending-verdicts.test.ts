import { test } from "node:test";
import assert from "node:assert/strict";

import "./svelte-modules.ts";
import type { CommentRow } from "../campaign-tables.ts";

const { acceptedNote, pendingVerdicts } =
  await import("../pending-verdicts.svelte.ts");
const { takeRefusedComment } = await import("../unsent-text.ts");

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

test("refused comments come back one after another, for their task and sender", (t) => {
  const stored = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  });
  t.after(
    () => delete (globalThis as { sessionStorage?: unknown }).sessionStorage,
  );
  const send = (body: string, parent_id = "") =>
    pendingVerdicts.begin({
      label: "Comment on T0001",
      key: {
        kind: "comment",
        task: "T0001",
        sent: { ...sent, body, parent_id },
      },
      target,
    });
  const [first, second, failed] = [
    send("First"),
    send("Second", "c1"),
    send("Third"),
  ];
  pendingVerdicts.settle(first, "rejected", "");
  pendingVerdicts.settle(second, "rejected", "");
  // A failed run is no refusal: the comment is still being processed.
  pendingVerdicts.settle(failed, "rejected", "", true);

  assert.equal(takeRefusedComment(1, "T0002", "7"), null);
  assert.equal(takeRefusedComment(1, "T0001", "9"), null);
  assert.deepEqual(takeRefusedComment(1, "T0001", "7"), {
    text: "First",
    parent: "",
  });
  assert.deepEqual(takeRefusedComment(1, "T0001", "7"), {
    text: "Second",
    parent: "c1",
  });
  assert.equal(takeRefusedComment(1, "T0001", "7"), null);
});

test("why a submission was not made is kept until a later submission or decision", (t) => {
  const stored = new Map<string, string>();
  const global = globalThis as { localStorage?: unknown };
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, "localStorage", before);
    else delete global.localStorage;
  });
  const now = Date.now();
  const iso = (minutes: number) =>
    new Date(now + minutes * 60_000).toISOString();
  const begin = (pr?: number) =>
    pendingVerdicts.begin({
      label: "Encoding of T0009",
      key: { kind: "encode", task: "T0009" },
      target,
      pr: pr === undefined ? undefined : { number: pr, html_url: "" },
    });
  const reason = (
    rejected: { pr: string; at: string } | null = null,
    claimedAt = iso(-60),
  ) => pendingVerdicts.notSubmitted("T0009", 1, "7", claimedAt, rejected);

  pendingVerdicts.settle(begin(), "rejected", "Number changed.");
  assert.equal(reason(), "Number changed.");
  assert.equal(reason({ pr: "4", at: iso(-5) }), "Number changed.");
  assert.equal(reason({ pr: "6", at: iso(5) }), "");
  assert.equal(reason(null, iso(1)), "");

  // A refusal that waits for another submission ends with its decision,
  // whatever the clocks say.
  pendingVerdicts.settle(begin(), "rejected", "#5 is open.", false, 5);
  assert.equal(reason({ pr: "4", at: iso(-5) }), "#5 is open.");
  assert.equal(reason({ pr: "5", at: iso(-5) }), "");

  // The tab that follows #5 reads its decision itself; a failed run is none.
  const followed = begin(5);
  stored.set(
    "lets-encode:not-submitted:7:1/T0009",
    JSON.stringify({ message: "#5 is open.", at: now, waitsFor: 5 }),
  );
  pendingVerdicts.settle(followed, "rejected", "", true);
  assert.equal(reason(), "#5 is open.");
  pendingVerdicts.settle(followed, "rejected", "");
  assert.equal(reason(), "");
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
