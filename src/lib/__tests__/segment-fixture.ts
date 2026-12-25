// What the tests of the setup and encoding tasks share: a score accepted by
// the coordinator, checked, taken apart and given notes.

import assert from "node:assert/strict";
import { validateMei } from "../../../scripts/mei-validate.ts";
import type { ParsedFacsimile, ZoneModel } from "../mei-facsimile.ts";
import { tidyMei } from "../mei-format.ts";
import { spliceSegment } from "../mei-page-splice.ts";
import { divisionContents, scoreSegments } from "../mei-segments.ts";
import { definitionLocator } from "../campaign-graph.ts";
import { mergeScoreDefinition } from "../segment-submission.ts";
import { assembleSubmission } from "../submission-assembly.ts";
import { taskTable } from "./tables-fixture.ts";

export const FRAGMENT = "sources/score.mei";

/** The campaign score after the coordinator accepts `forkMei` for the task at `locator`. */
export const accepted = (
  baseMei: string,
  forkMei: string,
  locator: string,
  encoding: Parameters<typeof assembleSubmission>[0]["encoding"] = null,
) =>
  assembleSubmission({
    task: taskTable(`P1,,${FRAGMENT},${locator}`)[0],
    tasks: [],
    baseMei,
    forkMei,
    contributions: [],
    encoding,
  });

/** The xml:ids of the movements of `mei`, in score order. */
export const movementsOf = (mei: string): string[] => {
  const read = scoreSegments(mei);
  assert.ok(read.ok);
  return [...new Set(read.segments.map((s) => s.mdiv))];
};
/** The definitions of every movement of `forkMei` merged into `baseMei`, one
    movement after the other as their tasks are accepted. */
export const mergeDefinitions = (
  baseMei: string,
  forkMei: string,
  encoding: Parameters<typeof mergeScoreDefinition>[3] = null,
): string =>
  movementsOf(baseMei).reduce(
    (mei, id) => mergeScoreDefinition(mei, forkMei, id, encoding),
    baseMei,
  );
/** The campaign score after the coordinator accepts `forkMei` for the score
    definition of every movement, one after the other. */
export const acceptedDefinitions = (
  baseMei: string,
  forkMei: string,
  encoding: Parameters<typeof accepted>[3] = null,
): string =>
  movementsOf(baseMei).reduce(
    (mei, id) => accepted(mei, forkMei, definitionLocator(id), encoding),
    baseMei,
  );

/** Throws unless `mei` passes the MEI schema check (loadMeiValidator first) and holds each xml:id once. */
export async function assertValid(mei: string, label: string): Promise<void> {
  const check = await validateMei(mei);
  assert.ok(check.ok, `${label}: ${check.error}`);
  const ids = [...mei.matchAll(/\bxml:id="([^"]*)"/g)].map((m) => m[1]);
  const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(twice, [], `${label}: xml:ids held twice`);
}

/** The measures of a model in score order. */
export const zonesOf = (model: ParsedFacsimile): ZoneModel[] =>
  model.pages.flatMap((page) => page.zones);

/** How many staves each measure of `mei` has, in order. */
export const staffCounts = (mei: string) =>
  [...mei.matchAll(/<measure\b[\s\S]*?<\/measure>/g)].map(
    ([m]) => (m.match(/<staff\b/g) ?? []).length,
  );

/** The content of the element `id` in `mei`. */
const contentOf = (mei: string, id: string) => {
  const [found] = divisionContents(mei).get(id) ?? [];
  return mei.slice(found.from, found.to);
};
/** The content of segment `id` of `mei`. */
export const segmentContent = (mei: string, id: string) => {
  const read = scoreSegments(mei);
  assert.ok(read.ok);
  return contentOf(mei, read.segments.find((s) => s.id === id)!.content);
};
/** `mei` with the seed rests of segment `id` replaced by notes, spliced as an encoding. */
export const encoded = (mei: string, id: string) => {
  const content = segmentContent(mei, id);
  const notes = content.replace(
    /<mRest\b[^>]*\/>/g,
    '<note dur="1" oct="4" pname="c"/>',
  );
  return tidyMei(spliceSegment(mei, mei.replace(content, notes), id));
};
