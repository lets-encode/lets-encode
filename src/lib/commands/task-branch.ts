// The viewer's task branch `encode-<task_id>`: which repo it lives in, which
// claim it belongs to, where their work on a task stands, the work kept from
// expired claims, and its deletion.

import {
  parseHistoryCsv,
  parseLockCsv,
  HISTORY_PATH,
  LOCK_PATH,
} from "../campaign-tables.ts";
import type { HistoryRow, LockRow, TaskRow } from "../campaign-tables.ts";
import { claimOfBranch, encodingClaimOf } from "../campaign-claim.ts";
import { sideFilesOf } from "../campaign-submit.ts";
import {
  claimPullRequest,
  keptWorkBranch,
  keptWorkSince,
} from "../coordinator-policy.ts";
import { sleep } from "../util.ts";
import type { CommandContext } from "./core.ts";

// The head repo of a claim's pull request, per campaign repo id and number.
const claimHeadRepos = new Map<
  string,
  Promise<{ owner: string; repo: string } | null>
>();

// Record the head repo of the claim pull request `pr`, as known from opening
// it, so that workRepoOf does not read it.
function rememberClaimRepo(
  ctx: CommandContext,
  pr: number,
  head: { owner: string; repo: string },
): void {
  claimHeadRepos.set(
    `${ctx.repoId}#${pr}`,
    Promise.resolve({ owner: head.owner, repo: head.repo }),
  );
}

/** What the questions about a task branch are answered from, read at one
    commit. `locks` is the lock table as it stands: a claim past its time counts
    until the campaign automation drops it, since its work is kept then. */
export interface ClaimTables {
  history: HistoryRow[];
  locks: LockRow[];
  canPush: boolean;
}

async function readClaimTables(ctx: CommandContext): Promise<ClaimTables> {
  const { forge: f, owner, repo } = ctx;
  const { sha, canPush } = await f.getRepoHead(owner, repo);
  const [historyCsv, lockCsv] = await Promise.all(
    [HISTORY_PATH, LOCK_PATH].map((path) =>
      f.getRepoFile(owner, repo, path, sha),
    ),
  );
  return {
    history: parseHistoryCsv(historyCsv ?? ""),
    locks: parseLockCsv(lockCsv ?? ""),
    canPush,
  };
}

// The repo the viewer's task branch `encode-<task_id>` lives in: the repo
// their accepted claim's pull request came from, where the campaign
// automation also looks for it. Without one (or when that repo is gone), the
// campaign repo with push access, their fork otherwise (a repo cannot be
// forked by its owner).
async function workRepoOf(
  ctx: CommandContext,
  task_id: string,
  { history, canPush }: ClaimTables,
): Promise<{ owner: string; repo: string }> {
  const { forge: f, owner, repo } = ctx;
  const pr = claimPullRequest(history, task_id, ctx.viewer);
  if (pr !== null) {
    const key = `${ctx.repoId}#${pr}`;
    let head = claimHeadRepos.get(key);
    if (!head) {
      head = f.getPullRequestHeadRepo(owner, repo, pr);
      claimHeadRepos.set(key, head);
      head.catch(() => claimHeadRepos.delete(key));
    }
    const found = await head;
    if (found) return found;
  }
  return canPush ? { owner, repo } : f.ensureFork(owner, repo);
}

/** Why a page loaded under an earlier claim saves and submits nothing. */
const EARLIER_CLAIM =
  "this page was opened under an earlier claim, and the task may have changed since. Reload the page to continue from its current state.";

/** Whether the viewer has claimed the task anew since the page behind `ctx` was
    loaded. */
const claimedAnew = (
  ctx: CommandContext,
  task_id: string,
  locks: LockRow[],
): boolean => {
  const claim = encodingClaimOf(locks, task_id, ctx.viewer);
  return (
    ctx.claim !== undefined &&
    claim !== undefined &&
    claim.timestamp !== ctx.claim
  );
};

/** The viewer's task branch, and the claim it belongs to. */
export interface TaskBranch {
  owner: string;
  repo: string;
  ref: string;
  /** Its commit; null without a branch. */
  sha: string | null;
  /** "held": made under the claim the viewer holds on the task now; "others":
      under the claim somebody else holds, as collaborators share the branch in
      the campaign repo; "left": left over from an earlier claim; "none": there
      is no branch. */
  state: "held" | "others" | "left" | "none";
  /** The claim the viewer holds. */
  claim: LockRow | undefined;
}

