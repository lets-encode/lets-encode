import {
  COMMENT_COLUMNS,
  configPieceEntries,
  configString,
  parseCsv,
  COMMENT_PATH,
  LOCK_COLUMNS,
  LOCK_PATH,
  STATE_PATH,
} from "./campaign-tables.ts";
import type {
  CommentRow,
  HistoryRow,
  LockRow,
  TaskRow,
} from "./campaign-tables.ts";
import type { CommandEnvelope } from "./command-envelope.ts";
import { envelopeFromPrBody } from "./command-envelope.ts";
import { tidyMei } from "./mei-format.ts";
import { spliceSegment } from "./mei-page-splice.ts";
import {
  applicationsIn,
  recordApplications,
  recordContribution,
  type Contribution,
} from "./mei-provenance.ts";
import { MAX_ANCHOR_LENGTH, MAX_COMMENT_LENGTH } from "./campaign-submit.ts";
import {
  knownLocator,
  segmentName,
  segmentOfLocator,
} from "./campaign-graph.ts";
import { reapLocks } from "./campaign-reaper.ts";
import { replaceMeiHead, scoreDefinitions } from "./mei-facsimile.ts";
import { firstElementNamed } from "./mei-xml.ts";
import { UPLOAD_APPLICATION } from "./encoding-merge.ts";
import { movementStavesOf, withMovementStaves } from "./encoding-align.ts";
import { mergeSetupSubmission } from "./segment-submission.ts";

export type PullRequestKind =
  | "claim"
  | "review_edit"
  | "validation"
  | "comment"
  | "encoding";

/**
 * One scalar field (`kind`, `preparation`, …) of the config.yaml piece whose
 * path is `path`, quoted or not, read as configPieces reads the pieces; null
 * when no piece carries the path or the piece has no such field.
 */
export function pieceFieldForPath(
  configText: string | null,
  path: string,
  key: string,
): string | null {
  const entry = configPieceEntries(configText).find(
    (e) => configString(e, "path") === path,
  );
  return (entry && configString(entry, key)) || null;
}

/**
 * The part of a piece a submission of the task at `locator` contributes, as
 * the messages about it name it: a segment by its name (segmentName,
 * "Movement 1 · Section 2"), a setup task merged into the score by its name
 * ("the repeats and endings"), or "the encoding" for any other.
 */
export function submissionPart(locator: string): string {
  const segment = segmentOfLocator(locator);
  if (segment !== null) return segmentName(segment);
  if (locator === "repeats") return "the repeats and endings";
  if (locator === "scoredef") return "the score definition";
  if (locator === "staff-layout") return "the staff layout";
  if (locator === "staff-naming") return "the staff naming";
  return locator === "segmentation" ? "the segmentation" : "the encoding";
}

/**
 * Whether the score a submission of the task at `locator` makes is joined
 * from the submitted score and the campaign's (assembleSubmission): a segment,
 * or one of the setup tasks that change only their own part of it.
 */
export const joinsParts = (locator: string): boolean =>
  segmentOfLocator(locator) !== null ||
  [
    "segmentation",
    "staff-layout",
    "staff-naming",
    "repeats",
    "scoredef",
  ].includes(locator);

/** The files a score definition task of a piece with an uploaded encoding is
    merged from. */
export interface EncodingFiles {
  /** The uploaded encoding, as the campaign holds it. */
  upload: string;
  /** The campaign's alignment record (`alignment.json`). */
  record: string;
  /** The alignment record of the submission, of which only the staves per
      movement are taken; null when it has none. */
  submitted: string | null;
}

/**
 * The alignment record an accepted score definition commits: the campaign's
 * with the staves the submission chose for the movements of the merged score
 * `mei`.
 */
export function acceptedRecord(
  mei: string,
  { record, submitted }: EncodingFiles,
): string {
  const starts = new Set(
    scoreDefinitions(mei).flatMap((start) =>
      start.kind === "movement" ? [start.measureId] : [],
    ),
  );
  return withMovementStaves(
    record,
    Object.fromEntries(
      Object.entries(movementStavesOf(submitted)).filter(([id]) =>
        starts.has(id),
      ),
    ),
  );
}

