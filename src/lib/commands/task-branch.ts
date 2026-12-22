// The viewer's task branch `encode-<task_id>`: which repo it lives in, where
// their work on a task stands, the work kept from expired claims, and its
// deletion.

import { parseHistoryCsv, HISTORY_PATH } from "../campaign-tables.ts";
import type { HistoryRow, TaskRow } from "../campaign-tables.ts";
import { sideFilesOf } from "../campaign-submit.ts";
import {
  claimPullRequest,
  keptWorkBranch,
  keptWorkSince,
} from "../coordinator-policy.ts";
import { sleep } from "../util.ts";
import type { CommandContext } from "./core.ts";

const DELETE_TRIES = 3;

// Delete the viewer's task branch `encode-<task_id>` in `workRepo`, else in
// the repo workRepoOf finds, trying again when that fails. Returns the last
// failure's message, or null once the branch is gone. The next accepted claim
// of the task deletes a leftover branch.
async function deleteTaskBranch(
  ctx: CommandContext,
  task_id: string,
  workRepo?: { owner: string; repo: string },
): Promise<string | null> {
  for (let tried = 1; ; tried++) {
    try {
      workRepo ??= await workRepoOf(ctx, task_id);
      await ctx.forge.deleteBranch(
        workRepo.owner,
        workRepo.repo,
        `encode-${task_id}`,
      );
      return null;
    } catch (e) {
      const { message } = e as Error;
      console.warn(`Could not delete encode-${task_id}: ${message}`);
      if (tried === DELETE_TRIES) return message;
      await sleep(tried * 1_000);
    }
  }
}

/** What a new claim says when the branch of an earlier one is still there:
    the editors would open its work in place of the current score. */
const staleBranchError = (task_id: string, failure: string): string =>
  `You hold ${task_id}, but your unsubmitted work from an earlier claim could not be removed and would open in place of the current score: ${failure.replace(/\.?$/, ".")} Give the task back and claim it again.`;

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

/** The campaign's history and the viewer's push access, read at one head. */
export interface HistoryRead {
  history: HistoryRow[];
  canPush: boolean;
}

async function readHistory(ctx: CommandContext): Promise<HistoryRead> {
  const { forge: f, owner, repo } = ctx;
  const { sha, canPush } = await f.getRepoHead(owner, repo);
  return {
    history: parseHistoryCsv(
      (await f.getRepoFile(owner, repo, HISTORY_PATH, sha)) ?? "",
    ),
    canPush,
  };
}

// The repo the viewer's task branch `encode-<task_id>` lives in: the repo
// their accepted claim's pull request came from, where the campaign
// automation also looks for it. Without one (or when that repo is gone), the
// campaign repo with push access, their fork otherwise (a repo cannot be
// forked by its owner). `read` is the history when the caller has just read
// it.
async function workRepoOf(
  ctx: CommandContext,
  task_id: string,
  read?: HistoryRead,
): Promise<{ owner: string; repo: string }> {
  const { forge: f, owner, repo } = ctx;
  const { history, canPush } = read ?? (await readHistory(ctx));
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

/** Where a task's files are read from: a repo and the ref within it. */
export interface FileSource {
  owner: string;
  repo: string;
  ref: string;
  /** For the viewer's own task branch, the commit it was read at. */
  sha?: string;
}

// The campaign branch `wip-<task_id>` when history.csv records work kept
// from expired claims of the task since its last accepted submission; null
// otherwise, whether or not the branch exists.
async function keptWorkRef(
  ctx: CommandContext,
  task_id: string,
): Promise<string | null> {
  const { forge: f, owner, repo } = ctx;
  const history = parseHistoryCsv(
    (await f.getRepoFile(owner, repo, HISTORY_PATH)) ?? "",
  );
  return keptWorkSince(history, task_id).length > 0
    ? keptWorkBranch(task_id)
    : null;
}

// Where the viewer's work on a task stands: their task branch
// `encode-<task_id>` when it carries the task's score, else the work kept
// from expired claims (keptWorkRef) when there is any; null when the work
// starts from `main`. `read` is the history when the caller has just read it.
async function workSource(
  ctx: CommandContext,
  task: TaskRow,
  read?: HistoryRead,
): Promise<FileSource | null> {
  const { forge: f, owner, repo } = ctx;
  read ??= await readHistory(ctx);
  const workRepo = await workRepoOf(ctx, task.task_id, read);
  const own = { ...workRepo, ref: `encode-${task.task_id}` };
  const sha = await f.getBranchHead(own.owner, own.repo, own.ref);
  if (
    sha &&
    (await f.getRepoFile(own.owner, own.repo, task.fragment, sha)) != null
  )
    return { ...own, sha };
  const ref =
    keptWorkSince(read.history, task.task_id).length > 0
      ? keptWorkBranch(task.task_id)
      : null;
  if (ref && (await f.getRepoFile(owner, repo, task.fragment, ref)) != null)
    return { owner, repo, ref };
  return null;
}

// The work kept from the task's expired claims (keptWorkRef): the score and
// the side files it carries; empty without any.
async function keptWorkFiles(
  ctx: CommandContext,
  task: TaskRow,
): Promise<{ path: string; content: string }[]> {
  const { forge: f, owner, repo } = ctx;
  const kept = await keptWorkRef(ctx, task.task_id);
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
  workRepo: { owner: string; repo: string },
  ref: string,
): Promise<boolean> {
  const files = await keptWorkFiles(ctx, task);
  if (files.length === 0) return false;
  await ctx.forge.commitFiles(
    workRepo.owner,
    workRepo.repo,
    files,
    `Let's Encode: continue ${task.task_id} from kept work`,
    { branch: ref },
  );
  return true;
}

export {
  deleteTaskBranch,
  keptWorkFiles,
  rememberClaimRepo,
  seedFromKeptWork,
  staleBranchError,
  workRepoOf,
  workSource,
};
