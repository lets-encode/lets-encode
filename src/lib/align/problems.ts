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
  const { layout, file, alignment } = aligned;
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
        "The pages do not decide which file measures go here, so they have to be checked against the file.",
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

const ORNAMENT: [string, string] = ["ornament", "ornaments"];
const MARKS: Record<string, [one: string, more: string]> = {
  arpeg: ["arpeggio", "arpeggios"],
  dir: ["direction", "directions"],
  dynam: ["dynamic", "dynamics"],
  fermata: ["fermata", "fermatas"],
  hairpin: ["hairpin", "hairpins"],
  mordent: ORNAMENT,
  octave: ["octave line", "octave lines"],
  ornam: ORNAMENT,
  ossia: ["ossia", "ossias"],
  pedal: ["pedal mark", "pedal marks"],
  reh: ["rehearsal mark", "rehearsal marks"],
  slur: ["slur", "slurs"],
  tempo: ["tempo mark", "tempo marks"],
  tie: ["tie", "ties"],
  trill: ORNAMENT,
  turn: ORNAMENT,
};

/** The marks left out of a merged score, by the names of their elements
    (MergeResult.droppedEvents), as "3 marks left out: 1 dynamic, 2 hairpins". */
export function leftOutText(names: string[]): string {
  const count = (words: [string, string] | undefined) => {
    const n = names.filter((name) => MARKS[name] === words).length;
    const [one, more] = words ?? ["other mark", "other marks"];
    return n ? [`${n} ${n === 1 ? one : more}`] : [];
  };
  const listed = [...new Set(Object.values(MARKS)), undefined]
    .flatMap(count)
    .join(", ");
  return `${names.length} ${names.length === 1 ? "mark" : "marks"} left out: ${listed}`;
}

/**
 * What the choice of staves changes in a merged score: the marks moved to the
 * first staff that takes music from the file (`first`), the cross-staff notes
 * and the braces and brackets left out (`droppedGroups`).
 */
export function staffProblems(
  {
    movedEvents,
    crossStaffRemoved,
    neighbourRemoved,
    changedAt,
    droppedGroups = 0,
  }: Pick<
    MergeResult,
    "movedEvents" | "crossStaffRemoved" | "neighbourRemoved" | "changedAt"
  > & { droppedGroups?: number },
  first: string,
): AlignmentProblem[] {
  const out: AlignmentProblem[] = [];
  if (movedEvents)
    out.push({
      text: `${movedEvents} ${movedEvents === 1 ? "mark" : "marks"} moved to ${first}`,
      title:
        "Tempo and rehearsal marks hold for the whole score. Those on staves that are left out now stand on the first staff that comes from the file.",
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