/**
 * The campaign score a submitted encoding of `task` makes, as the campaign
 * automation assembles it for its schema check and its commit: for a segment
 * task (`segment-<xml:id>`), the segment of `forkMei` spliced into `baseMei`
 * (spliceSegment); for a segmentation, repeats and endings or score definition
 * task, the merge of segment-submission.ts (mergeSetupSubmission), which keeps
 * the header of `baseMei` and, for a score definition, merges the piece's
 * uploaded encoding (`encoding`); otherwise `forkMei` with the header of
 * `baseMei`. Of the fork's header only the applications the app itself records
 * are carried over: the Musibot recognition models and the uploaded encoding.
 * Then `contributions` are recorded in the header, in order, and the score is
 * tidied (tidyMei). Throws when the campaign has no score at the task's
 * fragment, when the part cannot be joined (a BaseScoreError when the
 * campaign's score is at fault), for a measure correction of a piece that has
 * tasks of its segments, and for a locator that addresses nothing.
 */
export function assembleSubmission({
  task,
  tasks,
  baseMei,
  forkMei,
  contributions,
  encoding = null,
}: {
  task: TaskRow;
  tasks: TaskRow[];
  /** The campaign's score. */
  baseMei: string | null;
  forkMei: string;
  contributions: Contribution[];
  encoding?: EncodingFiles | null;
}): string {
  if (baseMei == null)
    throw new Error(`${task.fragment} is missing from the campaign.`);
  let mei = forkMei;
  const segment = segmentOfLocator(task.locator);
  const merged = mergeSetupSubmission(
    task.locator,
    baseMei,
    forkMei,
    encoding && {
      upload: encoding.upload,
      record: encoding.record,
      staves: movementStavesOf(encoding.submitted),
    },
  );
  if (merged !== null) {
    mei = merged;
  } else if (segment !== null) {
    mei = spliceSegment(baseMei, forkMei, segment);
  } else {
    // The fork's file replaces the campaign's score.
    if (!knownLocator(task.locator))
      throw new Error(
        `The locator "${task.locator}" of ${task.task_id} addresses no part of the score.`,
      );
    // Once a piece has segment tasks, its measures stay as these were planned
    // for.
    if (
      task.locator === "measure-zones" &&
      tasks.some(
        (t) =>
          t.fragment === task.fragment && segmentOfLocator(t.locator) !== null,
      )
    )
      throw new Error(
        `The measures of ${task.fragment} cannot change once the piece is divided into segments.`,
      );
    const head = firstElementNamed(baseMei, "meiHead");
    if (head)
      mei = replaceMeiHead(forkMei, baseMei.slice(head.start, head.end));
  }
  mei = recordApplications(
    mei,
    applicationsIn(forkMei).filter(
      ({ name }) =>
        /^Musibot [\w.-]+ [\w.-]+$/.test(name) || name === UPLOAD_APPLICATION,
    ),
  );
  for (const contribution of contributions)
    mei = recordContribution(mei, contribution);
  return tidyMei(mei);
}

// The lines of a unified diff from its first hunk on. Before the first "@@" a
// line starting with "+++" or "---" is a file header; inside a hunk it is an
// added or removed line whose text starts with "++" or "--".
function hunkLines(patch: string): string[] {
  const lines = patch.split("\n");
  const first = lines.findIndex((line) => line.startsWith("@@"));
  return first < 0
    ? lines.filter((line) => !line.startsWith("+++") && !line.startsWith("---"))
    : lines.slice(first);
}

/** Return the sole added CSV row in a patch that removes no rows. */
export function addedRowFromPatch(patch: string | undefined): string | null {
  if (!patch) return null;
  const added: string[] = [];
  let removed = 0;
  for (const line of hunkLines(patch)) {
    if (line.startsWith("+")) added.push(line.slice(1));
    else if (line.startsWith("-")) removed++;
  }
  return removed === 0 && added.length === 1 ? added[0] : null;
}

