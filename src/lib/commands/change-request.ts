// Opening a pull request against the campaign repo and following it until the
// campaign automation decides it: the wait for the decision, the result it
// maps to, the verdict sink that background follows report to, and the
// follows themselves (in the background, after a failed run, after a reload).

import { readLocal, writeLocal } from "../local-store.ts";
import { sleep } from "../util.ts";
import {
  parseLockCsv,
  parseHistoryCsv,
  HISTORY_PATH,
  LOCK_PATH,
} from "../campaign-tables.ts";
import type { CommentRow } from "../campaign-tables.ts";
import { encodingClaimOf } from "../campaign-claim.ts";
import {
  AUTOMATION_CONTRACT,
  priorDecision,
  REASON_TEXT,
  splitContract,
  withoutReasonCode,
} from "../coordinator-policy.ts";
import { WorkflowRunWatch } from "../run-watch.ts";
import type { WorkflowRunInfo } from "../forge/types.ts";
import type { CommandContext, Result } from "./core.ts";
import {
  closedByRestart,
  forgetReopening,
  REOPEN_AFTER_MS,
  reopen,
  restartOnce,
  RUN_MISSING_MS,
  seenOpen,
  toReopen,
} from "./restart.ts";
import { deleteTaskBranch, staleBranchError } from "./task-branch.ts";

// Mute the repo's notifications for this user before they author their first PR
// against it. GitHub auto-subscribes a PR's author, so the automation's
// comment-and-close on each claim/submission PR would otherwise email them
// ("you authored the thread"). Skipped when this browser already muted the repo
// for this user (the key carries the user's account id, so switching accounts
// in the same browser re-mutes) or when it is already ignored server-side.
// Non-fatal — a token can only mute its own user, and only when granted the
// OAuth 'notifications' scope.
async function muteOnce(ctx: CommandContext): Promise<void> {
  const { forge: f, repoId, owner, repo, viewer } = ctx;
  const key = `lets-encode:muted:${viewer}:${repoId}`;
  if (readLocal(key)) return;
  try {
    if (!(await f.getRepoSubscription(owner, repo))?.ignored) {
      await f.ignoreRepoNotifications(owner, repo);
    }
    writeLocal(key, "1");
  } catch (e) {
    // The repo-subscription API requires the OAuth 'notifications' scope; a
    // 403/404 here usually means the token was granted without it.
    console.warn(
      `Could not mute ${owner}/${repo} notifications — this user may receive the ` +
        `campaign automation's emails (the OAuth 'notifications' scope is required): ` +
        (e as Error).message,
    );
  }
}

// Per campaign repo, the last pull request whose decision a read of the
// history held.
const lastDecided = new Map<string, number>();

/** The last pull request of `owner/repo` this tab has read the decision of;
    tables read later hold it. */
export const decidedPr = (owner: string, repo: string): number | undefined =>
  lastDecided.get(`${owner}/${repo}`);

type PrProcessingResult =
  | {
      state: "decided";
      accepted: boolean;
      /** The rejection's reason code from history.csv, '' when accepted. */
      detail: string;
      /** When the decision was made (its history.csv row); '' without one. */
      at: string;
      /** The coordinator's comment on the closed PR, null before it closed. */
      verdict: string | null;
    }
  /** `notStarted`: GitHub ended the run before any job (startup_failure). */
  | { state: "run_failed"; runUrl: string; notStarted: boolean }
  | { state: "run_skipped" }
  /** The app closed the PR to start its run again and could not reopen it. */
  | { state: "not_reopened" }
  /** The coordinator that decided the PR runs on another contract
      (AUTOMATION_CONTRACT); `automation` is its number, null for one older
      than the contract marker. */
  | { state: "contract_mismatch"; automation: number | null }
  | { state: "timeout" };

// What the campaign workflow requires of a pull request before it runs at all
// (the job-level guard in campaign.yml); a pull request outside these gets a
// skipped run instead of a verdict. The file limit is the one of the workflow
// version the campaign calls, which the app does not read.
export const RUN_REQUIREMENTS =
  "the campaign's workflow runs only a submission that stays within its file limit, is not a draft and comes from a user account";

