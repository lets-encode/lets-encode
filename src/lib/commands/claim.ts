// Claiming a task and giving it back: the claim limit, the claim pull request
// and its synchronous wait, and the claimValidation, abandon and claimTask
// commands.

import { shortId } from "../util.ts";
import {
  parseLockCsv,
  serializeLockCsv,
  configNumber,
  DEFAULT_MAX_CLAIMS,
  CONFIG_PATH,
  LOCK_PATH,
} from "../campaign-tables.ts";
import type { LockRow } from "../campaign-tables.ts";
import { claimLimitReached } from "../campaign-claim.ts";
import {
  claimOf,
  isClaim,
  liveLocks,
  ownClaimMissing,
} from "../campaign-reaper.ts";
import type { ClaimKey } from "../campaign-reaper.ts";
import { appendEnvelopeToPrBody } from "../command-envelope.ts";
import type { CommandEnvelope } from "../command-envelope.ts";
import type { CommandContext, CommandDef, Result } from "./core.ts";
import { dropLeftBranch, rememberClaimRepo } from "./task-branch.ts";
import {
  followInBackground,
  muteOnce,
  readAtHead,
  verdictResult,
  waitForPrProcessed,
} from "./change-request.ts";
import type { PrProcessingResult } from "./change-request.ts";

/**
 * Why the viewer may not claim another task, when they hold the most claims
 * the campaign allows one person at once (locking.max_claims_per_person, which
 * the campaign automation enforces); null otherwise. `locks` are the live ones.
 */
function claimLimitError(
  locks: LockRow[],
  viewer: string,
  configYaml: string | null,
): string | null {
  const max = configNumber(
    configYaml,
    "max_claims_per_person",
    DEFAULT_MAX_CLAIMS,
  );
  return claimLimitReached(locks, viewer, max)
    ? `You hold ${max} tasks, as many as this campaign allows one person at once. Submit or give back one of them first.`
    : null;
}

// Whether the viewer holds the claim on the row and kind. A claim of theirs
// refused as `already_locked` was then granted to them from another tab or
// device.
async function holdsClaim(
  ctx: CommandContext,
  claim: ClaimKey,
): Promise<boolean> {
  const { forge: f, owner, repo, viewer } = ctx;
  const lockCsv = await f.getRepoFile(owner, repo, LOCK_PATH);
  const locks = liveLocks(parseLockCsv(lockCsv ?? ""));
  return claimOf(locks, claim, viewer) !== undefined;
}

// Whether a decided claim was refused while the viewer holds that claim. Their
// own claim on the last review a task needs is refused as
// `no_open_validation_slot`.
const claimedElsewhere = async (
  ctx: CommandContext,
  verdict: PrProcessingResult,
  task_id: string,
  subtask_id: string,
  kind: string,
): Promise<boolean> =>
  (refusedAsHeld(verdict) || refusedAs(verdict, "no_open_validation_slot")) &&
  (await holdsClaim(ctx, { task_id, subtask_id, kind }));

// What a viewer is told whose claim of a task was refused because somebody
// else holds it, with that person's login where it can be read.
async function heldByOther(
  ctx: CommandContext,
  task_id: string,
): Promise<string> {
  const { forge: f, owner, repo } = ctx;
  const login = await (async () => {
    const lockCsv = await f.getRepoFile(owner, repo, LOCK_PATH);
    const lock = liveLocks(parseLockCsv(lockCsv ?? "")).find(
      (l) =>
        l.task_id === task_id &&
        l.kind === "encoding" &&
        l.user_id !== ctx.viewer,
    );
    return lock ? await f.getUserLogin(Number(lock.user_id)) : null;
  })().catch(() => null);
  return login
    ? `${login} claimed this task first.`
    : "Someone else holds this task.";
}

const refusedAs = (verdict: PrProcessingResult, reason: string): boolean =>
  verdict.state === "decided" && !verdict.accepted && verdict.detail === reason;

// Whether the campaign automation refused a claim of a task because it is
// held.
const refusedAsHeld = (verdict: PrProcessingResult): boolean =>
  refusedAs(verdict, "already_locked");

