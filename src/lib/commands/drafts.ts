// Saving a pre-task editor's state as a draft on the viewer's task branch.

import type { FileChange } from "../forge/types.ts";
import {
  parseTaskCsv,
  parseHistoryCsv,
  parseLockCsv,
  findRow,
  CONFIG_PATH,
  HISTORY_PATH,
  LOCK_PATH,
  TASK_PATH,
} from "../campaign-tables.ts";
import { encodingClaimOf } from "../campaign-claim.ts";
import { liveLocks } from "../campaign-reaper.ts";
import { tidyMei } from "../mei-format.ts";
import type { PageModel } from "../mei-facsimile.ts";
import type { LayoutInstruments, LayoutRecord } from "../omr-layout.ts";
import {
  alignmentPath,
  correctedLayoutPath,
  layoutRecordPath,
  omrRecordPath,
} from "../piece-files.ts";
import type { AlignmentChoices, Pin } from "../encoding-align.ts";
import type { DefinitionValue } from "../setup/segment-definitions.ts";
import type { CommandDef, Result } from "./core.ts";
import {
  claimedAnew,
  dropLeftBranch,
  EARLIER_CLAIM,
  keptWorkFiles,
  taskBranch,
} from "./task-branch.ts";
import { alignmentScore, facsimileScore } from "./pre-task.ts";
import { scoreDefinitionScore } from "./score-definition.ts";

/** A pre-task editor's state, as saveDraft takes it. */
export type DraftInput = {
  task_id: string;
  /** A measure or layout correction's pages, or an encoding alignment's with
      corrected boxes. */
  pages?: PageModel[];
  /** The pages are a layout correction's. */
  layout?: boolean;
  /** The layout model's raw output, when detection ran in this session. */
  rawLayout?: LayoutRecord;
  /** The instruments a layout correction named. */
  instruments?: LayoutInstruments;
  /** A score definition task's values of its definition starts. */
  definitions?: DefinitionValue[];
  /** A staff naming's recognition record, when recognition ran in this session. */
  omr?: string;
  /** An encoding alignment's fixed links. */
  pins?: Pin[];
  /** An encoding alignment's file measure edits. */
  fileEdits?: AlignmentChoices["fileEdits"];
  /** An encoding alignment's passages written out again, where chosen by hand. */
  passages?: AlignmentChoices["passages"];
  /**
   * The commit of the task branch the editor's state was loaded from or last
   * saved as; null when there was no branch. The save is refused when the
   * branch has moved since, from another tab or device.
   */
  base?: string | null;
  /** The commit of an earlier save of this editor whose outcome is unknown. */
  tried?: string | null;
};

/**
 * The outcome of saveDraft. `sha` is the task branch's commit that holds this
 * editor's state as last saved, also beside an `error`; `tried`, beside an
 * `error`, the commit the branch may have been moved to all the same.
 * `refused`: saving the same state again fails the same way.
 */
export type DraftResult = Result & {
  sha?: string;
  tried?: string;
  refused?: boolean;
};

const REFUSED_ELSEWHERE: DraftResult = {
  error:
    "The draft was not saved: it was changed in another tab or on another device. Reload the page to continue from that version.",
  refused: true,
};