// Polls of the PR, and ticks of its run watch, that may fail in a row before
// the wait, or the watching, ends.
const POLL_FAILURES = 3;
const WATCH_FAILURES = 3;
// The longest pause between two attempts to reopen a PR.
const REOPEN_PAUSE_MAX_MS = 10 * 60_000;
// Reads of history.csv, 2 s apart, for a closed PR the bot accepted.
const HISTORY_READS = 15;
// How the campaign automation's comment on an accepted PR begins.
const ACCEPTED_MARK = "✅";

// Wait until the campaign automation has processed a PR and return its
// decision. The decision is the history.csv row naming the PR, which the
// coordinator commits before it comments on and closes the PR; it is read once
// the PR is closed (beside the comment), its run has ended or the wait runs
// out. A PR closed
// without one was rejected without a record (a malformed operation). A
// timeout means the run is still in flight, not failed. Once the PR is closed, a `head` branch
// the app created in the user's fork is deleted: the automation deletes
// the head branches of PRs opened within the campaign repo itself, but it has
// no rights on a fork, so that half of the cleanup happens here with the
// user's own session.
async function followPr(
  ctx: CommandContext,
  pr: {
    number: number;
    headSha?: string;
    head?: { owner: string; repo: string; branch: string };
    cleanup?: "always" | "accepted";
    createdAt?: string;
    openedAt?: number;
  },
  { waitMs = 90_000, maxDelayMs = 1_000 } = {},
): Promise<PrProcessingResult> {
  const { forge: f, owner, repo } = ctx;
  ctx.progress({
    step: `Campaign automation is processing submission #${pr.number}…`,
  });
  console.log("[pr] waiting for automation to process PR", pr.number);
  // Best-effort narration of the Actions run the PR triggered, identified by
  // the PR's head commit and, since an earlier pull request from an unchanged
  // branch has runs for the same commit, created after the PR (by GitHub's
  // clock). A watch failure never fails the command — the PR itself stays the
  // source of truth — and ends the watching only after WATCH_FAILURES in a row.
  const since = pr.createdAt ? Date.parse(pr.createdAt) : Date.now();
  // Set once the PR is closed: a tick still in flight then reports nothing.
  let closed = false;
  const runWatch = (headSha: string, from: number, except?: number) =>
    new WorkflowRunWatch(
      f,
      owner,
      repo,
      {
        workflow: "caller.yml",
        event: "pull_request_target",
        headSha,
        since: from,
        except,
      },
      (update) => {
        if (!closed) ctx.progress(update);
      },
    );
  let watch = pr.headSha ? runWatch(pr.headSha, since) : null;
  let watchedSha = pr.headSha ?? "";
  let watchFailures = 0;
  // The history is read at the current head: a read of the default branch
  // can lag behind the commit that recorded the decision.
  const decision = async () => {
    const { sha } = await f.getRepoHead(owner, repo);
    return priorDecision(
      parseHistoryCsv(
        (await f.getRepoFile(owner, repo, HISTORY_PATH, sha)) ?? "",
      ),
      pr.number,
    );
  };
  // The bot's comment on the closed PR, without its contract line; null when
  // there is none or it cannot be read, since the decision stands without the
  // comment that explains it. `contract` is the number the comment carries.
  let contract: number | null = null;
  const comment = async (): Promise<string | null> => {
    try {
      const raw = await f.getLastIssueComment(owner, repo, pr.number);
      if (raw === null) return null;
      const split = splitContract(raw);
      contract = split.contract;
      return split.text;
    } catch (e) {
      console.warn(
        "[pr] could not read the verdict comment:",
        (e as Error).message,
      );
      return null;
    }
  };
  // Whether `verdict` is a coordinator comment from another contract. Every
  // verdict comment starts with ✅ or ❌.
  const otherContract = (verdict: string | null): boolean =>
    verdict !== null &&
    /^[✅❌]/u.test(verdict) &&
    contract !== AUTOMATION_CONTRACT;
  const decided = (
    row: { outcome: string; detail: string; timestamp: string } | null,
    verdict: string | null,
  ): PrProcessingResult => ({
    state: "decided",
    accepted: row?.outcome === "accepted",
    detail: row?.outcome === "accepted" ? "" : (row?.detail ?? ""),
    at: row?.timestamp ?? "",
    verdict,
  });
  // GitHub starts no run for a pull request in a repository without the
  // Actions policy that allows the event: the run ends in startup_failure. A
  // user who may add the policy gets it added. Whether a new run can start:
  // false when the user may not read the repository's policies, since a
  // missing one is then the likely cause, or when adding it failed.
  const automationAllowed = async (): Promise<boolean> => {
    try {
      const allowed = await f.hasAutomationPolicy(owner, repo);
      if (allowed !== false) return allowed === true;
      ctx.progress({
        step: "Allowing GitHub to start the campaign automation for submissions…",
      });
      await f.ensureAutomationPolicy(owner, repo);
      return true;
    } catch (e) {
      console.warn(
        "[pr] could not add the Actions policy:",
        (e as Error).message,
      );
      return false;
    }
  };
  // Start the PR's run again after `failed`, or after none appeared, unless a
  // decision is recorded or the one restart was before `failed`. A PR with a
  // newer push has a run for that push, which is followed instead. A result
  // ends the wait; true: another run is to be expected; false: nothing was
  // restarted.
  const startAgain = async (
    failed: WorkflowRunInfo | null,
  ): Promise<PrProcessingResult | boolean> => {
    const [row, verdict] = await Promise.all([decision(), comment()]);
    if (row) return decided(row, null);
    // The automation has answered; the record or the closing is to come.
    if (verdict !== null) return false;
    if (
      failed?.conclusion === "startup_failure" &&
      !(await automationAllowed())
    )
      return false;
    const head = await f.getPullRequestHead(owner, repo, pr.number);
    if (head && head !== watchedSha) {
      watch = runWatch(head, failed ? Date.parse(failed.created_at) : since);
      watchedSha = head;
      searchedFrom = Date.now();
      return true;
    }
    const restart = await restartOnce(ctx, pr.number);
    if (restart === "failed") return false;
    const { at } = restart;
    if (failed && at <= Date.parse(failed.created_at)) return false;
    ctx.progress({
      step: `${failed ? `The run for submission #${pr.number} failed` : `No run has started for submission #${pr.number}`}. It is being tried again now.`,
    });
    if (failed) watch = runWatch(watchedSha, at, failed.id);
    missed = true;
    deadline = Date.now() + waitMs;
    return true;
  };
  // Since when the run is looked for.
  let searchedFrom = pr.openedAt ?? Date.now();
  // Whether the wait for a run that did not appear has been acted on, or the
  // run was started again after a failure.
  let missed = false;
  // startAgain's failures; POLL_FAILURES end the wait.
  let startFailures = 0;
  const startFailed = (e: unknown) => {
    if (++startFailures >= POLL_FAILURES) throw e;
    console.warn("[pr] could not start again:", (e as Error).message);
  };
  // Since when this wait sees the PR closed by a restart; null while it is
  // open. A tab that was left in between, or whose reopening failed, leaves it
  // closed, so it is reopened here once, after REOPEN_AFTER_MS.
  let closedAt: number | null = null;
  let reopening: "done" | "failed" | null = null;
  // Doubled, up to REOPEN_PAUSE_MAX_MS, with each reopening that got no answer.
  let reopenAfter = REOPEN_AFTER_MS;
  let deadline = Date.now() + waitMs;
  // The pause between polls starts at one second and grows to `maxDelayMs`.
  // The PR-state and run reads are ETag-cached, so an unchanged poll answers
  // 304 and does not count against the API rate limit.
  let delayMs = 1_000;
  // Consecutive polls that failed; POLL_FAILURES in a row end the wait, but
  // not while the app has a PR to reopen.
  let pollFailures = 0;
  const pollFailed = (e: unknown) => {
    if (++pollFailures >= POLL_FAILURES && !toReopen(ctx, pr.number)) throw e;
    console.warn("[pr] poll failed, retrying:", (e as Error).message);
  };
  while (Date.now() < deadline) {
    await sleep(delayMs);
    delayMs = Math.min(maxDelayMs, Math.ceil(delayMs * 1.5));
    // The PR-state read and the run-watch tick are independent reads and run
    // side by side. A closed PR is acted on without waiting for the tick;
    // otherwise the tick is waited for, so it never overlaps the next one.
    const tick = watch?.tick().then(
      () => (watchFailures = 0),
      (e) => {
        if (++watchFailures < WATCH_FAILURES || toReopen(ctx, pr.number))
          return;
        console.warn(
          "[pr] stopped watching the Actions run:",
          (e as Error).message,
        );
        watch = null;
      },
    );
    let state: Awaited<ReturnType<typeof f.getPullRequestState>>;
    try {
      state = await f.getPullRequestState(owner, repo, pr.number);
    } catch (e) {
      await tick;
      pollFailed(e);
      continue;
    }
    if (state === "closed") {
      closed = true;
      // The row is committed before the PR closes, but a read can still miss
      // it. Without it, a read is repeated once, and for up to HISTORY_READS
      // reads while the bot's comment says the PR was accepted: the row is
      // then still to come, so the PR counts as being processed, never as
      // rejected. A PR closed without a row and without an accepting comment
      // was rejected without a record (a malformed operation).
      let row: Awaited<ReturnType<typeof decision>> = null;
      let verdict: string | null = null;
      let restarting = false;
      try {
        for (let read = 0; read < HISTORY_READS; read++) {
          if (read > 0) await sleep(2_000);
          [row, verdict] = await Promise.all([decision(), comment()]);
          if (row) break;
          if (otherContract(verdict)) break;
          if (read > 0 && !verdict?.startsWith(ACCEPTED_MARK)) break;
        }
        if (!row && verdict === null)
          restarting = await closedByRestart(ctx, pr.number);
      } catch (e) {
        await tick;
        pollFailed(e);
        continue;
      }
      // Closed for a moment, by this account in another tab or before a
      // reload: the PR is neither decided nor withdrawn. When it is still or
      // again closed after a reopening, the wait ends.
      if (restarting) {
        await tick;
        pollFailures = 0;
        if (closedAt === null) {
          closedAt = Date.now();
          deadline = closedAt + Math.max(waitMs, 4 * REOPEN_AFTER_MS);
        } else if (Date.now() - closedAt >= reopenAfter) {
          if (reopening === "failed") return { state: "not_reopened" };
          if (reopening === "done") return decided(null, null);
          const open = await reopen(ctx, pr.number);
          if (open !== null) reopening = open ? "done" : "failed";
          else reopenAfter = Math.min(2 * reopenAfter, REOPEN_PAUSE_MAX_MS);
          if (open !== false) closedAt = Date.now();
        }
        closed = false;
        continue;
      }
      // A coordinator on another contract may record its decision
      // differently, so neither its row nor its absence can be relied on.
      if (otherContract(verdict)) {
        console.warn(
          "[pr] the automation runs on contract",
          contract,
          "and the app on",
          AUTOMATION_CONTRACT,
        );
        return { state: "contract_mismatch", automation: contract };
      }
      if (!row && verdict?.startsWith(ACCEPTED_MARK)) {
        console.log(
          "[pr] PR",
          pr.number,
          "accepted; its record is not read yet",
        );
        return { state: "timeout" };
      }
      console.log(
        "[pr] PR",
        pr.number,
        "processed:",
        row?.outcome ?? "no record",
      );
      if (row) lastDecided.set(`${owner}/${repo}`, pr.number);
      const result = decided(row, verdict);
      if (
        pr.cleanup !== "accepted" ||
        (result.state === "decided" && result.accepted)
      ) {
        // Not waited for: the result does not depend on the branch.
        void cleanupForkHeadBranch(ctx, pr.head);
      }
      return result;
    }
    await tick;
    pollFailures = 0;
    closedAt = null;
    seenOpen(ctx, pr.number);
    // GitHub has started no run: the last look for one succeeded and found
    // none. A run that waits for a runner is found.
    if (
      !missed &&
      watch?.state.phase === "searching" &&
      watchFailures === 0 &&
      Date.now() - searchedFrom >= RUN_MISSING_MS
    ) {
      try {
        const again = await startAgain(null);
        if (typeof again === "object") return again;
        if (!again) missed = true;
      } catch (e) {
        startFailed(e);
        continue;
      }
    }
    // A failed run never closes the PR: it is started again once, and a
    // second failure is reported rather than letting the wait time out as if
    // the run were merely slow. A skipped
    // run means the workflow's guard refused the PR before a runner started;
    // the PR is closed here so its branch can be corrected and resubmitted
    // at once, instead of waiting for the scheduled catch-up to close it. A
    // cancelled run was replaced by one for a newer push to the same PR,
    // which is followed from the PR's new head. The guard sits in a called
    // workflow, so a refused PR can also show as a successful run whose jobs
    // were all skipped; until its jobs are read, the run is not judged.
    if (watch?.state.phase === "completed") {
      const { run } = watch.state;
      const { conclusion, html_url, id, created_at } = run;
      let jobs: { conclusion: string | null }[] = [];
      if (conclusion === "success") {
        try {
          jobs = await f.getWorkflowRunJobs(owner, repo, id);
        } catch (e) {
          console.warn(
            "[pr] could not read the run's jobs:",
            (e as Error).message,
          );
          continue;
        }
      }
      const skipped =
        conclusion === "skipped" ||
        (jobs.length > 0 && jobs.every((j) => j.conclusion === "skipped"));
      console.log("[pr] Actions run for PR", pr.number, conclusion);
      if (conclusion === "success" && !skipped) {
        watch = null;
      } else if (conclusion === "cancelled") {
        let head: string;
        try {
          head = await f.getPullRequestHead(owner, repo, pr.number);
        } catch (e) {
          console.warn(
            "[pr] could not read the PR's head:",
            (e as Error).message,
          );
          continue;
        }
        watch =
          head !== watchedSha ? runWatch(head, Date.parse(created_at)) : null;
        searchedFrom = Date.now();
        watchedSha = head;
      } else if (skipped) {
        // The comment carries no ✅ or ❌: it is the app's, not a verdict of
        // the campaign automation.
        await f.closePullRequest(
          owner,
          repo,
          pr.number,
          `Not processed: the campaign automation did not run for this pull request, since ${RUN_REQUIREMENTS}. Closed by the app.`,
        );
        return { state: "run_skipped" };
      } else {
        // A decision recorded before the run failed stands.
        let again: PrProcessingResult | boolean;
        try {
          again = await startAgain(run);
        } catch (e) {
          startFailed(e);
          continue;
        }
        if (typeof again === "object") return again;
        if (!again)
          return {
            state: "run_failed",
            runUrl: html_url,
            notStarted: conclusion === "startup_failure",
          };
      }
    }
  }
  try {
    const row = await decision();
    if (row) return decided(row, null);
  } catch (e) {
    if (!toReopen(ctx, pr.number)) throw e;
  }
  console.log(
    "[pr] PR",
    pr.number,
    `not processed within ${waitMs / 1000}s (still in flight)`,
  );
  return { state: "timeout" };
}