// Open a PR that adds a lock row (the Action re-authors who/when), carrying
// the invoking command's envelope in its body. Shared by the claim command
// and "open in mei-friend" (where opening == claiming).
async function openClaimPr(
  ctx: CommandContext,
  task_id: string,
  subtask_id: string,
  kind: string,
  envelope: CommandEnvelope | null,
) {
  const { forge: f, owner, repo, viewer, viewerLogin } = ctx;
  await muteOnce(ctx);
  const {
    sha,
    treeSha,
    files: [lockCsv, configYaml],
  } = await readAtHead(ctx, [LOCK_PATH, CONFIG_PATH]);
  const lockRows = parseLockCsv(lockCsv ?? "");
  // A claim of the viewer's on this very task, made in another tab, takes no
  // further place: the automation answers that it is held.
  const limited = claimLimitError(
    liveLocks(lockRows).filter(
      (l) => !isClaim(l, { task_id, subtask_id, kind }, viewer),
    ),
    viewer,
    configYaml,
  );
  if (limited) throw new Error(limited);
  lockRows.push({
    task_id,
    subtask_id,
    user_id: viewer,
    timestamp: new Date().toISOString(),
    kind,
    expires: "",
  });
  const target = subtask_id ? `${task_id}/${subtask_id}` : task_id;
  const work = kind === "validation" ? "review" : kind;
  const body = `Reserves ${target} for ${work} work by ${viewerLogin}. Opened from the app.`;
  console.log("[claim] opening claim PR", {
    task_id,
    subtask_id,
    kind,
    user: viewer,
  });
  return f.openChangePr(owner, repo, {
    branch: `claim-${task_id}${subtask_id ? "-" + subtask_id : ""}-${shortId()}`,
    files: [{ path: LOCK_PATH, content: serializeLockCsv(lockRows) }],
    message: `Claim ${target} (${work})`,
    title: `Claim ${target} (${work})`,
    body: envelope ? appendEnvelopeToPrBody(body, envelope) : body,
    baseSha: sha,
    baseTreeSha: treeSha,
  });
}

// Open a claim PR and wait for its verdict synchronously — the claim gates the
// user's next step. A poll failure after the PR opened is indeterminate: it
// resolves as the "still being processed" warning, never as a rejection.
// A task branch left over from an earlier claim stays: whatever uses the branch
// asks which claim it belongs to (taskBranch).
async function claimAndWait(
  ctx: CommandContext,
  task_id: string,
  subtask_id: string,
  kind: string,
  envelope: CommandEnvelope | null,
): Promise<Result> {
  try {
    ctx.progress({ step: "Opening the claim…" });
    const pr = await openClaimPr(ctx, task_id, subtask_id, kind, envelope);
    console.log("[claim] claim PR opened", pr.number, pr.html_url);
    let verdict: PrProcessingResult;
    try {
      verdict = await waitForPrProcessed(ctx, pr);
    } catch (e) {
      console.warn("[claim] verdict poll failed:", (e as Error).message);
      verdict = { state: "timeout" };
    }
    if (await claimedElsewhere(ctx, verdict, task_id, subtask_id, kind))
      return {
        ok: true,
        outcome: "noop",
        prUrl: pr.html_url,
        message: `You already hold this ${kind === "validation" ? "review" : "task"}.`,
      };
    if (verdict.state === "timeout" || verdict.state === "run_failed")
      followInBackground(
        ctx,
        `${kind === "validation" ? "Review claim" : "Claim"} of ${task_id}`,
        { kind: "claim", task: task_id, sub: subtask_id },
        verdict.state === "run_failed" ? { ...pr, headSha: undefined } : pr,
      );
    if (verdict.state === "decided" && verdict.accepted)
      rememberClaimRepo(ctx, pr.number, pr.head);
    if (kind === "encoding" && refusedAsHeld(verdict))
      return { error: await heldByOther(ctx, task_id), prUrl: pr.html_url };
    return verdictResult(verdict, pr.number, pr.html_url);
  } catch (e) {
    return { error: `Claim failed: ${(e as Error).message}` };
  }
}