// The single row a release patch removes — the shape of a PR giving a claim
// back — or null for any other diff (additions, several removals, no patch).
export function removedRowFromPatch(patch: string | undefined): string | null {
  if (!patch) return null;
  const removed: string[] = [];
  let added = 0;
  for (const line of hunkLines(patch)) {
    if (line.startsWith("-")) removed.push(line.slice(1));
    else if (line.startsWith("+")) added++;
  }
  return added === 0 && removed.length === 1 ? removed[0] : null;
}

/** The task, subtask and kind a lock.csv row names, parsed as CSV. */
export function lockIntentFromRow(row: string): {
  task_id: string;
  subtask_id: string;
  kind: string;
} {
  const cells = parseCsv(row)[0] ?? [];
  const cell = (column: string) =>
    cells[LOCK_COLUMNS.indexOf(column)]?.trim() ?? "";
  return {
    task_id: cell("task_id"),
    subtask_id: cell("subtask_id"),
    kind: cell("kind"),
  };
}

// The CSV records a unified-diff patch removes and adds, parsed with full CSV
// quoting (a quoted field may span several patch lines; the physical lines of
// one record are contiguous within their +/- group). Null when there is no
// patch at all.
function csvRowsFromPatch(
  patch: string | undefined,
): { added: string[][]; removed: string[][] } | null {
  if (!patch) return null;
  const added: string[] = [];
  const removed: string[] = [];
  for (const line of hunkLines(patch)) {
    if (line.startsWith("+")) added.push(line.slice(1));
    else if (line.startsWith("-")) removed.push(line.slice(1));
  }
  return {
    added: parseCsv(added.join("\n")),
    removed: parseCsv(removed.join("\n")),
  };
}

/**
 * The sole changed cell a state.csv patch carries — the shape a verdict PR
 * has, relative to the PR's own merge base — or null for any other diff.
 * The cell index is mapped to a column name via `header` (the current state
 * header; the base columns and validation slots are positionally stable).
 */
export function validationIntentFromPatch(
  patch: string | undefined,
  header: string[],
): {
  task_id: string;
  subtask_id: string;
  column: string;
  value: string;
} | null {
  const rows = csvRowsFromPatch(patch);
  if (!rows || rows.added.length !== 1 || rows.removed.length !== 1)
    return null;
  const [base] = rows.removed;
  const [head] = rows.added;
  if (
    (head[0] ?? "") === "" ||
    base[0] !== head[0] ||
    (base[1] ?? "") !== (head[1] ?? "")
  )
    return null;
  const width = Math.max(base.length, head.length, header.length);
  let diff: { column: string; value: string } | null = null;
  for (let i = 0; i < width; i++) {
    if ((base[i] ?? "") === (head[i] ?? "")) continue;
    if (diff || i >= header.length) return null;
    diff = { column: header[i], value: head[i] ?? "" };
  }
  return diff ? { task_id: head[0], subtask_id: head[1] ?? "", ...diff } : null;
}

export function validationVerdict(value: string): "pass" | "fail" | null {
  return value === "pass" || value === "fail" ? value : null;
}

/**
 * The rows a comment.csv patch appends — the shape a comment PR carries,
 * relative to the PR's own merge base — or null when it removes or edits
 * anything.
 */
export function appendedCommentsFromPatch(
  patch: string | undefined,
): CommentRow[] | null {
  const rows = csvRowsFromPatch(patch);
  if (!rows || rows.removed.length !== 0 || rows.added.length === 0)
    return null;
  return rows.added.map(
    (cells) =>
      Object.fromEntries(
        COMMENT_COLUMNS.map((column, i) => [column, cells[i] ?? ""]),
      ) as unknown as CommentRow,
  );
}

const RESOLVED_CELL = COMMENT_COLUMNS.indexOf("resolved");
const PARENT_CELL = COMMENT_COLUMNS.indexOf("parent_id");