// The viewer's task branch `encode-<task_id>` and whether it belongs to the
// claim they hold now. Every use of the branch asks here: the work on a branch
// left over is older than what may have been accepted since, and the work on
// one that is held is not deleted. `tables`, when the caller has just read them.
async function taskBranch(
  ctx: CommandContext,
  task_id: string,
  tables?: ClaimTables,
): Promise<TaskBranch> {
  tables ??= await readClaimTables(ctx);
  const { forge: f } = ctx;
  const { owner, repo } = await workRepoOf(ctx, task_id, tables);
  const ref = `encode-${task_id}`;
  const claim = encodingClaimOf(tables.locks, task_id, ctx.viewer);
  const sha = await f.getBranchHead(owner, repo, ref);
  const branch = { owner, repo, ref, sha, claim };
  if (sha === null) return { ...branch, state: "none" };
  const lockCsv = await f.getRepoFile(owner, repo, LOCK_PATH, sha);
  if (lockCsv === null)
    throw new Error("Your saved work could not be read from GitHub.");
  const made = claimOfBranch(lockCsv, task_id, tables.locks);
  return {
    ...branch,
    state: !made ? "left" : made === claim ? "held" : "others",
  };
}

/** Whether giving the task back deletes work of the viewer's that GitHub has:
    any task branch, of this claim or left over from an earlier one. */
export const hasSavedWork = async (
  ctx: CommandContext,
  task_id: string,
): Promise<boolean> => (await taskBranch(ctx, task_id)).state !== "none";

const DELETE_TRIES = 3;

// Delete the viewer's task branch when it is left over from an earlier claim,
// trying again when that fails; the last failure is thrown. The answer can be
// old by the time it is used, in a tab that slept in between, so the branch is
// looked at twice and has to be the same.
async function dropLeftBranch(
  ctx: CommandContext,
  task_id: string,
): Promise<void> {
  for (let tried = 1; ; tried++) {
    try {
      const { sha, state } = await taskBranch(ctx, task_id);
      if (state !== "left") return;
      const now = await taskBranch(ctx, task_id);
      if (now.state === "left" && now.sha === sha)
        await ctx.forge.deleteBranch(now.owner, now.repo, now.ref);
      return;
    } catch (e) {
      console.warn(
        `Could not delete encode-${task_id}: ${(e as Error).message}`,
      );
      if (tried === DELETE_TRIES) throw e;
      await sleep(tried * 1_000);
    }
  }
}

/** Where a task's files are read from: a repo and the ref within it. */
export interface FileSource {
  owner: string;
  repo: string;
  ref: string;
  /** For the viewer's own task branch, the commit it was read at. */
  sha?: string;
}

// The campaign branch `wip-<task_id>` when the history records work kept
// from expired claims of the task since its last accepted submission; null
// otherwise, whether or not the branch exists.
const keptWorkRef = (history: HistoryRow[], task_id: string): string | null =>
  keptWorkSince(history, task_id).length > 0 ? keptWorkBranch(task_id) : null;

// Where the viewer's work on a task stands: their task branch of the claim
// they hold when it carries the task's score, else the work kept from expired
// claims (keptWorkRef) when there is any; null when the work starts from
// `main`.
async function workSource(
  ctx: CommandContext,
  task: TaskRow,
  tables: ClaimTables,
): Promise<FileSource | null> {
  const { forge: f, owner, repo } = ctx;
  const own = await taskBranch(ctx, task.task_id, tables);
  if (
    own.state === "held" &&
    (await f.getRepoFile(own.owner, own.repo, task.fragment, own.sha!)) != null
  )
    return { owner: own.owner, repo: own.repo, ref: own.ref, sha: own.sha! };
  const ref = keptWorkRef(tables.history, task.task_id);
  if (ref && (await f.getRepoFile(owner, repo, task.fragment, ref)) != null)
    return { owner, repo, ref };
  return null;
}

// The work kept from the task's expired claims (keptWorkRef): the score and
// the side files it carries; empty without any.
async function keptWorkFiles(
  ctx: CommandContext,
  task: TaskRow,
  history: HistoryRow[],
): Promise<{ path: string; content: string }[]> {
  const { forge: f, owner, repo } = ctx;
  const kept = keptWorkRef(history, task.task_id);
  if (!kept) return [];
  const paths = [task.fragment, ...sideFilesOf(task)];
  const contents = await Promise.all(
    paths.map((path) => f.getRepoFile(owner, repo, path, kept)),
  );
  return paths.flatMap((path, i) =>
    contents[i] == null ? [] : [{ path, content: contents[i]! }],
  );
}

// Commit the work kept from the task's expired claims (keptWorkFiles) onto
// the viewer's fresh task branch. Returns whether there was any.
async function seedFromKeptWork(
  ctx: CommandContext,
  task: TaskRow,
  { owner, repo, ref }: { owner: string; repo: string; ref: string },
  history: HistoryRow[],
): Promise<boolean> {
  const files = await keptWorkFiles(ctx, task, history);
  if (files.length === 0) return false;
  await ctx.forge.commitFiles(
    owner,
    repo,
    files,
    `Let's Encode: continue ${task.task_id} from kept work`,
    { branch: ref },
  );
  return true;
}

export {
  claimedAnew,
  dropLeftBranch,
  EARLIER_CLAIM,
  keptWorkFiles,
  rememberClaimRepo,
  seedFromKeptWork,
  taskBranch,
  workSource,
};