const claimValidation: CommandDef<
  { task_id: string; subtask_id: string },
  Result
> = {
  id: "campaign.claimValidation",
  version: 1,
  log: "pr",
  run: ({ task_id, subtask_id }, ctx, envelope) =>
    claimAndWait(ctx, task_id, subtask_id, "validation", envelope),
};

// Abandon a held claim: a PR that removes the viewer's lock row (an encoding
// claim on the task row, a review claim on a subtask row). The task's state is
// unchanged, so the task is open to claim again once the release is accepted.
// An accepted encoding release deletes the viewer's task branch, which holds
// their unsubmitted changes.
const abandon: CommandDef<{ task_id: string; subtask_id: string }, Result> = {
  id: "campaign.abandon",
  version: 1,
  log: "pr",
  async run({ task_id, subtask_id }, ctx, envelope) {
    const { forge: f, owner, repo, viewer, viewerLogin } = ctx;
    const kind = subtask_id ? "validation" : "encoding";
    const target = subtask_id ? `${task_id}/${subtask_id}` : task_id;
    const held = subtask_id ? "review" : "task";
    try {
      ctx.progress({ step: `Giving the ${held} back…` });
      await muteOnce(ctx);
      const {
        sha,
        treeSha,
        files: [lockCsv],
      } = await readAtHead(ctx, [LOCK_PATH]);
      const locks = parseLockCsv(lockCsv ?? "");
      const claim = { task_id, subtask_id, kind };
      const missing = ownClaimMissing(locks, claim, viewer);
      if (missing)
        return {
          error:
            missing === "claim_expired"
              ? `Your claim on this ${held} has run out.`
              : `You do not hold this ${held}.`,
        };
      const kept = locks.filter((l) => !isClaim(l, claim, viewer));
      const work = kind === "validation" ? "review" : kind;
      const body = `Abandons ${target} (${work}) by ${viewerLogin}. Opened from the app.`;
      const pr = await f.openChangePr(owner, repo, {
        branch: `release-${task_id}${subtask_id ? "-" + subtask_id : ""}-${shortId()}`,
        files: [{ path: LOCK_PATH, content: serializeLockCsv(kept) }],
        message: `Abandon ${target} (${work})`,
        title: `Abandon ${target} (${work})`,
        body: envelope ? appendEnvelopeToPrBody(body, envelope) : body,
        baseSha: sha,
        baseTreeSha: treeSha,
      });
      console.log("[abandon] release PR opened", pr.number, pr.html_url);
      let verdict: PrProcessingResult;
      try {
        verdict = await waitForPrProcessed(ctx, pr);
      } catch (e) {
        console.warn("[abandon] verdict poll failed:", (e as Error).message);
        verdict = { state: "timeout" };
      }
      const res = verdictResult(verdict, pr.number, pr.html_url);
      if (verdict.state === "timeout" || verdict.state === "run_failed")
        followInBackground(
          ctx,
          `Giving back ${task_id}`,
          { kind: "release", task: task_id, sub: subtask_id },
          verdict.state === "run_failed" ? { ...pr, headSha: undefined } : pr,
          kind === "encoding" ? task_id : undefined,
        );
      if (!res.ok || res.outcome === "pending") return res;
      if (kind === "encoding")
        await dropLeftBranch(ctx, task_id).catch(() => {});
      return { ...res, message: `You gave the ${held} back.` };
    } catch (e) {
      return {
        error: `Giving the ${held} back failed: ${(e as Error).message}`,
      };
    }
  },
};

// Claim a task for encoding-kind work without a mei-friend hand-off — the
// zone editor's claim path for the facsimile pre-tasks.
const claimTask: CommandDef<{ task_id: string }, Result> = {
  id: "campaign.claimTask",
  version: 1,
  log: "pr",
  run: ({ task_id }, ctx, envelope) =>
    claimAndWait(ctx, task_id, "", "encoding", envelope),
};

export {
  abandon,
  claimLimitError,
  claimTask,
  claimValidation,
  claimedElsewhere,
  heldByOther,
  openClaimPr,
  refusedAsHeld,
};
