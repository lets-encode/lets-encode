// The mei-friend hand-off: the campaign.openEditor command, which claims the
// task when needed, prepares the task branch and returns the editor URL.

import { sleep } from "../util.ts";
import {
  parseTaskCsv,
  parseStateCsv,
  parseHistoryCsv,
  parseLockCsv,
  findRow,
  CONFIG_PATH,
  HISTORY_PATH,
  LOCK_PATH,
  STATE_PATH,
  TASK_PATH,
} from "../campaign-tables.ts";
import { usesOmr } from "../campaign-init.ts";
import { claimRefusal, encodingClaimOf } from "../campaign-claim.ts";
import { liveLocks } from "../campaign-reaper.ts";
import { OLD_CAMPAIGN, segmentOfLocator } from "../campaign-graph.ts";
import { pieceFieldForPath, REASON_TEXT } from "../coordinator-policy.ts";
import { firstElementOfSegment } from "../segment-places.ts";
import type { PrProcessingResult } from "./change-request.ts";
import type { CommandContext, CommandDef, Result } from "./core.ts";
import {
  dropLeftBranch,
  rememberClaimRepo,
  seedFromKeptWork,
  taskBranch,
} from "./task-branch.ts";
import { readTableFiles } from "./tables.ts";
import {
  followInBackground,
  verdictResult,
  waitForPrProcessed,
} from "./change-request.ts";
import {
  claimLimitError,
  claimedElsewhere,
  heldByOther,
  openClaimPr,
  refusedAsHeld,
} from "./claim.ts";

// The tables the hand-off is prepared from, and the head they were read at.
async function readEditorTables(ctx: CommandContext) {
  const { files, canPush, headSha } = await readTableFiles(ctx);
  return {
    sha: headSha ?? (await ctx.forge.getRepoHead(ctx.owner, ctx.repo)).sha,
    canPush,
    taskDefs: parseTaskCsv(files[TASK_PATH] ?? ""),
    state: parseStateCsv(files[STATE_PATH] ?? ""),
    history: parseHistoryCsv(files[HISTORY_PATH] ?? ""),
    locks: parseLockCsv(files[LOCK_PATH] ?? ""),
    configYaml: files[CONFIG_PATH],
  };
}

// Prepare the task's score for mei-friend and return the hand-off URL; opening
// for editing first claims the task (unless the user already holds the lock).
// The caller decides when to navigate — never on a rejected or still-pending
// claim. `campaign` and `base` tell mei-friend where to return the volunteer:
// <base>/<campaign>?task=<task_id>&mf_status=….
const openEditor: CommandDef<
  {
    task_id: string;
    campaign: string;
    base: string;
  },
  Result
