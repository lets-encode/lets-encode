// A segment's score definition task (`scoredef-<segment id>`): submitting
// the score definitions that start in the segment.

import type { FileChange } from "../forge/types.ts";
import { parseTaskCsv, findRow, TASK_PATH } from "../campaign-tables.ts";
import type { TaskRow } from "../campaign-tables.ts";
import { scoreDefSegmentOfLocator, segmentName } from "../campaign-graph.ts";
import { appendEnvelopeToPrBody } from "../command-envelope.ts";
import { buildFacsimileMei, parseFacsimileMei } from "../mei-facsimile.ts";
import { checkMei } from "../mei-check.ts";
import { tidyMei } from "../mei-format.ts";
import { mergeSetupSubmission } from "../segment-submission.ts";
import {
  segmentDefinitionStarts,
  withSegmentDefinitions,
  type DefinitionValue,
} from "../setup/segment-definitions.ts";
import type { CommandContext, CommandDef, Result } from "./core.ts";
import { muteOnce, openAndFinishInBackground } from "./change-request.ts";
import { openPreTaskSubmission } from "./pre-task.ts";

/**
 * The score with the definitions that start in the task's segment set from
 * `definitions`, built on the campaign's current score (every other value
 * of the score — the other movements' definitions, the other changes, the
 * pages, the header — is the parsed one), then merged into the campaign's
 * score as the coordinator merges it (mergeSetupSubmission). An error when
 * the segment or a definition's value is missing, a change changes
 * nothing, or the merge refuses. A `draft` is the built score without the
 * merge, a change that changes nothing left without values: the editor
 * reads its definitions back from it in any state it was saved in.
 */
async function scoreDefinitionScore(
  ctx: CommandContext,
  task: TaskRow,
  definitions: DefinitionValue[],
  draft = false,
): Promise<{ content: string } | { error: string }> {
  const { forge: f, owner, repo } = ctx;
  const segment = scoreDefSegmentOfLocator(task.locator);
  if (segment === null)
    return { error: `${task.task_id} is no score definition task.` };
  const current = await f.getRepoFile(owner, repo, task.fragment);
  if (current == null) return { error: `Could not read ${task.fragment}.` };
  const parsed = parseFacsimileMei(current);
  const found = segmentDefinitionStarts(
    current,
    parsed.pages,
    segment,
    segmentName(segment),
  );
  if ("error" in found) return { error: found.error };
  const model = withSegmentDefinitions(
    parsed,
    found.starts,
    definitions,
    draft,
  );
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

// Score definition of a segment: submit the full definition of the movement
// the segment starts, and the key and meter of each marked change in it, as
// the campaign's score rebuilt with them. The coordinator takes from the
// submitted score only the definitions that start in the task's segment.
// The validation subtask reviews the entered values.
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
