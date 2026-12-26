// The pipeline board: a pure projection of the tracking tables and the
// comment log into five status columns with task cards, the attention counts
// and the overlay's validation record and discussion threads. Builds on the task projection in campaign-graph.ts (statuses,
// slots, next-up) — no authoritative state lives here. No Svelte, no GitHub.

import {
  buildGraph,
  blockedByAll,
  canClaim,
  handle,
  isPreTask,
  isSegmentTask,
  preTaskInstruction,
  preTaskReview,
  taskDescription,
  taskName,
  taskScope,
} from "./campaign-graph.ts";
import type {
  GraphData,
  Logins,
  NodeSlot,
  StatusKey,
  TaskActionMode,
} from "./campaign-graph.ts";
import { findRow, isPassVerdict, pieceIdLabel } from "./campaign-tables.ts";
import { claimOf } from "./campaign-reaper.ts";
import { keptWorkSince, rejectedSubmission } from "./coordinator-policy.ts";
import { usesOmr } from "./campaign-init.ts";
import type {
  CommentRow,
  HistoryRow,
  LockRow,
  PieceNames,
  PiecePreparations,
} from "./campaign-tables.ts";

// ---------------------------------------------------------------------------
// Shared display helpers

/** Compact elapsed-time label for an ISO timestamp: "now", "25 min", "3 h", "2 d". */
export function elapsed(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const minutes = Math.floor(Math.max(0, now - t) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

/** How long ago `iso` was: "just now", "5 min ago", "2 d ago"; '' when it
    cannot be read. */
export function timeAgo(iso: string, now = Date.now()): string {
  const e = elapsed(iso, now);
  return e === "" ? "" : e === "now" ? "just now" : `${e} ago`;
}

/** When a claim's lock runs out, from its `expires` time: "expires in
    2 d", "expired", or '' when unreadable. */
export function expiresIn(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  if (t <= now) return "expired";
  const minutes = Math.ceil((t - now) / 60_000);
  if (minutes < 60) return `expires in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `expires in ${hours} h`;
  return `expires in ${Math.floor(hours / 24)} d`;
}

/** The avatar initial for a display handle. */
export const initialOf = (name: string): string =>
  name[0]?.toUpperCase() ?? "?";

/**
 * The piece behind a fragment path, for card titles: its configured name, else
 * the piece directory of the standard sources/<piece>/score.mei layout (a
 * numbered piece-NN folder as "Piece N"), else the basename without extension.
 */
export const fragmentPieceName = (
  fragment: string,
  names: PieceNames,
): string => {
  const named = names[fragment];
  if (named) return named;
  const parts = fragment.split("/");
  const base = (parts.pop() ?? fragment).replace(/\.mei$/i, "");
  const dir = parts.pop();
  return base === "score" && dir && dir !== "sources"
    ? pieceIdLabel(dir)
    : base;
};

/** What a card in `column` is called: the task by what it asks for and the part
    of the piece it covers, a task in review as the review of it. */
function cardNaming(
  locator: string,
  column: ColumnKey,
): Pick<BoardCard, "description" | "scope"> {
  if (column !== "validation")
    return {
      description: taskDescription(locator),
      scope: taskScope(locator),
    };
  return {
    description: "Review",
    scope: isPreTask(locator) ? taskName(locator) : taskScope(locator),
  };
}

/** A card's name without its piece: description, then scope. */
export const cardName = (
  card: Pick<BoardCard, "description" | "scope">,
): string =>
  card.scope ? `${card.description} · ${card.scope}` : card.description;

/** A task's one-line title: its name in `column` (cardNaming), then its
    piece. */
export const cardTitle = (
  fragment: string,
  locator: string,
  names: PieceNames,
  column: ColumnKey = "ready",
): string =>
  `${cardName(cardNaming(locator, column))} · ${fragmentPieceName(fragment, names)}`;

// ---------------------------------------------------------------------------
// Comments per task

/** The attention chips of one task: open change requests and open comments. */
export interface TaskCounts {
  fails: number;
  comments: number;
}

/** How many change requests `notes` are: the notes of one, on several segments
    of its task, carry one timestamp. */
export const requestCount = (
  notes: Pick<CommentRow, "task_id" | "timestamp">[],
): number => new Set(notes.map((c) => `${c.task_id}|${c.timestamp}`)).size;

/**
 * Chip counts for a task: its unresolved fail comments (change requests) and
 * its other unresolved comments.
 */
function taskCounts(comments: CommentRow[], task: string): TaskCounts {
  const byId = new Map(comments.map((c) => [c.comment_id, c]));
  // A reply is closed with its thread: once the root it chains to (via
  // parent_id) is resolved, the reply no longer needs attention.
  const rootResolved = (reply: CommentRow): boolean => {
    const seen = new Set<string>();
    let c: CommentRow | undefined = reply;
    while (c && c.parent_id && !seen.has(c.comment_id)) {
      seen.add(c.comment_id);
      c = byId.get(c.parent_id);
    }
    return c?.resolved === "true";
  };
  const fails: CommentRow[] = [];
  let other = 0;
  for (const c of comments) {
    if (c.task_id !== task || c.resolved === "true") continue;
    if (c.kind === "reply" && rootResolved(c)) continue;
    if (c.kind === "fail") fails.push(c);
    else other++;
  }
  return { fails: requestCount(fails), comments: other };
}

const countsTotal = (c: TaskCounts): number => c.fails + c.comments;

/** When a task was finished: its last pass verdict, else its encoding time. */
function finishedAt(d: GraphData, task: string): string {
  let last = "";
  for (const row of d.rows) {
    if (row.task_id !== task || row.subtask_id === "") continue;
    for (const column of d.validationColumns) {
      const cell = row[column] ?? "";
      if (isPassVerdict(cell)) {
        const ts = cell.split("|")[2];
        if (ts > last) last = ts;
      }
    }
  }
  return last || (findRow(d.rows, task, "")?.encoded_at ?? "");
}

// ---------------------------------------------------------------------------
// The board

export type ColumnKey =
  | "blocked"
  | "ready"
  | "encoding"
  | "validation"
  | "done";

const COLUMN_OF: Record<StatusKey, ColumnKey> = {
  blocked: "blocked",
  encoding_required: "ready",
  pending: "ready",
  encoding: "encoding",
  claimed: "encoding",
  validation_required: "validation",
  completed: "done",
  // Slot-level keys; never a task status, but the record is total.
  pass: "done",
  review: "validation",
  open: "ready",
};

/** One task card on the board. */
export interface BoardCard {
  task: string;
  column: ColumnKey;
  /** The one-line title: description, scope, piece (cardTitle). */
  title: string;
  /** What the task asks for ("Encode", "Measure correction", "Score
      definition"); "Review" for a task in review. */
  description: string;
  /** The segment the task covers ("Movement 1 · Section 2"), or the setup task
      a review is of ("Staff layout"); '' for the whole piece. */
  scope: string;
  /** The display name of the task's piece. */
  piece: string;
  pre: boolean;
  /** An encoding task of an OMR-prepared piece: it starts from the OMR draft. */
  omr: boolean;
  /** An encoding task whose segment holds notes before the work starts: the
      piece starts from an uploaded encoding, or the segment was encoded
      before. */
  hasNotes: boolean;
  /** The task's locator, for routing a pre-task to its own editor. */
  locator: string;
  statusKey: StatusKey;
  /** Blocked column: the names of the incomplete tasks this one waits for,
      joined with ", ". */
  waitsFor: string;
  /** Ready column: the viewer may claim it right now. */
  claimable: boolean;
  /** The viewer submitted the task's current encoding. */
  submittedByViewer: boolean;
  /** Open column: who left unsubmitted work when their claim expired, which
      the next claim continues from; '' for none. */
  keptFrom: string;
  /** Encoding column: who holds the claim, and when it expires ("expires in 2 d"). */
  worker: { login: string; expires: string; mine: boolean } | null;
  /** The viewer's latest submission under a claim they hold on the task,
      when it was rejected (rejectedSubmission): its pull request number, when and
      reason code; null otherwise. */
  rejected: { pr: string; at: string; reason: string } | null;
  /** Validation column: pass progress. */
  passes: number;
  threshold: number;
  /** How long a claim holds, in minutes. */
  claimMinutes?: number;
  counts: TaskCounts;
  /** Done column: the completion line ("3 of 3 reviews"), rendered behind a
      pass icon; '' for a task without reviews. */
  doneLine: string;
  /** Done column: when the last pass verdict landed (else the encoding time); '' elsewhere. */
  finishedAt: string;
  /** The first card the viewer can act on right now. */
  nextUp: boolean;
  /** The underlying slots, for the overlay's validation record. */
  slots: NodeSlot[];
}

export interface BoardColumn {
  key: ColumnKey;
  label: string;
  cards: BoardCard[];
}

export interface Board {
  columns: BoardColumn[];
  /** Tasks done, of all tasks. */
  done: number;
  total: number;
  /** Tasks not done with unresolved comments or open change requests. */
  attention: number;
  /** A piece's segmentation is still to be submitted, which adds the tasks of
      its segments to `total`. */
  growing: boolean;
  /** The task of the first card the viewer can act on, or null. */
  nextUp: string | null;
}

const COLUMN_LABELS: Record<ColumnKey, string> = {
  blocked: "Blocked",
  ready: "Open",
  encoding: "In progress",
  validation: "Review",
  done: "Done",
};

/** A finished card's line: its review count, or "done" where it has none,
    and when it finished ("1 of 1 review · 7 d ago", "done · just now"). */
export function doneLabel(
  card: Pick<BoardCard, "doneLine" | "finishedAt">,
  now = Date.now(),
): string {
  const ago = card.finishedAt ? timeAgo(card.finishedAt, now) : "";
  return `${card.doneLine || "done"}${ago ? ` · ${ago}` : ""}`;
}

/** A card's one-sentence description of what the task asks for; '' for a
    finished task. */
export function cardSummary(
  card: Pick<BoardCard, "column" | "locator" | "pre" | "omr" | "hasNotes">,
): string {
  if (card.column === "done") return "";
  if (card.column === "validation")
    return card.pre
      ? preTaskReview(card.locator)
      : "Compare the encoding with the facsimile and approve it or request changes.";
  if (card.pre) return preTaskInstruction(card.locator);
  if (card.hasNotes)
    return "Check the notes of this segment against the pages; correct and complete them.";
  return card.omr
    ? "Correct the notes read automatically from this segment."
    : "Encode the music of this segment.";
}

/** A card in review's line: the viewer's claimed reviews, other people's,
    and the reviews still unclaimed, which may have to come from someone
    other than the viewer ("your review in progress · waits for 1 more
    review"). */
export function reviewWaitLabel(
  passes: number,
  threshold: number,
  mine: number,
  others: number,
  needsAnother = false,
): string {
  const waiting = threshold - passes - mine - others;
  const plural = (n: number) => `review${n === 1 ? "" : "s"}`;
  return [
    mine > 0
      ? `your ${mine === 1 ? "review" : `${mine} reviews`} in progress`
      : "",
    others > 0
      ? `${others} ${plural(others)} in progress by ${others === 1 ? "someone else" : "others"}`
      : "",
    waiting > 0
      ? `waits for ${waiting} more ${plural(waiting)}${needsAnother ? " from someone else" : ""}`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What the viewer can do next with a card's task; null for nothing. An open
    task offers its claim to everyone. */
export function cardAction(
  card: BoardCard,
  viewer: string,
): TaskActionMode | null {
  if (card.column === "ready") return "claim";
  if (card.column === "encoding") return card.worker?.mine ? "continue" : null;
  if (card.column !== "validation") return null;
  if (card.slots.some((s) => s.claimable)) return "claim-review";
  return viewer !== "" &&
    card.slots.some((s) => s.key === "review" && s.user === viewer)
    ? "continue-review"
    : null;
}

/** The stage whose colour a card's surfaces take (data-stage, ui.css). */
export const stageOf = (
  card: BoardCard,
): "review" | "done" | "pre" | "encode" =>
  card.column === "validation"
    ? "review"
    : card.column === "done"
      ? "done"
      : card.pre
        ? "pre"
        : "encode";

/** How many of a submitted task's reviews approved it: "0 of 1 reviews". */
export const reviewCount = (
  card: Pick<BoardCard, "passes" | "threshold">,
): string => `${card.passes} of ${card.threshold} reviews`;

/** When the claim on a held review slot expires ("expires in 2 d"); '' for no
    claim. */
export function reviewExpiry(
  locks: LockRow[],
  task: string,
  sub: string,
  user: string,
  now = Date.now(),
): string {
  const key = { task_id: task, subtask_id: sub, kind: "validation" };
  const lock = claimOf(locks, key, user);
  return lock ? expiresIn(lock.expires, now) : "";
}

/**
 * The one-line status pill of a card: the current stage (the task's heading
 * names its kind), the worker on a claimed task, and numeric pass progress
 * ("n of m") in validation and done.
 */
export function cardPill(card: BoardCard, viewer: string): string {
  switch (card.column) {
    case "blocked":
      return `waits for ${card.waitsFor}`;
    case "ready":
      return card.keptFrom
        ? `open · unsubmitted changes by ${card.keptFrom}`
        : "open";
    case "encoding": {
      const w = card.worker;
      const who = w ? (w.mine ? "you" : w.login) : "";
      return `${card.pre ? "in progress" : "encoding"}${who ? ` · ${who}` : ""}${w?.expires ? ` · ${w.expires}` : ""}`;
    }
    case "validation": {
      const held = card.slots.filter((s) => s.key === "review");
      const mine = viewer !== "" && held.some((s) => s.user === viewer);
      return `${reviewCount(card)}${mine ? " · yours in progress" : held.length ? ` · ${held.length} in progress` : ""}`;
    }
    case "done":
      return card.threshold > 0
        ? `done · ${card.passes} of ${card.threshold} review${card.threshold === 1 ? "" : "s"}`
        : "done";
  }
}

/** Project the tables into the five-column pipeline board. */
export function buildBoard(
  d: GraphData,
  comments: CommentRow[],
  history: HistoryRow[],
  viewer = "",
  logins: Logins = {},
  names: PieceNames = {},
  now = Date.now(),
  preparations: PiecePreparations = {},
): Board {
  const nodes = buildGraph(d, viewer, logins, { comments, history });
  const columns: BoardColumn[] = (
    Object.keys(COLUMN_LABELS) as ColumnKey[]
  ).map((key) => ({
    key,
    label: COLUMN_LABELS[key],
    cards: [],
  }));
  const columnByKey = new Map(columns.map((c) => [c.key, c]));

  for (const n of nodes) {
    const def = findRow(d.taskDefs, n.task, "")!;
    const column = COLUMN_OF[n.statusKey] ?? "ready";
    const lock = d.locks.find(
      (l) =>
        l.task_id === n.task && l.subtask_id === "" && l.kind === "encoding",
    );
    const deps = blockedByAll(d, n.task);
    const counts = taskCounts(comments, n.task);
    const rejected = d.locks
      .filter(
        (l) => viewer !== "" && l.task_id === n.task && l.user_id === viewer,
      )
      .map((l) => rejectedSubmission(history, l))
      .find((h) => h !== null);
    const omr = usesOmr(preparations[def.fragment]);
    columnByKey.get(column)!.cards.push({
      task: n.task,
      column,
      title: cardTitle(def.fragment, def.locator, names, column),
      ...cardNaming(def.locator, column),
      piece: fragmentPieceName(def.fragment, names),
      pre: n.kind === "pre",
      omr: omr && n.kind !== "pre",
      hasNotes:
        n.kind !== "pre" &&
        (history.some(
          (h) =>
            h.task_id === n.task &&
            h.action === "submit_encoding" &&
            h.outcome === "accepted",
        ) ||
          d.taskDefs.some(
            (t) =>
              t.fragment === def.fragment && t.locator === "encoding-align",
          )),
      locator: def.locator,
      statusKey: n.statusKey,
      waitsFor: deps
        .map((dep) => {
          const depDef = findRow(d.taskDefs, dep, "");
          return depDef ? taskName(depDef.locator) : dep;
        })
        .join(", "),
      claimable: canClaim(d, viewer, n.task),
      submittedByViewer:
        viewer !== "" && findRow(d.rows, n.task, "")?.encoder === viewer,
      keptFrom:
        column === "ready"
          ? handle(logins, keptWorkSince(history, n.task).at(-1)?.user_id ?? "")
          : "",
      worker:
        column === "encoding" && lock
          ? {
              login: handle(logins, lock.user_id),
              expires: expiresIn(lock.expires, now),
              mine: viewer !== "" && lock.user_id === viewer,
            }
          : null,
      rejected: rejected
        ? {
            pr: rejected.pr ?? "",
            at: rejected.timestamp,
            reason: rejected.detail,
          }
        : null,
      passes: n.passes,
      threshold: n.threshold,
      claimMinutes: d.claimMinutes,
      counts,
      doneLine:
        n.kind === "pre" || n.threshold === 0
          ? ""
          : `${n.passes} of ${n.threshold} review${n.threshold === 1 ? "" : "s"}`,
      finishedAt: column === "done" ? finishedAt(d, n.task) : "",
      nextUp: n.nextUp,
      slots: n.slots,
    });
  }

  // The Done column reads newest first, so the tasks finished last stay in
  // view above its collapse.
  columnByKey
    .get("done")!
    .cards.sort((a, b) =>
      a.finishedAt < b.finishedAt ? 1 : a.finishedAt > b.finishedAt ? -1 : 0,
    );

  // The campaign's attention count (the hero counter): non-completed tasks
  // with unresolved comments or open change requests.
  const attention = columns
    .filter((column) => column.key !== "done")
    .reduce(
      (n, column) =>
        n + column.cards.filter((card) => countsTotal(card.counts) > 0).length,
      0,
    );

  return {
    columns,
    done: columnByKey.get("done")!.cards.length,
    total: nodes.length,
    attention,
    growing: d.taskDefs.some(
      (t) =>
        t.locator === "segmentation" &&
        !d.taskDefs.some(
          (u) => u.fragment === t.fragment && isSegmentTask(u.locator),
        ),
    ),
    nextUp: nodes.find((n) => n.nextUp)?.task ?? null,
  };
}

// ---------------------------------------------------------------------------
// The overlay's right rail

/** One row of the overlay's validation record. */
export interface RecordRow {
  sub: string;
  slot: number;
  key: StatusKey;
  /** Verdict author or reviewing lock holder; '' when open. */
  login: string;
  /** The stored user id behind the row, for permission checks; '' when open. */
  userId: string;
  elapsed: string;
  /** The viewer holds this slot's review lock. */
  mine: boolean;
}

/** The validation record for a task card, one row per slot. */
export function buildRecord(
  card: Pick<BoardCard, "task" | "slots">,
  viewer = "",
  logins: Logins = {},
  now = Date.now(),
): RecordRow[] {
  return card.slots.map((s) => ({
    sub: s.sub,
    slot: s.slot,
    key: s.key,
    login: s.user ? handle(logins, s.user) : "",
    userId: s.user,
    elapsed: s.ts ? elapsed(s.ts, now) : "",
    mine: viewer !== "" && s.key === "review" && s.user === viewer,
  }));
}

/** One discussion thread: a top-level comment and its replies, oldest first. */
export interface Thread {
  root: CommentRow;
  replies: CommentRow[];
}

/**
 * The side panel's discussion: the task's top-level comments and fail
 * comments (change requests) in log order, the comments with their replies.
 */
export function buildThreads(comments: CommentRow[], task: string): Thread[] {
  const ofTask = comments.filter((c) => c.task_id === task);
  const roots = ofTask.filter((c) => c.kind === "comment" || c.kind === "fail");
  return roots.map((root) => ({
    root,
    replies: ofTask.filter(
      (c) => c.kind === "reply" && c.parent_id === root.comment_id,
    ),
  }));
}
