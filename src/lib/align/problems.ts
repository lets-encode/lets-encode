// The problems of an encoding alignment worth a look, each one line.

import { labelRanges } from "../encoding-align.ts";
import type { AlignedEncoding, MergeResult } from "../encoding-merge.ts";

export interface AlignmentProblem {
  text: string;
  title: string;
  /** The layout measures it concerns, highlighted when it is shown. */
  measures: number[];
  /** The file measures without a place, which can be left out of the file. */
  unplaced?: number[];
}

const measuresWord = (list: number[]) =>
  list.length === 1 ? "Measure" : "Measures";

/**
 * The problems of `aligned`; `held` are the file measures some layout measure
 * holds, `named` the file's measures with the labels to show. Of a file that
 * does not fit the pages only the file measures without
 * a place are given.
 */
export function alignmentProblems(
  aligned: AlignedEncoding,
  held: Set<number>,
  named = aligned.file,
): AlignmentProblem[] {
  const { layout, file, alignment, staffMap, staffCount } = aligned;
  const out: AlignmentProblem[] = [];
  const free = file.flatMap((_, i) => (held.has(i) ? [] : [i]));
  const unplaced: AlignmentProblem[] = free.length
    ? [
        {
          text: `File ${measuresWord(free).toLowerCase()} ${labelRanges(named, free)}: no place on the pages`,
          title:
            "These measures of the file are not written into the score. The uploaded file stays in the campaign unchanged.",
          measures: [],
          unplaced: free,
        },
      ]
    : [];
  if (aligned.summary.kind === "different") return unplaced;
  if (alignment.ambiguous.length)
    out.push({
      text: `${measuresWord(alignment.ambiguous)} ${labelRanges(layout, alignment.ambiguous)}: placement not certain`,
      title:
        "The pages do not decide which file measures go here. Check them against the file and fix a measure where it is wrong.",
      measures: alignment.ambiguous,
    });
  const conflicts = alignment.conflicts.flatMap((c, i) => (c ? [i] : []));
  if (conflicts.length)
    out.push({
      text: `${measuresWord(conflicts)} ${labelRanges(layout, conflicts)}: ${conflicts.length === 1 ? "differs" : "differ"} from the file`,
      title:
        "The file measure placed here has a break, pickup or other mark the page does not show, or the other way round.",
      measures: conflicts,
    });
  out.push(...unplaced);
  if (staffMap.length !== staffCount)
    out.push({
      text: `The file has ${staffMap.length} staves, the pages ${staffCount}`,
      title:
        "The file's staves go to the page's staves from the top down or, where the pages name their instruments, to the staves with the same clef and the same place in a brace; staves without a counterpart stay empty or are left out.",
      measures: [],
    });
  // Counted over the whole file, without the measures.
  for (const problem of staffProblems(
    aligned.merged,
    "the first staff from the file",
  ))
    out.push({ ...problem, measures: [] });
  for (const p of aligned.problems)
    out.push({
      text: p.text,
      title:
        "The merged score names something it does not contain. Submit is held until this is fixed.",
      measures: p.measure === null ? [] : [p.measure],
    });
  return out;
}

/**
 * What the choice of staves changes in a merged score: the marks moved to the
 * first staff that takes music from the file (`first`), the cross-staff notes
 * and the groups left out.
 */
export function staffProblems(
  {
    movedEvents,
    crossStaffRemoved,
    neighbourRemoved,
    droppedGroups,
    changedAt,
  }: Pick<
    MergeResult,
    | "movedEvents"
    | "crossStaffRemoved"
    | "neighbourRemoved"
    | "droppedGroups"
    | "changedAt"
  >,
  first: string,
): AlignmentProblem[] {
  const out: AlignmentProblem[] = [];
  if (movedEvents)
    out.push({
      text: `${movedEvents} ${movedEvents === 1 ? "mark" : "marks"} moved to ${first}`,
      title:
        "Tempo, rehearsal marks, directions and dynamics on staves that are left out now stand on the first staff that comes from the file.",
      measures: changedAt.moved,
    });
  const crossStaff = crossStaffRemoved + neighbourRemoved;
  if (crossStaff)
    out.push({
      text: `${crossStaff} cross-staff ${crossStaff === 1 ? "note" : "notes"} returned to ${crossStaff === 1 ? "its" : "their"} own staff`,
      title:
        "These notes, chords, rests or beams were drawn on a staff that is left out or no longer next to theirs, so they stay on their own staff.",
      measures: changedAt.crossStaff,
    });
  if (droppedGroups)
    out.push({
      text: `${droppedGroups} ${droppedGroups === 1 ? "brace or bracket" : "braces or brackets"} left out`,
      title:
        "A brace or bracket of the file is kept only where all its staves are used and stand next to each other in the same order.",
      measures: [],
    });
  return out;
}
