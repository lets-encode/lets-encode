// Encoding submission: the campaign.submitEncoding command, which checks the
// assembled score before it opens the submission pull request.

import { sleep } from "../util.ts";
import { parseTaskCsv, findRow, TASK_PATH } from "../campaign-tables.ts";
import { appendEnvelopeToPrBody } from "../command-envelope.ts";
import type { CommandDef, Result } from "./core.ts";
import { taskBranch } from "./task-branch.ts";
import {
  muteOnce,
  openAndFinishInBackground,
  Refusal,
} from "./change-request.ts";

const CORRECT_IT = "Correct this in mei-friend and complete the task again.";

// The code that joins and checks scores, loaded when an encoding is submitted.
// It cannot be loaded without a connection, or by a page opened before the
// server got a new version. Only a return from mei-friend submits an encoding,
// so the refusal leads there after the reload.
async function loadScoreCode() {
  try {
    const [assembly, splice, check] = await Promise.all([
      import("../submission-assembly.ts"),
      import("../mei-page-splice.ts"),
      import("../mei-check.ts"),
    ]);
    return { ...assembly, ...splice, ...check };
  } catch (e) {
    console.warn("[submitpr] code not loaded:", (e as Error).message);
    throw new Refusal(
      "Nothing was submitted, because the app could not load a part of itself. Your encoding is saved. Reload this page, then open the task in mei-friend and complete it again.",
    );
  }
}

// After mei-friend reports the task complete (it only pushes to the task
// branch), open the submission PR that advances the task to validation.
const submitEncoding: CommandDef<{ task_id: string }, Result> = {
  id: "campaign.submitEncoding",
  version: 1,
  log: "pr",
  background: true,
  async run({ task_id }, ctx, envelope) {
    const { forge: f, owner, repo, viewer, viewerLogin } = ctx;
    return openAndFinishInBackground(
      ctx,
      `Encoding of ${task_id}`,
      { kind: "encode", task: task_id },
      async () => {
        const { assembleSubmission, BaseScoreError, checkMei } =
          await loadScoreCode();
        await muteOnce(ctx);
        const [{ branch: base }, taskCsv] = await Promise.all([
          f.getRepoHead(owner, repo),
          f.getRepoFile(owner, repo, TASK_PATH),
        ]);
        const tasks = parseTaskCsv(taskCsv ?? "");
        const task = findRow(tasks, task_id, "");
        if (!task) throw new Error(`Unknown task ${task_id}.`);
        // The claim/editor flow put the encoding on the viewer's task branch.
        const work = await taskBranch(ctx, task_id);
        if (work.claim && work.state === "left")
          throw new Refusal(
            "Nothing was submitted: these changes belong to an earlier claim, and the task may have changed since. Open the task in mei-friend again; it continues from its current state.",
          );
        const { ref: branch, ...workRepo } = work;
        const inCampaign = workRepo.owner === owner && workRepo.repo === repo;
        const head = inCampaign ? branch : `${workRepo.owner}:${branch}`;
        // The branch holds mei-friend's commits. The score is assembled the way
        // the automation assembles it (assembleSubmission) — the task
        // contributes only its segment, spliced into the campaign's score — and
        // checked against the schema, so a failing submission is refused before
        // a pull request is opened. GitHub's Contents API can briefly lag a
        // push, so the read is retried.
        let forkMei: string | null = null;
        for (let attempt = 1; attempt <= 5 && forkMei == null; attempt++) {
          if (attempt > 1) await sleep(1500);
          forkMei = await f.getRepoFile(
            workRepo.owner,
            workRepo.repo,
            task.fragment,
            branch,
          );
        }
        if (forkMei == null)
          throw new Error("The score edited in mei-friend was not found.");
        const baseMei = await f.getRepoFile(owner, repo, task.fragment);
        if (baseMei == null)
          throw new Error("The campaign's score could not be read.");
        // The automation records the contribution in the header before its
        // check; this one stands in for it, so the header checked has the
        // same shape.
        let mei: string;
        try {
          mei = assembleSubmission({
            task,
            tasks,
            baseMei,
            forkMei,
            contributions: [
              {
                name: viewerLogin,
                id: viewer,
                message: `Encoding of ${task_id}`,
                isodate: new Date().toISOString().slice(0, 10),
                application: "mei-friend",
              },
            ],
          });
        } catch (e) {
          throw new Refusal(
            `${(e as Error).message} ${
              e instanceof BaseScoreError
                ? "This is an error in the campaign's score, not yours. Please report a bug."
                : CORRECT_IT
            }`,
          );
        }
        const meiError = await checkMei(mei);
        if (meiError) {
          throw new Refusal(
            `The automatic check found an error in the encoding (${meiError}). ${CORRECT_IT}`,
          );
        }
        const body = `Submits the encoding of ${task_id} by ${viewerLogin}, edited in mei-friend. Opened from the app.`;
        console.log("[submitpr] opening PR", { head, base });
        const request = {
          title: `Encoding of ${task_id}`,
          head,
          base,
          body: envelope ? appendEnvelopeToPrBody(body, envelope) : body,
        };
        let pr;
        try {
          pr = await f.createPullRequest(owner, repo, request);
        } catch (e) {
          if (!/No commits between/i.test((e as Error).message)) throw e;
          // A task completed without changes can leave the branch at the
          // campaign's head, and GitHub opens no pull request without a
          // commit. A commit of the unchanged score gives it one.
          await f.commitFiles(
            workRepo.owner,
            workRepo.repo,
            [{ path: task.fragment, content: forkMei }],
            `Let's Encode: ${task_id} completed without changes`,
            { branch },
          );
          pr = await f.createPullRequest(owner, repo, request);
        }
        console.log("[submitpr] submission PR opened", pr.number, pr.html_url);
        return { ...pr, taskBranch: task_id };
      },
      "Open the task in mei-friend and complete it again.",
    );
  },
};

export { submitEncoding };