/**
 * The top-level comment a comment.csv patch resolves — every changed row only
 * flips `resolved` '' → 'true', and exactly one of them is top-level (empty
 * parent_id) — or null for any other diff. Flipped replies ride along; the
 * coordinator resolves the root's whole thread authoritatively.
 */
export function resolvedCommentFromPatch(
  patch: string | undefined,
): { comment_id: string } | null {
  const rows = csvRowsFromPatch(patch);
  if (
    !rows ||
    rows.added.length === 0 ||
    rows.added.length !== rows.removed.length
  )
    return null;
  let root: string | null = null;
  for (let i = 0; i < rows.added.length; i++) {
    const base = rows.removed[i];
    const head = rows.added[i];
    if ((head[0] ?? "") === "" || (base[0] ?? "") !== (head[0] ?? ""))
      return null;
    const width = Math.max(base.length, head.length);
    for (let j = 0; j < width; j++) {
      if ((base[j] ?? "") === (head[j] ?? "")) continue;
      if (
        j !== RESOLVED_CELL ||
        (base[j] ?? "") !== "" ||
        (head[j] ?? "") !== "true"
      )
        return null;
    }
    if ((head[PARENT_CELL] ?? "") === "") {
      if (root !== null) return null;
      root = head[0];
    }
  }
  return root === null ? null : { comment_id: root };
}

/**
 * The task an encoding submission is for: the task its command envelope
 * names, else the one its head branch names (`encode-<task_id>`). The changed
 * files are not consulted — an encoding completed without changes has none;
 * the boundary check confines them to the resolved task's files.
 */
export function resolveEncodingTask(options: {
  tasks: TaskRow[];
  envelope: CommandEnvelope | null;
  headRef: string;
}): TaskRow | undefined {
  const { tasks, envelope, headRef } = options;
  const named =
    String(envelope?.input?.task_id ?? "") ||
    (headRef.startsWith("encode-") ? headRef.slice("encode-".length) : "");
  return named
    ? tasks.find((task) => task.subtask_id === "" && task.task_id === named)
    : undefined;
}

/**
 * Whether a pull request changes a tracking table or a source — the paths the
 * campaign workflow triggers on; any other pull request is not a campaign
 * operation.
 */
export function touchesCampaignPaths(changedPaths: string[]): boolean {
  return changedPaths.some(
    (p) => p.startsWith("tracking/") || p.startsWith("sources/"),
  );
}

/**
 * Whether a pull request is a campaign operation: it changes a tracking or
 * source file, or — an encoding completed without changes — carries a command
 * envelope or comes from a task branch.
 */
export function isCampaignOperation(
  changedPaths: string[],
  body: string | null,
  headRef: string,
): boolean {
  return (
    touchesCampaignPaths(changedPaths) ||
    envelopeFromPrBody(body) !== null ||
    headRef.startsWith("encode-")
  );
}

export function classifyPullRequest(changedPaths: string[]): PullRequestKind {
  // A switch from review to editing gives up the review lock and carries the
  // fail comment.
  if (changedPaths.includes(LOCK_PATH) && changedPaths.includes(COMMENT_PATH))
    return "review_edit";
  if (changedPaths.includes(LOCK_PATH)) return "claim";
  if (changedPaths.includes(STATE_PATH)) return "validation";
  if (changedPaths.includes(COMMENT_PATH)) return "comment";
  return "encoding";
}

/**
 * Whether the author's current encoding claim on the task came from a switch
 * from review to editing: the task's latest accepted encoding claim or
 * review edit is the author's review edit.
 */
export function isReviewEdit(
  history: HistoryRow[],
  task_id: string,
  author: string,
): boolean {
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (h.task_id !== task_id || h.outcome !== "accepted") continue;
    if (h.action === "review_edit") return h.user_id === author;
    if (h.action === "claim_encoding") return false;
  }
  return false;
}

/**
 * How long an operation branch without an open pull request is kept: the app
 * creates the branch and opens its pull request a moment later.
 */