/** followPr, with how long it usually takes shown meanwhile. */
async function waitForPrProcessed(
  ctx: CommandContext,
  pr: Parameters<typeof followPr>[1],
  wait?: Parameters<typeof followPr>[2],
): Promise<PrProcessingResult> {
  ctx.progress({ note: "This usually takes about half a minute." });
  try {
    const result = await followPr(ctx, pr, wait);
    if (result.state !== "timeout") forgetReopening(ctx, pr.number);
    return result;
  } finally {
    ctx.progress({ note: "" });
  }
}

// Delete a closed PR's head branch when it lives in the user's fork. Non-fatal:
// a leftover branch is clutter, not a failure of the command that opened the PR.
async function cleanupForkHeadBranch(
  ctx: CommandContext,
  head: { owner: string; repo: string; branch: string } | undefined,
): Promise<void> {
  if (!head || (head.owner === ctx.owner && head.repo === ctx.repo)) return;
  try {
    await ctx.forge.deleteBranch(head.owner, head.repo, head.branch);
    console.log(
      "[pr] deleted fork branch",
      `${head.owner}/${head.repo}:${head.branch}`,
    );
  } catch (e) {
    console.warn(
      `Could not delete ${head.branch} in ${head.owner}/${head.repo}: ${(e as Error).message}`,
    );
  }
}

