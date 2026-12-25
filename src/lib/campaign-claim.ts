// Claim (lock) validation. Pure decision logic: given the current tracking
// tables, a claim intent, and the PR author, decide whether the claim is
// allowed and, if so, the authoritative lock row to write. No GitHub.
//
// Addressing follows the (task_id, subtask_id) convention: an encoding claim
// targets the task row (empty subtask_id), a validation claim targets one
// subtask row. Per DESIGN.md §6 the Action is the sole author of the lock
// row — `user_id` is the PR author, `timestamp` is server time (passed in as
// `now`) and `expires` is `now` plus the lock lifetime, never values the fork
// supplied.

import {
  dependenciesOf,
  findRow,
  isPassVerdict,
  LOCK_PATH,
  parseLockCsv,
} from "./campaign-tables.ts";
import {
  claimMissing,
  claimOf,
  encodingOf,
  isClaim,
} from "./campaign-reaper.ts";
import type { ClaimKey } from "./campaign-reaper.ts";
import type { ParsedState, TaskRow, LockRow } from "./campaign-tables.ts";

/** What a PR is trying to claim: a task or subtask and the kind of work. */
export type ClaimIntent = ClaimKey;

export interface CheckClaimArgs {
  tasks: TaskRow[];
  state: ParsedState;
  locks: LockRow[];
  intent: ClaimIntent;
  /** PR author's GitHub numeric account id (stable across username changes). */
  author: string;
  /** Paths the PR changes. */
  changedPaths: string[];
  /** ISO-8601 timestamp to stamp the lock. */
  now: string;
  /** Lock lifetime (locking.stale_after_minutes); sets the lock's `expires`. */
  staleAfterMinutes: number;
  /** config.yaml allow_self_validation: the encoder may validate their own work. */
  allowSelfValidation?: boolean;
  /** Pass verdicts that complete a subtask; defaults to the slot count. */
  passThreshold?: number;
  /**
   * locking.max_claims_per_person: the claims of any kind one person may
   * hold at once; no limit when unset.
   */
  maxClaims?: number;
}

export type ClaimResult =
  | { ok: true; lock: LockRow }
  | { ok: false; reason: string };

const CLAIM_KINDS = ["encoding", "validation"];

const reject = (reason: string): ClaimResult => ({ ok: false, reason });

/**
 * Whether `author` holds `maxClaims` of `locks` already, the most one person
 * may hold at once: claiming is open, and one account must not hold every
 * task of a campaign.
 */
export function claimLimitReached(
  locks: LockRow[],
  author: string,
  maxClaims: number,
): boolean {
  return locks.filter((l) => l.user_id === author).length >= maxClaims;
}

/** True if every changed path is within the allowed set (the boundary guard). */
export function boundaryCheck(
  changedPaths: string[],
  allowed: string[],
): boolean {
  const allow = new Set(allowed);
  return changedPaths.length > 0 && changedPaths.every((p) => allow.has(p));
}

/** Decide a claim. */
export function checkClaim({
  changedPaths,
  now,
  staleAfterMinutes,
  ...rule
}: CheckClaimArgs): ClaimResult {
  // A claim may only touch the lock table.
  if (!boundaryCheck(changedPaths, [LOCK_PATH])) return reject("out_of_bounds");
  const refusal = claimRefusal(rule);
  if (refusal) return reject(refusal);
  const { intent, author } = rule;
  return {
    ok: true,
    lock: {
      task_id: intent.task_id,
      subtask_id: intent.subtask_id,
      user_id: author,
      timestamp: now,
      kind: intent.kind,
      expires: new Date(
        Date.parse(now) + staleAfterMinutes * 60_000,
      ).toISOString(),
    },
  };
}

/** The encoding claim `viewer` holds on the task among `locks`, if any. */
export const encodingClaimOf = (
  locks: LockRow[],
  task_id: string,
  viewer: string,
): LockRow | undefined =>
  viewer === "" ? undefined : claimOf(locks, encodingOf(task_id), viewer);

/**
 * The claim among `locks` that a task branch was made under, given the lock
 * table on that branch; undefined for a branch left over from a claim that is
 * not among them. A branch starts from the campaign after its claim was
 * accepted, so its table holds the claim itself; a later claim of the same
 * person has another time.
 */
export const claimOfBranch = (
  branchLockCsv: string,
  task_id: string,
  locks: LockRow[],
): LockRow | undefined => {
  const key = encodingOf(task_id);
  const made = parseLockCsv(branchLockCsv);
  return locks.find(
    (lock) =>
      isClaim(lock, key, lock.user_id) &&
      claimOf(made, key, lock.user_id)?.timestamp === lock.timestamp,
  );
};

/**
 * All tasks a task depends on (its task.csv `depends_on`) that are not
 * completed, in dependency order. `statusOf` gives a task row's status.
 */
