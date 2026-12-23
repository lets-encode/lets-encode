// The score definition task of a piece divided by segment (`scoredef`):
// submitting its score definitions.

import type { FileChange } from "../forge/types.ts";
import { parseTaskCsv, findRow, TASK_PATH } from "../campaign-tables.ts";
import type { TaskRow } from "../campaign-tables.ts";
import { appendEnvelopeToPrBody } from "../command-envelope.ts";
import { buildFacsimileMei, parseFacsimileMei } from "../mei-facsimile.ts";
import { checkMei } from "../mei-check.ts";
import { tidyMei } from "../mei-format.ts";
import { mergeSetupSubmission } from "../segment-submission.ts";
import {
  definitionStarts,
  withDefinitions,
  type DefinitionValue,
} from "../setup/segment-definitions.ts";
import type { CommandContext, CommandDef, Result } from "./core.ts";
import { muteOnce, openAndFinishInBackground } from "./change-request.ts";
import { openPreTaskSubmission } from "./pre-task.ts";

/**
 * The score with its definitions set from `definitions`, built on the
 * campaign's current score (the pages and the header are the parsed ones),
 * then merged into the campaign's score as the coordinator merges it
 * (mergeSetupSubmission). An error when a definition's value is missing, a
 * change changes nothing, or the merge refuses. A `draft` is the built score
 * without the merge, a change that changes nothing left without values: the
 * editor reads its definitions back from it in any state it was saved in.
 */
async function scoreDefinitionScore(
  ctx: CommandContext,
  task: TaskRow,
  definitions: DefinitionValue[],
  draft = false,
): Promise<{ content: string } | { error: string }> {
  const { forge: f, owner, repo } = ctx;
  if (task.locator !== "scoredef")
    return { error: `${task.task_id} is no score definition task.` };
  const current = await f.getRepoFile(owner, repo, task.fragment);
  if (current == null) return { error: `Could not read ${task.fragment}.` };
  const parsed = parseFacsimileMei(current);
  const found = definitionStarts(current, parsed.pages);
  if ("error" in found) return { error: found.error };
  const model = withDefinitions(parsed, found.starts, definitions, draft);
  if ("error" in model) return { error: model.error };
  const fork = tidyMei(buildFacsimileMei(model, { withBreaks: true }));
  if (draft) return { content: fork };
  try {
    const merged = mergeSetupSubmission(task.locator, current, fork);
    return { content: merged ?? fork };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

// Submit the full definition of each movement that has one of its own, and
// the key and meter of each marked change, as the campaign's score rebuilt
// with them. The coordinator takes from the submitted score only the
// definitions. The validation subtask reviews the entered values.
const submitScoreDefinition: CommandDef<
  { task_id: string; definitions: DefinitionValue[] },
  Result
> = {
  id: "campaign.submitScoreDefinition",
  version: 1,
  log: "pr",
  background: true,
  envelopeInput: ({ task_id, definitions }) => ({
    task_id,
    movements: definitions.filter((d) => d.kind === "movement").length,
    changes: definitions.filter((d) => d.kind === "change").length,
  }),
  async run({ task_id, definitions }, ctx, envelope) {
    const { forge: f, owner, repo } = ctx;
    try {
      await muteOnce(ctx);
      const taskCsv = await f.getRepoFile(owner, repo, TASK_PATH);
      const task = findRow(parseTaskCsv(taskCsv ?? ""), task_id, "");
      if (!task) return { error: `Unknown task ${task_id}.` };
      const built = await scoreDefinitionScore(ctx, task, definitions);
      if ("error" in built)
        return { error: `Submission failed: ${built.error}` };
      const { content } = built;
      const meiError = await checkMei(content);
      if (meiError)
        return {
          error: `The score fails the MEI schema check (${meiError}). Nothing was submitted.`,
        };
      const title = `Set the score definition (${task_id})`;
      const body = "Opened from the score definition editor.";
      // The score is committed when unchanged too, which gives the pull
      // request a commit when the definitions are confirmed as they are.
      const files: FileChange[] = [{ path: task.fragment, content }];
      return openAndFinishInBackground(
        ctx,
        `Score definition of ${task_id}`,
        { kind: "encode", task: task_id },
        async () => {
          console.log("[scoredef] opening PR", { task_id });
          const pr = await openPreTaskSubmission(
            ctx,
            "setup",
            task_id,
            files,
            (branch) =>
              f.openChangePr(owner, repo, {
                branch,
                files,
                message: title,
                title,
                body: envelope ? appendEnvelopeToPrBody(body, envelope) : body,
              }),
          );
          console.log("[scoredef] PR opened", pr.number, pr.html_url);
          return { ...pr, cleanup: "accepted", taskBranch: task_id };
        },
      );
    } catch (e) {
      return { error: `Submission failed: ${(e as Error).message}` };
    }
  },
};

export { scoreDefinitionScore, submitScoreDefinition };