const OPERATION_BRANCH_GRACE_MS = 60 * 60_000;

// The branches the app opens operation pull requests from, each ending in a
// random suffix of eight hex digits.
const OPERATION_BRANCH =
  /^(claim|release|validate|review-edit|comment|resolve|setup|layout|zones|align)-.+-[0-9a-f]{8}$/;

/**
 * Whether `name` is the name of a branch the app opens operation pull
 * requests from. Task branches (`encode-`) and kept work (`wip-`) are not.
 */
export const isOperationBranch = (name: string): boolean =>
  OPERATION_BRANCH.test(name);

/**
 * Whether a campaign branch is an operation branch left without a pull
 * request: its name is an operation branch's (isOperationBranch), no open
 * pull request has it as head, and its head commit is older than
 * OPERATION_BRANCH_GRACE_MS.
 */
export function isLeftoverOperationBranch(
  branch: { name: string; committedAt: string },
  openHeads: Set<string>,
  now: number,
): boolean {
  return (
    isOperationBranch(branch.name) &&
    !openHeads.has(branch.name) &&
    now - Date.parse(branch.committedAt) > OPERATION_BRANCH_GRACE_MS
  );
}

/**
 * The version of what the coordinator and the app exchange through pull
 * requests and the tracking tables: raised with every change to it that the
 * other side must know of. The coordinator's verdict comments carry it
 * (contractMarker).
 */
export const AUTOMATION_CONTRACT = 8;

const CONTRACT_MARKER = /\n*<!-- lets-encode-contract: (\d+) -->\s*$/;

/** The hidden line that ends every verdict comment of the coordinator. */
export const contractMarker = (): string =>
  `<!-- lets-encode-contract: ${AUTOMATION_CONTRACT} -->`;

/**
 * A verdict comment's text without its contract line, and the contract
 * number it carries; null for a comment without one.
 */
export function splitContract(comment: string): {
  text: string;
  contract: number | null;
} {
  const match = CONTRACT_MARKER.exec(comment);
  return match
    ? { text: comment.slice(0, match.index), contract: Number(match[1]) }
    : { text: comment, contract: null };
}

/** A verdict comment's text as the app shows it: without the reason's code,
    which the comment names before its explanation. */
export const withoutReasonCode = (comment: string): string =>
  comment.replace(/`[a-z_]+` — /, "");

/**
 * What a rejected operation left changed, for the coordinator's comment: a
 * claim that had run out is released in the same run, with any unsubmitted
 * work on an encoding claim's task branch kept; otherwise nothing changed.
 */
export function rejectionOutcome(
  reason: string | undefined,
  encodingClaim: boolean,
): string {
  if (reason !== "claim_expired") return "No changes were made.";
  return encodingClaim
    ? "The task was given back, and any unsubmitted changes were kept."
    : "The review was given back.";
}

/** The campaign branch holding the unsubmitted work of a task's expired claims. */
export const keptWorkBranch = (task_id: string): string => `wip-${task_id}`;

/**
 * Whether a commit on a task branch was made by the app rather than by
 * the claimer: an OMR draft, the start from kept work, or the commit of
 * a task completed without changes.
 */
export const isAutomaticCommit = (message: string): boolean =>
  /^(Transcription draft of |Let's Encode: )/.test(message);

/**
 * The pull request that gave `user_id` their current encoding claim on the
 * task — a claim or a review edit — as a number; null when the history has
 * none.
 */
export function claimPullRequest(
  history: HistoryRow[],
  task_id: string,
  user_id: string,
): number | null {
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (
      h.task_id === task_id &&
      h.user_id === user_id &&
      h.outcome === "accepted" &&
      (h.action === "claim_encoding" || h.action === "review_edit")
    )
      return h.pr ? Number(h.pr) : null;
  }
  return null;
}

/**
 * The expired claims whose unsubmitted work the task carries: the
 * `released_with_work` rows since the task's last accepted submission or
 * review edit, oldest first.
 */
