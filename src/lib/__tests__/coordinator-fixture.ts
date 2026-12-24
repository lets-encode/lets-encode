// What the tests of the coordinator's decisions share: the pull request being
// decided, the rows it is decided against and the files of its commit.

import type { CommentRow, HistoryRow, LockRow } from "../campaign-tables.ts";
import type { BoundPullRequest } from "../coordinator-operations.ts";

export const NOW = "2026-06-25T10:00:00.000Z";
export const PR: BoundPullRequest = {
  number: 7,
  author: "42",
  authorLogin: "bob",
};
/** The last lines of an accepted commit's message for PR. */
export const TRAILER =
  "\n\nCo-authored-by: bob <42+bob@users.noreply.github.com>";

/** PR's author's encoding claim on T0001, in force at NOW. */
export const lock = (over: Partial<LockRow> = {}): LockRow => ({
  task_id: "T0001",
  subtask_id: "",
  user_id: "42",
  timestamp: "2026-06-25T08:00:00Z",
  kind: "encoding",
  expires: "2026-06-25T12:00:00Z",
  ...over,
});

/** A change request on T0001/S0001 as a submission adds it. */
export const failComment = (over: Partial<CommentRow> = {}): CommentRow => ({
  comment_id: "",
  task_id: "T0001",
  subtask_id: "S0001",
  kind: "fail",
  page: "",
  measure_start: "",
  measure_end: "",
  author_id: "",
  timestamp: "",
  resolved: "",
  parent_id: "",
  body: "Slur missing.",
  fragment: "",
  ...over,
});

/** The history row of an action of PR's author on T0001 at NOW. */
export const historyRow = (
  action: string,
  outcome: string,
  detail = "",
  over: Partial<HistoryRow> = {},
): HistoryRow => ({
  timestamp: NOW,
  task_id: "T0001",
  subtask_id: "",
  user_id: "42",
  action,
  outcome,
  detail,
  ...over,
});

type Files = { path: string; content: string }[];
export const pathsOf = (files: Files) => files.map((f) => f.path);
export const fileOf = (files: Files, path: string) =>
  files.find((f) => f.path === path)?.content;
