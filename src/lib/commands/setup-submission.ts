// Opening the pull request of a setup task's submission: the one protocol all
// setup tasks share.

import type { FileChange, OpenedChangeRequest } from "../forge/types.ts";
import { LOCK_PATH, parseLockCsv } from "../campaign-tables.ts";
import { appendEnvelopeToPrBody } from "../command-envelope.ts";
import type { CommandEnvelope } from "../command-envelope.ts";
import { checkMei } from "../mei-check.ts";
import { shortId } from "../util.ts";
import {
  openAndFinishInBackground,
  readAtHead,
  Refusal,
} from "./change-request.ts";
import { claimedAnew, EARLIER_CLAIM } from "./task-branch.ts";
import type { CommandContext, Result } from "./core.ts";

/** What a setup task submits. */
interface SetupSubmission {
  task_id: string;
  /** Its head branch is `<branchPrefix>-<task_id>-…`. */
  branchPrefix: string;
  /** What was submitted, as the page names it ("Segmentation of P0002"). */
  label: string;
  /** The title of the pull request and the message of its commit. */
  title: string;
  body: string;
  /** The score. It is committed when unchanged too, which gives the pull
      request a commit when the campaign's is confirmed as it is. */
  score: { path: string; content: string };
  /** The files beside the score that differ from the campaign's. */
  sideFiles: FileChange[];
}

/**
 * Check the score against the schema, then open the submission's pull request
 * in the background, where its verdict is followed; an accepted one deletes
 * the viewer's task branch.
 */
async function submitSetup(
  ctx: CommandContext,
  {
    task_id,
    branchPrefix,
    label,
    title,
    body,
    score,
    sideFiles,
  }: SetupSubmission,
  envelope: CommandEnvelope | null,
): Promise<Result> {
  const [meiError, lockCsv] = await Promise.all([
    checkMei(score.content),
    ctx.claim === undefined
      ? null
      : readAtHead(ctx, [LOCK_PATH]).then(({ files }) => files[0]),
  ]);
  if (claimedAnew(ctx, task_id, parseLockCsv(lockCsv ?? "")))
    return { error: `Nothing was submitted: ${EARLIER_CLAIM}` };
  if (meiError)
    return {
      error: `Nothing was submitted: the score contains an error (${meiError}). Please report a bug.`,
    };
  const files = [score, ...sideFiles];
  return openAndFinishInBackground(
    ctx,
    label,
    { kind: "encode", task: task_id },
    async () => {
      const prefix = `${branchPrefix}-${task_id}-`;
      const pr =
        (await pendingSubmission(ctx, prefix, task_id, files)) ??
        (await ctx.forge.openChangePr(ctx.owner, ctx.repo, {
          branch: `${prefix}${shortId()}`,
          files,
          message: title,
          title,
          body: envelope ? appendEnvelopeToPrBody(body, envelope) : body,
        }));
      console.log("[setup] PR opened", pr.number, pr.html_url);
      return { ...pr, cleanup: "accepted", taskBranch: task_id };
    },
    "Open the task and submit it again.",
  );
}

// The viewer's submission on `task_id` still open, from another tab or device
// (head branch `<prefix>…`), when its head holds `files` as they are: a repeat
// submission follows it instead of opening a second pull request that would be
// rejected. Null without one; throws when it holds other content.
async function pendingSubmission(
  { forge: f, owner, repo, viewer }: CommandContext,
  prefix: string,
  task_id: string,
  files: FileChange[],
): Promise<OpenedChangeRequest | null> {
  const pending = await f.findOpenChangeRequest(owner, repo, viewer, prefix);
  if (!pending) return null;
  const { head } = pending;
  const held = await Promise.all(
    files.map((file) =>
      f.getRepoFile(head.owner, head.repo, file.path, head.branch),
    ),
  );
  if (files.some((file, i) => held[i] !== file.content))
    throw new Refusal(
      `Submission #${pending.number} of ${task_id} is still open with other content. Wait until it is decided, then submit again.`,
      pending.number,
    );
  return pending;
}

export { submitSetup };