// The default branch head and the files at `paths` as they stand at it. An
// operation's pull request starts at that head (openChangePr's `baseSha` and
// `baseTreeSha`), so its diff holds only the operation's own change, also
// when the branch moves on while the pull request is being opened.
async function readAtHead(
  ctx: CommandContext,
  paths: string[],
): Promise<{ sha: string; treeSha: string; files: (string | null)[] }> {
  const { forge: f, owner, repo } = ctx;
  const { sha, treeSha } = await f.getRepoHead(owner, repo);
  return {
    sha,
    treeSha,
    files: await Promise.all(
      paths.map((path) => f.getRepoFile(owner, repo, path, sha)),
    ),
  };
}

// Map the automation's verdict on a PR to a result banner: a rejection is an
// error (never shown as success), no verdict yet (timeout) is pending.
function verdictResult(
  result: PrProcessingResult,
  prNumber: number,
  prUrl: string,
): Result {
  if (result.state === "timeout") {
    return {
      ok: true,
      outcome: "pending",
      prUrl,
      pr: prNumber,
      message: `Submission #${prNumber} is still being processed. This page shows the result once it is there.`,
    };
  }
  if (result.state === "run_failed") {
    return {
      error: result.notStarted
        ? `Submission #${prNumber} is delayed. It is processed later, which can take hours. The delays end when the campaign's owner opens the campaign page.`
        : `Submission #${prNumber} could not be processed. You need not submit again: it is tried again automatically. Details: ${result.runUrl}`,
      prUrl,
    };
  }
  if (result.state === "contract_mismatch") {
    return {
      error: `The result of submission #${prNumber} cannot be read, because the campaign uses another version of the platform. Reload the page. If the message returns, report a bug.`,
      prUrl,
    };
  }
  if (result.state === "not_reopened") {
    return {
      error: `Submission #${prNumber} was closed to try it again and could not be reopened. It was not processed. Submit again.`,
      prUrl,
    };
  }
  if (result.state === "run_skipped") {
    return {
      error: `Submission #${prNumber} was closed without being processed. Submit again. If it happens again, report a bug.`,
      prUrl,
    };
  }
  // Someone resolved the comment first: what the viewer asked for holds.
  if (!result.accepted && result.detail === "already_resolved") {
    return {
      ok: true,
      outcome: "noop",
      prUrl,
      message: "The comment was already resolved.",
    };
  }
  if (!result.accepted) {
    return {
      error:
        (result.verdict && withoutReasonCode(result.verdict)) ||
        `Submission #${prNumber} was rejected${result.detail ? `: ${REASON_TEXT[result.detail] ?? result.detail}` : ""}.`,
      prUrl,
    };
  }
  return {
    ok: true,
    prUrl,
    message: result.verdict ?? `Submission #${prNumber} was accepted.`,
  };
}