> = {
  id: "campaign.openEditor",
  version: 1,
  log: "pr",
  envelopeInput: ({ task_id }) => ({ task_id }),
  async run({ task_id, campaign, base }, ctx, envelope) {
    const { forge: f, owner, repo, viewer, meiFriendUrl } = ctx;
    if (!meiFriendUrl)
      return {
        error:
          "Open in mei-friend failed: no mei-friend address is configured for this deployment.",
      };
    try {
      let tables = await readEditorTables(ctx);
      const { taskDefs, state, configYaml } = tables;
      const taskDef = findRow(taskDefs, task_id, "");
      const fragment = taskDef?.fragment;
      if (!taskDef || !fragment || !findRow(state.rows, task_id, ""))
        return { error: `Unknown task ${task_id}.` };
      const segmentId = segmentOfLocator(taskDef.locator);
      if (segmentId === null) return { error: OLD_CAMPAIGN };

      const locks = liveLocks(tables.locks);
      const claiming = !encodingClaimOf(locks, task_id, viewer);
      if (claiming) {
        // A claim the campaign automation would refuse stops here, also for a
        // task that is in review or completed: the work could not be submitted.
        const refusal = claimRefusal({
          tasks: taskDefs,
          state,
          locks,
          intent: { task_id, subtask_id: "", kind: "encoding" },
          author: viewer,
        });
        if (refusal === "already_locked")
          return { error: await heldByOther(ctx, task_id) };
        if (refusal)
          return {
            error: `This task cannot be claimed: ${REASON_TEXT[refusal] ?? refusal}.`,
          };
        const limited = claimLimitError(locks, viewer, configYaml);
        if (limited) return { error: limited };
      }

      console.log(
        "[editor] task",
        task_id,
        "fragment",
        fragment,
        "mainHead",
        tables.sha,
        "canPush",
        tables.canPush,
      );
      let prUrl: string | undefined;
      let claimMessage = "";
      if (claiming) {
        ctx.progress({ step: "Opening the claim…" });
        const pr = await openClaimPr(ctx, task_id, "", "encoding", envelope);
        console.log(
          "[editor] encoding claim PR opened",
          pr.number,
          pr.html_url,
        );
        prUrl = pr.html_url;
        let verdict: PrProcessingResult;
        try {
          verdict = await waitForPrProcessed(ctx, pr);
        } catch (e) {
          console.warn("[editor] verdict poll failed:", (e as Error).message);
          verdict = { state: "timeout" };
        }
        if (verdict.state === "run_failed")
          followInBackground(
            ctx,
            `Claim of ${task_id}`,
            { kind: "claim", task: task_id },
            { ...pr, headSha: undefined },
          );
        if (verdict.state === "timeout") {
          followInBackground(
            ctx,
            `Claim of ${task_id}`,
            { kind: "claim", task: task_id },
            pr,
          );
          return {
            ok: true,
            outcome: "pending",
            prUrl,
            message: `Claim #${pr.number} is still being processed. Open the task in mei-friend once it is accepted.`,
          };
        }
        const res = verdictResult(verdict, pr.number, pr.html_url);
        if (!res.error) {
          rememberClaimRepo(ctx, pr.number, pr.head);
          claimMessage = `${res.message} `;
        } else if (
          // Claimed from another tab or device: its branch is kept.
          !(await claimedElsewhere(ctx, verdict, task_id, "", "encoding"))
        ) {
          return {
            error: refusedAsHeld(verdict)
              ? await heldByOther(ctx, task_id)
              : res.error,
            prUrl,
          };
        }
        // The tables that hold the claim, and what was accepted while it was
        // processed.
        tables = await readEditorTables(ctx);
      }

      // The task branch `encode-<task_id>` lives where the claim's pull
      // request came from (taskBranch): the campaign repo for owners and
      // collaborators, the volunteer's fork otherwise. The submission PR
      // later names the same branch. One left over from an earlier claim makes
      // way for a new one, which starts from the current score or the work kept
      // from expired claims. It is deleted only once the claim is accepted:
      // until then, an expired claim's work on it may still be being kept.
      const branch = await taskBranch(ctx, task_id, tables);
      if (!branch.claim)
        return {
          error: "Your claim is not in the campaign's records. Try again.",
          prUrl,
        };
      if (branch.state === "left") await dropLeftBranch(ctx, task_id);
      const { ref } = branch;
      const workRepo = { owner: branch.owner, repo: branch.repo };
      const { sha, history } = tables;

      ctx.progress({ step: "Preparing the score for mei-friend…" });
      // Whether the branch now sits at the head with nothing of its own on it.
      let fresh = true;
      try {
        if (branch.state !== "held")
          await f.createBranch(workRepo.owner, workRepo.repo, ref, sha);
      } catch (e) {
        // Another tab has just created it, or the branch of an earlier claim is
        // still there: its work is older than the score, and is not opened.
        if (!/already exists/i.test((e as Error).message)) throw e;
        if ((await taskBranch(ctx, task_id)).state !== "held")
          throw new Error(
            "your work from an earlier claim could not be replaced yet. Try again.",
          );
        branch.state = "held";
      }
      // The branch of an earlier open under this claim: if it is merely stale,
      // it is fast-forwarded to the current head; a branch with its own
      // commits — work in progress — is left untouched.
      if (branch.state === "held")
        fresh = await f.fastForwardBranch(
          workRepo.owner,
          workRepo.repo,
          ref,
          sha,
        );
      console.log("[editor] branch", {
        ref,
        in: `${workRepo.owner}/${workRepo.repo}`,
        at: sha,
        was: branch.state,
        fresh,
      });
      // A fresh branch continues from the work kept from expired claims of
      // the task, when there is any.
      if (fresh && (await seedFromKeptWork(ctx, taskDef, branch, history))) {
        fresh = false;
        ctx.progress({
          step: "Continuing from the unsubmitted work of an earlier claim.",
        });
      }

      // An encoding task of an OMR-prepared piece starts from a draft made
      // of its segment from the piece's recognition record, committed to the
      // fresh branch before mei-friend opens. A branch with work in progress
      // keeps it, and a task whose encoding was sent back for changes continues
      // from that encoding.
      let draft: { note: string; warnings: string[] } | null = null;
      if (
        fresh &&
        usesOmr(pieceFieldForPath(configYaml, fragment, "preparation"))
      ) {
        ctx.progress({ step: "Preparing the transcription draft…" });
        try {
          const { draftSegment } = await import("../omr-page-draft.ts");
          draft = await draftSegment({
            forge: f,
            owner,
            repo,
            headSha: sha,
            workRepo,
            branch: ref,
            fragment,
            segment: segmentId,
            progress: (detail: string) => ctx.progress({ detail }),
          });
        } catch (e) {
          return {
            error: `Could not prepare the transcription draft: ${(e as Error).message}`,
            prUrl,
          };
        }
        // The note is a step of the overlay. With warnings it is the text
        // under "Partly done" instead, and the overlay stays up until
        // Continue before the hand-off (holdHandOff).
        if (!draft.warnings.length) ctx.progress({ step: draft.note });
      }

      // The branch ref was created or moved a moment ago, and GitHub's
      // Contents API can briefly lag ref updates — retry the lookup rather
      // than failing on that race.
      let downloadUrl: string | null = null;
      for (let attempt = 1; attempt <= 5 && !downloadUrl; attempt++) {
        if (attempt > 1) await sleep(1500);
        downloadUrl = await f.getRepoFileDownloadUrl(
          workRepo.owner,
          workRepo.repo,
          fragment,
          ref,
        );
        console.log("[editor] download URL attempt", {
          attempt,
          fragment,
          ref,
          available: Boolean(downloadUrl),
        });
      }
      if (!downloadUrl) {
        return {
          error: "The score could not be read from GitHub. Try again.",
          prUrl,
        };
      }
      const params = new URLSearchParams({
        file: downloadUrl,
        le_campaignname: campaign,
        le_taskid: task_id,
        le_base: base,
      });
      // mei-friend opens at page 1; `select` makes it page to the given
      // element: the first note (else measure) of the task's segment, in the
      // file mei-friend opens. In speed mode mei-friend does not page to the
      // selected element on load, so `speed=false` accompanies it.
      try {
        const mei = await f.getRepoFile(
          workRepo.owner,
          workRepo.repo,
          fragment,
          ref,
        );
        const elementId = mei && firstElementOfSegment(mei, segmentId);
        if (elementId) {
          params.set("select", elementId);
          params.set("speed", "false");
        } else console.log("[editor] nothing to select in", taskDef.locator);
      } catch (e) {
        console.log("[editor] could not read the task's first element", e);
      }
      const url = `${meiFriendUrl}/?${params}`;
      return {
        ok: true,
        meiFriendUrl: url,
        prUrl,
        ...(draft?.warnings.length
          ? {
              outcome: "partial" as const,
              message: `${draft.note} Continue opens the score in mei-friend.`,
              holdHandOff: true,
            }
          : {
              message: `${claimMessage}${draft ? `${draft.note} ` : ""}Opening the score in mei-friend.`,
            }),
      };
    } catch (e) {
      const { message } = e as Error;
      return {
        error:
          message === OLD_CAMPAIGN
            ? message
            : `Open in mei-friend failed: ${message}`,
      };
    }
  },
};

export { openEditor };