export function keptWorkSince(
  history: HistoryRow[],
  task_id: string,
): HistoryRow[] {
  const rows: HistoryRow[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (h.task_id !== task_id) continue;
    if (
      h.outcome === "accepted" &&
      ["submit_encoding", "review_edit"].includes(h.action)
    )
      break;
    if (h.action === "reap" && h.outcome === "released_with_work")
      rows.unshift(h);
  }
  return rows;
}

/** An open pull request as heldByOpenOperation reads it. */
export interface PendingOperation {
  number: number;
  created_at: string;
  draft: boolean;
  user: { id: number };
  head: { ref: string };
  body?: string | null;
}

// Commands whose pull requests need no claim.
const CLAIMLESS_COMMANDS = new Set([
  "campaign.submitComment",
  "campaign.resolveComment",
]);

/**
 * Whether an open pull request in `open` still needs `lock`: one by the lock's
 * holder on the lock's task (named by its command envelope or its head branch
 * `encode-<task>`), opened before the lock ran out and at most `maxAgeMs` old
 * at `nowMs`. Its own run judges it at its opening time and must still find
 * the lock, so the lock is not dropped as expired before then. A discussion
 * comment needs no claim and does not count.
 */
export function heldByOpenOperation(
  lock: LockRow,
  open: PendingOperation[],
  nowMs: number,
  maxAgeMs: number,
): boolean {
  const expires = Date.parse(lock.expires);
  if (!Number.isFinite(expires)) return false;
  return open.some((pr) => {
    const opened = Date.parse(pr.created_at);
    if (pr.draft || String(pr.user.id) !== lock.user_id) return false;
    if (!(opened <= expires) || nowMs - opened > maxAgeMs) return false;
    const envelope = envelopeFromPrBody(pr.body ?? null);
    if (envelope && CLAIMLESS_COMMANDS.has(envelope.command)) return false;
    const task =
      String(envelope?.input?.task_id ?? "") ||
      (pr.head.ref.startsWith("encode-")
        ? pr.head.ref.slice("encode-".length)
        : "");
    return task === lock.task_id;
  });
}

/**
 * The locks a pull request by `author`, opened at `openedAt`, is decided
 * against, out of `kept`, the locks lock.csv keeps for the decision; and the
 * author's locks among `kept` past their `expires` at `openedAt` (`expired`).
 * lock.csv keeps such a lock while another of the author's open pull requests
 * needs it (heldByOpenOperation); for this pull request it counts as expired.
 */
export function locksAtOpening(
  kept: LockRow[],
  author: string,
  openedAt: string,
): { decide: LockRow[]; expired: LockRow[] } {
  const expired = reapLocks({ locks: kept, now: openedAt }).removed.filter(
    (lock) => lock.user_id === author,
  );
  return {
    decide: kept.filter((lock) => !expired.includes(lock)),
    expired,
  };
}

export function shouldCleanupSubmission(
  kind: "encoding" | "validation",
  accepted: boolean,
): boolean {
  return accepted || kind === "validation";
}

/**
 * The history row that decided pull request `prNumber`, or null when none
 * has. A pull request is one operation: a run that finds such a row reports
 * that decision instead of deciding the operation again.
 */
export function priorDecision(
  history: HistoryRow[],
  prNumber: number,
): HistoryRow | null {
  const pr = String(prNumber);
  for (let i = history.length - 1; i >= 0; i--)
    if (history[i].pr === pr) return history[i];
  return null;
}

/**
 * The latest submission made under the claim `lock` when it was rejected:
 * the holder's newest `submit_<kind>` row on the lock's task and subtask, if
 * it is newer than the accepted claim that gave them the lock (a
 * `claim_<kind>`, or for an encoding claim a review edit) and its outcome is
 * `rejected`. Null otherwise.
 */