/** What a background PR acts on; the UI holds its controls while it is processed. */
export interface PendingKey {
  kind:
    | "claim"
    | "release"
    | "review-edit"
    | "encode"
    | "validate"
    | "comment"
    | "resolve";
  /** The task; '' for a campaign comment. */
  task: string;
  /** The subtask of a review claim, give-back or verdict; '' otherwise. */
  sub?: string;
  /** The comment a resolution acts on. */
  comment?: string;
  /** The comment a submission posts, shown until it is in the campaign's log. */
  sent?: SentComment;
}

/** A comment on its way into the campaign's log; `timestamp` is when it was
    sent (ISO). */
export type SentComment = Pick<
  CommentRow,
  | "kind"
  | "body"
  | "parent_id"
  | "page"
  | "measure_start"
  | "measure_end"
  | "timestamp"
>;

/** Whether two keys name the same action on the same target. */
export const sameKey = (a: PendingKey, b: PendingKey): boolean =>
  a.kind === b.kind &&
  a.task === b.task &&
  (a.sub ?? "") === (b.sub ?? "") &&
  (a.comment ?? "") === (b.comment ?? "");

/** An opened PR whose verdict is followed. */
export interface FollowedPr {
  number: number;
  html_url: string;
  headSha?: string;
  head?: { owner: string; repo: string; branch: string };
  cleanup?: "always" | "accepted";
  /** The task whose branch `encode-<task>` is deleted once the PR is accepted. */
  taskBranch?: string;
  /** When GitHub created the PR (ISO); the run watch looks for runs after it. */
  createdAt?: string;
  /** When the follow began, epoch milliseconds; set on a follow resumed after a reload. */
  openedAt?: number;
}

