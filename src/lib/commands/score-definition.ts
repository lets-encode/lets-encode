// The score definition task (`scoredef`): submitting its score definitions.

import {
  parseTaskCsv,
  findRow,
  CONFIG_PATH,
  TASK_PATH,
} from "../campaign-tables.ts";
import type { TaskRow } from "../campaign-tables.ts";
import { pieceFieldForPath } from "../coordinator-policy.ts";
import { withMovementStaves, type MovementStaves } from "../encoding-align.ts";
import { sourcesOf, withoutSources } from "../encoding-movements.ts";
import {
  buildFacsimileMei,
  parseFacsimileMei,
  type FacsimileModel,
} from "../mei-facsimile.ts";
import { tidyMei } from "../mei-format.ts";
import { alignmentPath } from "../piece-files.ts";
import { mergeSetupSubmission } from "../segment-submission.ts";
import {
  definitionStarts,
  movementIdOf,
  withDefinitions,
  type DefinitionValue,
  type MovementStart,
} from "../setup/segment-definitions.ts";
import type { CommandContext, CommandDef, Result } from "./core.ts";
import { muteOnce } from "./change-request.ts";
import { readEncoding } from "./pre-task.ts";
import { submitSetup } from "./setup-submission.ts";
import { readTableFiles } from "./tables.ts";

/** The staves of the uploaded encoding that `definitions` choose, per movement
    of the score, whose movements start at `movements`. */
const chosenStaves = (
  movements: MovementStart[],
  definitions: DefinitionValue[],
  model: FacsimileModel,
): MovementStaves =>
  Object.fromEntries(
    definitions.flatMap((value) => {
      const start = movements.find((s) => s.measure === value.measure);
      return value.kind === "movement" && start
        ? [[movementIdOf(start, model), sourcesOf(value.scoreDef)]]
        : [];
    }),
  );

/**
 * The score with its definitions set from `definitions`, built on the
 * campaign's current score (the pages and the header are the parsed ones),
 * then merged into the campaign's score as the coordinator merges it
 * (mergeSetupSubmission). An error when a definition's value is missing, a
 * change changes nothing, or the merge refuses. A `draft` is the built score
 * without the merge, a change that changes nothing left without values: the
 * editor reads its definitions back from it in any state it was saved in.
 *
 * For a piece with an uploaded encoding, `record` is the alignment record with
 * the staves the definitions choose, and the merge writes the encoding's
 * notation; null for any other piece. `recordChanged`: it differs from the
 * campaign's.
 */
async function scoreDefinitionScore(
  ctx: CommandContext,
  task: TaskRow,
  configYaml: string | null,
  definitions: DefinitionValue[],
  draft = false,
): Promise<
  | { content: string; record: string | null; recordChanged: boolean }
  | { error: string }
> {
  if (task.locator !== "scoredef")
    return { error: `${task.task_id} is no score definition task.` };
  const path = pieceFieldForPath(configYaml, task.fragment, "encoding");
  const [current, uploaded] = await Promise.all([
    ctx.forge.getRepoFile(ctx.owner, ctx.repo, task.fragment),
    path ? readEncoding(ctx, task, path) : null,
  ]);
  if (current == null) return { error: `Could not read ${task.fragment}.` };
  const parsed = parseFacsimileMei(current);
  const found = definitionStarts(current, parsed.pages);
  if ("error" in found) return { error: found.error };
  const model = withDefinitions(
    parsed,
    found.movements,
    definitions.map((value) =>
      value.kind === "movement"
        ? { ...value, scoreDef: withoutSources(value.scoreDef) }
        : value,
    ),
    draft,
  );
  if ("error" in model) return { error: model.error };
  const fork = tidyMei(buildFacsimileMei(model, { withBreaks: true }));
  const encoding = uploaded && {
    ...uploaded,
    staves: chosenStaves(found.movements, definitions, parsed),
  };
  const record =
    encoding && withMovementStaves(encoding.record, encoding.staves);
  const recordChanged = record !== null && record !== uploaded?.record;
  if (draft) return { content: fork, record, recordChanged };
  try {
    const merged = mergeSetupSubmission(task.locator, current, fork, encoding);
    return { content: merged ?? fork, record, recordChanged };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

// Submit the full definition of each movement that has one of its own, and
// the changes of key and meter with their places, as the campaign's score rebuilt
// with them, and for a piece with an uploaded encoding the staves chosen per
// movement in the alignment record. The coordinator takes from the submission
// only the definitions and these staves. The validation subtask reviews the entered values.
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
    try {
      await muteOnce(ctx);
      const { files } = await readTableFiles(ctx);
      const task = findRow(parseTaskCsv(files[TASK_PATH] ?? ""), task_id, "");
      if (!task) return { error: `Unknown task ${task_id}.` };
      const built = await scoreDefinitionScore(
        ctx,
        task,
        files[CONFIG_PATH],
        definitions,
      );
      if ("error" in built)
        return { error: `Submission failed: ${built.error}` };
      const { content, record, recordChanged } = built;
      return await submitSetup(
        ctx,
        {
          task_id,
          branchPrefix: "setup",
          label: `Score definition of ${task_id}`,
          title: `Set the score definition (${task_id})`,
          body: "Opened from the score definition editor.",
          score: { path: task.fragment, content },
          sideFiles: recordChanged
            ? [{ path: alignmentPath(task.fragment), content: record! }]
            : [],
        },
        envelope,
      );
    } catch (e) {
      return { error: `Submission failed: ${(e as Error).message}` };
    }
  },
};

export { scoreDefinitionScore, submitScoreDefinition };