export function rejectedSubmission(
  history: HistoryRow[],
  lock: LockRow,
): HistoryRow | null {
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (h.task_id !== lock.task_id || h.user_id !== lock.user_id) continue;
    if (
      lock.kind === "encoding" &&
      h.action === "review_edit" &&
      h.outcome === "accepted"
    )
      return null;
    if (h.subtask_id !== lock.subtask_id) continue;
    if (h.action === `submit_${lock.kind}`)
      return h.outcome === "rejected" ? h : null;
    if (h.action === `claim_${lock.kind}` && h.outcome === "accepted")
      return null;
  }
  return null;
}

// Open non-draft pull requests one author may have on a campaign, counting
// the one being processed; beyond it a pull request's own run leaves it open,
// and the scheduled pass processes it.
export const MAX_OPEN_PRS_PER_AUTHOR = 10;

// Explanations of the rejection codes, said to the person who submitted, for
// the pull request comment and the app's task panel. The code itself stays in
// the comment and in the history row.
export const REASON_TEXT: Record<string, string> = {
  malformed_claim:
    "the submission does not contain exactly one claim; report a bug",
  malformed_validation:
    "the submission does not contain exactly one review; report a bug",
  malformed_comment:
    "the submission does not contain exactly one comment; report a bug",
  malformed_review_edit:
    "the submission does not contain exactly one review and one comment; report a bug",
  out_of_bounds: "the submission changes files it may not change",
  invalid_kind: "the kind of claim or comment is unknown; report a bug",
  invalid_target: "the claim does not fit the task; report a bug",
  unknown_task: "this task does not exist; reload the page",
  dependency_incomplete:
    "this task opens once the task it depends on is completed",
  wrong_state: "this is not possible now; reload the page",
  already_locked: "someone already holds this claim",
  review_in_progress:
    "someone else is reviewing this task; reviews run one at a time",
  too_many_claims:
    "you hold as many tasks as this campaign allows one person at once; submit or give back one first",
  self_validation: "you cannot review your own work",
  already_validated: "you have already reviewed this task",
  no_open_validation_slot: "all reviews of this task are given or claimed",
  not_lock_holder: "you do not hold this task or review",
  claim_expired: "your claim had run out before the submission was processed",
  mei_invalid: "the automatic check found errors in the score",
  splice_invalid:
    "the encoding could not be joined into the campaign's score; this is an error of the platform, not yours: report a bug",
  segments_unplanned:
    "the tasks of the segments cannot be created from this segmentation",
  invalid_verdict: "a review must approve or request changes; report a bug",
  fail_without_comment: "a change request needs a note saying what to change",
  no_recorded_fail:
    "the task has no recorded change request to send it back for",
  not_permitted:
    "only the comment's author or the campaign's owner can resolve it",
  empty_comment: "the comment is empty",
  comment_too_long: `the comment is longer than ${MAX_COMMENT_LENGTH} characters`,
  invalid_anchor: `the comment's page or measures are longer than ${MAX_ANCHOR_LENGTH} characters, or its piece is not the path of an MEI file; report a bug`,
  unknown_parent: "the comment you replied to does not exist",
  invalid_parent:
    "only a comment on the same task can be replied to; report a bug",
  unknown_comment: "this comment does not exist",
  already_resolved: "the comment is already resolved",
  tables_busy: "too many other submissions were being processed; try again",
};

/** `wrong_state` for a submission of a task's work: the task waits for its
    review or is done, because it was submitted before, such as from another
    tab. */
export const ALREADY_SUBMITTED = "this task was already submitted";

/** The longest detail a rejection comment carries, in characters. */
export const MAX_REJECTION_DETAIL = 500;

/**
 * A rejection's detail as the pull request comment carries it: one line of at
 * most MAX_REJECTION_DETAIL characters, as inline code. The detail can quote
 * the fork's markup; as code, no mention, link or HTML in it is rendered.
 */
export function rejectionDetail(detail: string): string {
  const characters = Array.from(
    detail.replace(/[\u0000-\u001f\u007f]/g, " ").replaceAll("`", "'"),
  );
  const line = characters.slice(0, MAX_REJECTION_DETAIL).join("");
  return `\`${characters.length > MAX_REJECTION_DETAIL ? `${line}…` : line}\``;
}