/**
 * Where background verdicts are reported. The UI store
 * (pending-verdicts.svelte.ts) registers itself through setVerdictSink when it
 * loads; headless callers keep the no-op. This module cannot import the store
 * directly — it uses Svelte runes, which only exist under the Svelte compiler.
 */
export interface PendingVerdictSink {
  /** A new entry: 'processing' with `pr`, else 'opening' until attachPr. */
  begin(entry: {
    label: string;
    key: PendingKey;
    /** The campaign repo the submission acts on, and the acting account. */
    target: { repoId: number; owner: string; repo: string; viewer: string };
    pr?: FollowedPr;
  }): string;
  /** The background-opened PR exists now; the entry moves to 'processing'. */
  attachPr(id: string, pr: FollowedPr): void;
  /** `runFailed`: the automation run failed before reaching a verdict.
      `waitsFor`: the pull request a refusal holds for (Refusal). */
  settle(
    id: string,
    state: "accepted" | "rejected" | "timeout",
    message: string,
    runFailed?: boolean,
    waitsFor?: number,
  ): void;
  /** The campaign's history.csv, as just read, records these PRs' decisions. */
  recorded(repoId: number, prs: Set<number>): void;
}

// The fallback sink cannot render anything, but a rejection must never
// disappear silently — it is at least an error in the console.
let verdictSink: PendingVerdictSink = {
  begin: () => "",
  attachPr: () => {},
  settle: (_id, state, message) => {
    if (state !== "accepted")
      console.error("[pending-verdict] unrendered verdict:", state, message);
  },
  recorded: () => {},
};