// Save a pre-task editor's state to the viewer's task branch
// `encode-<task_id>` as the files its submission would carry, so the work
// survives leaving the editor and is kept when the claim expires. A missing
// branch is created from the campaign's head together with its first draft,
// which includes the work kept from expired claims, whose side files the state
// may not repeat: a save that fails leaves no branch behind. A draft is
// saved only while the viewer holds the task's encoding claim: the end of a
// claim deletes the branch, and a later save would bring it back. A branch left
// over from an earlier claim counts as missing and makes way for the draft.
const saveDraft: CommandDef<DraftInput, DraftResult> = {
  id: "campaign.saveDraft",
  version: 1,
  log: "none",
  async run(input, ctx) {
    const { forge: f, owner, repo, viewer } = ctx;
    let sha: string | undefined;
    let tried: string | undefined;
    try {
      const head = await f.getRepoHead(owner, repo);
      const [taskCsv, lockCsv, historyCsv] = await Promise.all(
        [TASK_PATH, LOCK_PATH, HISTORY_PATH].map((path) =>
          f.getRepoFile(owner, repo, path, head.sha),
        ),
      );
      const task = findRow(parseTaskCsv(taskCsv ?? ""), input.task_id, "");
      if (!task) return { error: `Unknown task ${input.task_id}.` };
      const history = parseHistoryCsv(historyCsv ?? "");
      const locks = parseLockCsv(lockCsv ?? "");
      if (claimedAnew(ctx, task.task_id, locks))
        return {
          error: `The draft was not saved: ${EARLIER_CLAIM}`,
          refused: true,
        };
      if (!encodingClaimOf(liveLocks(locks), task.task_id, viewer))
        return {
          error: "The draft was not saved: you do not hold this task.",
          refused: true,
        };
      const branch = await taskBranch(ctx, task.task_id, {
        history,
        locks,
        canPush: head.canPush,
      });
      const { ref } = branch;
      const current = branch.state === "held" ? branch.sha : null;
      if (current !== (input.base ?? null) && current !== input.tried)
        return REFUSED_ELSEWHERE;
      sha = current ?? undefined;
      tried = input.tried ?? undefined;
      const files: FileChange[] = [];
      if (input.definitions) {
        const built = await scoreDefinitionScore(
          ctx,
          task,
          await f.getRepoFile(owner, repo, CONFIG_PATH),
          input.definitions,
          true,
        );
        if ("error" in built)
          return { error: `The draft was not saved: ${built.error}` };
        files.push({ path: task.fragment, content: built.content });
        if (built.record)
          files.push({
            path: alignmentPath(task.fragment),
            content: built.record,
          });
      } else if (input.pins) {
        // `pages` are the alignment's corrected boxes here.
        const aligned = await alignmentScore(
          ctx,
          task,
          await f.getRepoFile(owner, repo, CONFIG_PATH),
          input.pins,
          input,
        );
        files.push(
          { path: task.fragment, content: tidyMei(aligned.score) },
          { path: alignmentPath(task.fragment), content: aligned.record },
        );
      } else if (input.pages) {
        const score = await f.getRepoFile(owner, repo, task.fragment);
        if (score == null) throw new Error(`Could not read ${task.fragment}.`);
        const { content, corrected } = facsimileScore(
          score,
          input.pages,
          Boolean(input.layout),
          input.instruments,
          input.omr,
        );
        files.push({ path: task.fragment, content });
        if (corrected)
          files.push({
            path: correctedLayoutPath(task.fragment),
            content: corrected,
          });
        if (input.rawLayout)
          files.push({
            path: layoutRecordPath(task.fragment),
            content: JSON.stringify(input.rawLayout, null, "\t") + "\n",
          });
        if (input.omr)
          files.push({
            path: omrRecordPath(task.fragment),
            content: input.omr,
          });
      } else return { error: "Nothing to save." };
      if (current === null) {
        const saved = new Set(files.map((file) => file.path));
        for (const file of await keptWorkFiles(ctx, task, history))
          if (!saved.has(file.path)) files.push(file);
        if (branch.state === "left") await dropLeftBranch(ctx, task.task_id);
      }
      // On the branch as it was read: a save from elsewhere in between
      // refuses the update rather than being overwritten.
      sha = await f.commitFiles(
        branch.owner,
        branch.repo,
        files,
        `Draft of ${task.task_id}`,
        {
          ...(current === null
            ? { newBranch: ref, baseSha: head.sha, baseTreeSha: head.treeSha }
            : { branch: ref, baseSha: current }),
          onCommit: (commit) => (tried = commit),
        },
      );
      return { ok: true, message: "Draft saved.", sha };
    } catch (e) {
      const { message } = e as Error;
      if (/\(422 PATCH |already exists/i.test(message))
        return REFUSED_ELSEWHERE;
      return { error: `The draft was not saved: ${message}`, sha, tried };
    }
  },
};

export { saveDraft };