export const waitsForAll = (
  dependsOn: string | undefined,
  statusOf: (task_id: string) => string | undefined,
): string[] =>
  dependenciesOf(dependsOn).filter((id) => statusOf(id) !== "completed");

/**
 * The first of the tasks a task depends on (its task.csv `depends_on`) that
 * is not completed; '' when all are. `statusOf` gives a task row's status.
 */
export const waitsFor = (
  dependsOn: string | undefined,
  statusOf: (task_id: string) => string | undefined,
): string => waitsForAll(dependsOn, statusOf)[0] ?? "";

/**
 * Why `author` may not claim `intent` with the tables as they are, as the
 * rejection code checkClaim gives; null when the claim would be granted. The
 * coordinator decides claims with it, and the app offers a claim only where
 * it returns null.
 */
export function claimRefusal({
  tasks,
  state,
  locks,
  intent,
  author,
  allowSelfValidation,
  passThreshold,
  maxClaims,
}: Omit<
  CheckClaimArgs,
  "changedPaths" | "now" | "staleAfterMinutes" | "state"
> & {
  state: Pick<ParsedState, "rows" | "validationColumns">;
}): string | null {
  if (!CLAIM_KINDS.includes(intent.kind)) return "invalid_kind";
  // Encoding is task-level, validation is subtask-level — the key must match.
  if (intent.kind === "encoding" && intent.subtask_id !== "")
    return "invalid_target";
  if (intent.kind === "validation" && intent.subtask_id === "")
    return "invalid_target";

  const row = findRow(state.rows, intent.task_id, intent.subtask_id);
  if (!row) return "unknown_task";

  // Dependency gate: a task chained after another (task.csv depends_on) opens
  // only once that task has completed.
  if (
    waitsFor(
      findRow(tasks, intent.task_id, "")?.depends_on,
      (t) => findRow(state.rows, t, "")?.status,
    )
  )
    return "dependency_incomplete";

  const activeSameKind = locks.filter(
    (l) =>
      l.task_id === intent.task_id &&
      l.subtask_id === intent.subtask_id &&
      l.kind === intent.kind,
  );

  if (intent.kind === "encoding") {
    if (row.status !== "encoding_required") return "wrong_state";
    if (activeSameKind.length > 0) return "already_locked";
  } else {
    if (row.status !== "validation_required") return "wrong_state";
    // The encoder is recorded on the task row; no validating your own
    // encoding, unless the campaign's config allows it.
    const taskRow = findRow(state.rows, intent.task_id, "");
    if (!allowSelfValidation && author === taskRow?.encoder)
      return "self_validation";
    // One verdict per person: a validator who already recorded a pass on
    // this subtask cannot claim another of its slots. The same config flag
    // lifts it — a single-person campaign fills every slot themselves.
    const hasVerdict = state.validationColumns.some((c) => {
      const cell = row[c] ?? "";
      return isPassVerdict(cell) && cell.split("|")[1] === author;
    });
    if (!allowSelfValidation && hasVerdict) return "already_validated";

    // A verdict can only land while the subtask needs more passes: once
    // recorded passes plus active locks reach the pass threshold (at most
    // the slot count), a further claim's verdict would arrive after
    // completion and be rejected.
    const slots = state.validationColumns.length;
    const needed = Math.min(passThreshold ?? slots, slots);
    const passes = state.validationColumns.filter((c) =>
      isPassVerdict(row[c] ?? ""),
    ).length;
    if (passes + activeSameKind.length >= needed)
      return "no_open_validation_slot";
    if (activeSameKind.some((l) => l.user_id === author))
      return "already_locked";
    // Reviews of a task run one at a time: any review claim on any of its
    // subtasks holds the others back.
    if (
      locks.some((l) => l.task_id === intent.task_id && l.kind === "validation")
    )
      return "review_in_progress";
  }
  if (maxClaims !== undefined && claimLimitReached(locks, author, maxClaims))
    return "too_many_claims";
  return null;
}

export interface CheckReleaseArgs {
  locks: LockRow[];
  intent: ClaimIntent;
  /** PR author's GitHub numeric account id. */
  author: string;
  /** Paths the PR changes. */
  changedPaths: string[];
  /**
   * Locks dropped as expired before this decision; the author's own lock
   * among them rejects the release as `claim_expired`.
   */
  expired?: LockRow[];
}

/**
 * Decide a release: the author gives back a claim they hold. The lock to
 * remove is the author's own active lock on the intent's row and kind; the
 * task's state is unchanged.
 */
export function checkRelease({
  locks,
  intent,
  author,
  changedPaths,
  expired = [],
}: CheckReleaseArgs): ClaimResult {
  if (!boundaryCheck(changedPaths, [LOCK_PATH])) return reject("out_of_bounds");
  if (!CLAIM_KINDS.includes(intent.kind)) return reject("invalid_kind");
  const lock = claimOf(locks, intent, author);
  return lock
    ? { ok: true, lock }
    : reject(claimMissing(locks, expired, intent, author)!);
}