export function setVerdictSink(sink: PendingVerdictSink): void {
  verdictSink = sink;
}

/** Why a check refused a submission before its pull request was opened, with
    what to do about it; `waitsFor`: until this pull request is decided. */
export class Refusal extends Error {
  waitsFor?: number;
  constructor(message: string, waitsFor?: number) {
    super(message);
    this.waitsFor = waitsFor;
  }
}

/** `text` with a capital and a full stop. */
const sentence = (text: string): string =>
  `${text.charAt(0).toUpperCase()}${text.slice(1).replace(/\.$/, "")}.`;

// Run a submission-shaped PR command entirely in the background: the Result
// returns at once, and both the PR opening and the automation's verdict are
// followed through the verdict sink — they land on the task's run state
// (TaskRunState.svelte), with a rejection taking the viewport over
// (PendingVerdicts.svelte). Claims stay synchronous — their verdict gates the
// user's next step. The background work reports no progress: the overlay
// belongs to the next command by the time anything lands.
// An `open` that fails submitted nothing: the entry settles with why, and with
// `next`, what the volunteer can do, unless the error is a Refusal, which says
// so itself.
function openAndFinishInBackground(
  ctx: CommandContext,
  label: string,
  key: PendingKey,
  open: (bg: CommandContext) => Promise<FollowedPr>,
  next = "",
): Result {
  const id = verdictSink.begin({ label, key, target: ctx });
  const background: CommandContext = { ...ctx, progress: () => {} };
  void (async () => {
    let pr;
    try {
      pr = await open(background);
    } catch (e) {
      console.warn(
        "[pending-verdict]",
        label,
        "PR opening failed:",
        (e as Error).message,
      );
      const why = sentence((e as Error).message);
      verdictSink.settle(
        id,
        "rejected",
        next && !(e instanceof Refusal) ? `${why} ${next}` : why,
        false,
        e instanceof Refusal ? e.waitsFor : undefined,
      );
      return;
    }
    verdictSink.attachPr(id, pr);
    await settleWhenProcessed(background, label, key, id, pr);
  })();
  // No banner: the task's run state (TaskRunState.svelte) is the visible
  // signal from here on.
  return { ok: true, background: true };
}

// Wait for the automation's verdict on an opened PR and settle the verdict
// sink entry `id` with it. `ctx` reports no progress: this runs in the
// background.
// A background submission is followed until it is decided, so its task's
// controls hold meanwhile: for SETTLE_WAIT_MS polling every 3 s at most, then
// once a minute, since a pull request whose own run was lost waits for a
// scheduled run, which can come hours later.
const SETTLE_WAIT_MS = 70 * 60_000;

