// Joining a submitted score with the campaign's: the score the campaign
// automation checks and commits, which the app assembles the same way before it
// submits.

import { knownLocator, segmentOfLocator } from "./campaign-graph.ts";
import type { TaskRow } from "./campaign-tables.ts";
import { movementStavesOf, withMovementStaves } from "./encoding-align.ts";
import { UPLOAD_APPLICATION } from "./encoding-merge.ts";
import { replaceMeiHead } from "./mei-facsimile.ts";
import { tidyMei } from "./mei-format.ts";
import { spliceSegment } from "./mei-page-splice.ts";
import { divisionContents } from "./mei-segments.ts";
import {
  applicationsIn,
  recordApplications,
  recordContribution,
  type Contribution,
} from "./mei-provenance.ts";
import { firstElementNamed, startTags, tagAttribute } from "./mei-xml.ts";
import { mergeSetupSubmission } from "./segment-submission.ts";

/** The files a score definition task of a piece with an uploaded encoding is
    merged from. */
export interface EncodingFiles {
  /** The uploaded encoding, as the campaign holds it. */
  upload: string;
  /** The campaign's alignment record (`alignment.json`). */
  record: string;
  /** The alignment record of the submission, of which only the staves per
      movement are taken; null when it has none. */
  submitted: string | null;
}

/**
 * The alignment record the accepted score definition of the movement with xml:id
 * `movement` commits: the campaign's with the staves the submission chose for
 * the movement, which the merged score `mei` has.
 */
export function acceptedRecord(
  mei: string,
  movement: string,
  { record, submitted }: EncodingFiles,
): string {
  const at = divisionContents(mei).get(movement)?.[0];
  const first = at && startTags(mei.slice(at.from, at.to), "measure").next();
  const id = (first?.value && tagAttribute(first.value.tag, "xml:id")) ?? "";
  const chosen = movementStavesOf(submitted)[id];
  return withMovementStaves(record, {
    ...movementStavesOf(record),
    ...(chosen ? { [id]: chosen } : {}),
  });
}

/**
 * The campaign score a submitted encoding of `task` makes, as the campaign
 * automation assembles it for its schema check and its commit: for a segment
 * task (`segment-<xml:id>`), the segment of `forkMei` spliced into `baseMei`
 * (spliceSegment); for a segmentation, repeats and endings or score definition
 * task, the merge of segment-submission.ts (mergeSetupSubmission), which keeps
 * the header of `baseMei` and, for a score definition, merges the piece's
 * uploaded encoding (`encoding`); otherwise `forkMei` with the header of
 * `baseMei`. Of the fork's header only the applications the app itself records
 * are carried over: the Musibot recognition models and the uploaded encoding.
 * Then `contributions` are recorded in the header, in order, and the score is
 * tidied (tidyMei). Throws when the campaign has no score at the task's
 * fragment, when the part cannot be joined (a BaseScoreError when the
 * campaign's score is at fault), for a measure correction of a piece that has
 * tasks of its segments, and for a locator that addresses nothing.
 */
export function assembleSubmission({
  task,
  tasks,
  baseMei,
  forkMei,
  contributions,
  encoding = null,
}: {
  task: TaskRow;
  tasks: TaskRow[];
  /** The campaign's score. */
  baseMei: string | null;
  forkMei: string;
  contributions: Contribution[];
  encoding?: EncodingFiles | null;
}): string {
  if (baseMei == null)
    throw new Error(`${task.fragment} is missing from the campaign.`);
  let mei = forkMei;
  const segment = segmentOfLocator(task.locator);
  const merged = mergeSetupSubmission(
    task.locator,
    baseMei,
    forkMei,
    encoding && {
      upload: encoding.upload,
      record: encoding.record,
      staves: movementStavesOf(encoding.submitted),
    },
  );
  if (merged !== null) {
    mei = merged;
  } else if (segment !== null) {
    mei = spliceSegment(baseMei, forkMei, segment);
  } else {
    // The fork's file replaces the campaign's score.
    if (!knownLocator(task.locator))
      throw new Error(
        `The locator "${task.locator}" of ${task.task_id} addresses no part of the score.`,
      );
    // Once a piece has segment tasks, its measures stay as these were planned
    // for.
    if (
      task.locator === "measure-zones" &&
      tasks.some(
        (t) =>
          t.fragment === task.fragment && segmentOfLocator(t.locator) !== null,
      )
    )
      throw new Error(
        `The measures of ${task.fragment} cannot change once the piece is divided into segments.`,
      );
    const head = firstElementNamed(baseMei, "meiHead");
    if (head)
      mei = replaceMeiHead(forkMei, baseMei.slice(head.start, head.end));
  }
  mei = recordApplications(
    mei,
    applicationsIn(forkMei).filter(
      ({ name }) =>
        /^Musibot [\w.-]+ [\w.-]+$/.test(name) || name === UPLOAD_APPLICATION,
    ),
  );
  for (const contribution of contributions)
    mei = recordContribution(mei, contribution);
  return tidyMei(mei);
}