async function settleWhenProcessed(
  ctx: CommandContext,
  label: string,
  key: PendingKey,
  id: string,
  pr: FollowedPr,
  waitMs = SETTLE_WAIT_MS,
): Promise<void> {
  const until = Date.now() + waitMs;
  let res: Result;
  let runFailed = false;
  let decidedAt = "";
  try {
    let outcome = await waitForPrProcessed(ctx, pr, {
      waitMs,
      maxDelayMs: 3_000,
    });
    // Past the wait, the PR is followed without a limit, until it is decided
    // or its polls keep failing.
    if (outcome.state === "timeout")
      outcome = await waitForPrProcessed(ctx, pr, {
        waitMs: Infinity,
        maxDelayMs: 60_000,
      });
    // No verdict was read: the run failed. A contract mismatch settles as a
    // rejection carrying its own text.
    runFailed = outcome.state === "run_failed";
    if (outcome.state === "decided") decidedAt = outcome.at;
    res = verdictResult(outcome, pr.number, pr.html_url);
  } catch (e) {
    // The poll failed, not necessarily the submission — an indeterminate
    // outcome settles as "still being processed", never as a rejection.
    console.warn(
      "[pending-verdict]",
      label,
      "poll failed:",
      (e as Error).message,
    );
    res = verdictResult({ state: "timeout" }, pr.number, pr.html_url);
  }
  let state: "accepted" | "rejected" | "timeout" = res.error
    ? "rejected"
    : res.outcome === "pending"
      ? "timeout"
      : "accepted";
  console.log("[pending-verdict]", label, "PR", pr.number, state);
  // The task branch holds work of a claim the accepted PR ended or work from
  // before the claim it started, unless the viewer has claimed the task again
  // since the decision (from another tab, while this one was hidden): then it
  // holds the new claim's work.
  if (
    state === "accepted" &&
    pr.taskBranch &&
    !(await claimedSince(ctx, pr.taskBranch, decidedAt))
  ) {
    const failure = await deleteTaskBranch(ctx, pr.taskBranch);
    if (failure && key.kind === "claim") {
      state = "rejected";
      res = { error: staleBranchError(pr.taskBranch, failure) };
    }
  }
  verdictSink.settle(
    id,
    state,
    res.error ?? res.message ?? `${label} processed.`,
    runFailed,
  );
  // A failed run leaves the PR open for the scheduled run: the failure is
  // shown, and the PR is followed on without its run until it is decided.
  if (runFailed) followAfterFailedRun(ctx, label, key, pr, until);
}

// Follow a PR whose run failed until it is decided, up to `until` (epoch
// milliseconds), also after a reload.
function followAfterFailedRun(
  ctx: CommandContext,
  label: string,
  key: PendingKey,
  pr: FollowedPr,
  until = Date.now() + SETTLE_WAIT_MS,
): void {
  const followed = {
    ...pr,
    headSha: undefined,
    openedAt: until - SETTLE_WAIT_MS,
  };
  const id = verdictSink.begin({ label, key, target: ctx, pr: followed });
  void settleWhenProcessed(
    { ...ctx, progress: () => {} },
    label,
    key,
    id,
    followed,
    Math.max(0, until - Date.now()),
  );
}

// Whether the viewer holds an encoding claim on `task_id` granted after `at`
// (ISO); true also when the lock table cannot be read, so nothing is deleted
// on a guess.
async function claimedSince(
  ctx: CommandContext,
  task_id: string,
  at: string,
): Promise<boolean> {
  const { forge: f, owner, repo, viewer } = ctx;
  try {
    const locks = parseLockCsv(
      (await f.getRepoFile(owner, repo, LOCK_PATH)) ?? "",
    );
    const lock = encodingClaimOf(locks, task_id, viewer);
    return (
      lock !== undefined && !(Date.parse(lock.timestamp) <= Date.parse(at))
    );
  } catch {
    return true;
  }
}

// Follow a PR whose verdict did not land within the wait in the background:
// the task's controls hold under `key` until the verdict lands, and an
// accepted one deletes the viewer's task branch `encode-<taskBranch>`.
function followInBackground(
  ctx: CommandContext,
  label: string,
  key: PendingKey,
  pr: FollowedPr,
  taskBranch?: string,
): void {
  const followed = { ...pr, taskBranch };
  const id = verdictSink.begin({ label, key, target: ctx, pr: followed });
  void settleWhenProcessed(
    { ...ctx, progress: () => {} },
    label,
    key,
    id,
    followed,
  );
}

/**
 * Go on following entry `id`'s PR after a reload, until SETTLE_WAIT_MS after
 * `openedAt` (epoch milliseconds).
 */
export function resumeFollowing(
  ctx: CommandContext,
  label: string,
  key: PendingKey,
  id: string,
  pr: FollowedPr,
  openedAt: number,
): void {
  void settleWhenProcessed(
    { ...ctx, progress: () => {} },
    label,
    key,
    id,
    { ...pr, openedAt },
    Math.max(0, openedAt + SETTLE_WAIT_MS - Date.now()),
  );
}

export {
  followInBackground,
  muteOnce,
  openAndFinishInBackground,
  readAtHead,
  verdictResult,
  verdictSink,
  waitForPrProcessed,
};

export type { PrProcessingResult };
