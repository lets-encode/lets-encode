// The problems of an encoding alignment worth a look, each one line.

import { labelRanges } from "../encoding-align.ts";
import type { AlignedEncoding } from "../encoding-merge.ts";

export interface AlignmentProblem {
  text: string;
  title: string;
  /** The layout measures it concerns, highlighted when it is shown. */
  measures: number[];
}

/** The fewest equal measures in a row that count as a passage written twice. */
const PASSAGE_MIN = 3;

/**
 * The first passage the uploaded file writes out a second time directly after
 * the first, as the indices of the equal measures. A passage has as many
 * different measures, so that a run of rests or an unchanging accompaniment is
 * none. The second time may break
 * off early: at any measure where the passage stands between repeat signs, else
 * in its last two, as before a second ending. Null when there is none.
 */
function writtenTwice({
  upload,
  file,
}: AlignedEncoding): { first: number[]; second: number[] } | null {
  const contents = file.map(({ start, end }) =>
    upload
      .slice(start, end)
      .replace(/^<[^>]*>/, "")
      .replace(/\s(?:xml:id|startid|endid|plist|corresp)="[^"]*"/g, "")
      .replace(/\s+/g, " "),
  );
  for (let second = PASSAGE_MIN; second < file.length; second++)
    for (let first = 0; first <= second - PASSAGE_MIN; first++) {
      const length = second - first;
      if (new Set(contents.slice(first, second)).size < PASSAGE_MIN) continue;
      let equal = 0;
      while (
        equal < length &&
        second + equal < file.length &&
        contents[first + equal] === contents[second + equal]
      )
        equal++;
      const repeated = file[first].rptStart && file[second - 1].rptEnd;
      if (equal >= PASSAGE_MIN && (repeated || length - equal <= 2)) {
        const run = (at: number) =>
          Array.from({ length: equal }, (_, k) => at + k);
        return { first: run(first), second: run(second) };
      }
    }
  return null;
}

const measuresWord = (list: number[]) =>
  list.length === 1 ? "Measure" : "Measures";

/**
 * The problems of `aligned`; `held` are the file measures some layout measure
 * holds. Of a file that does not fit the pages only a passage written out
 * twice is given, placed or not, since it can be the cause.
 */
export function alignmentProblems(
  aligned: AlignedEncoding,
  held: Set<number>,
): AlignmentProblem[] {
  const { layout, file, alignment, staffMap, staffCount } = aligned;
  const out: AlignmentProblem[] = [];
  const different = aligned.summary.kind === "different";
  const free = file.flatMap((_, i) => (held.has(i) ? [] : [i]));
  const twice = free.length ? writtenTwice(aligned) : null;
  if (twice && (different || twice.second.some((i) => held.has(i)))) {
    const second = new Set(twice.second);
    out.push({
      text: `File measures ${labelRanges(file, twice.second)} repeat file measures ${labelRanges(file, twice.first)}`,
      title:
        "The file writes this passage out twice. Where the pages print it once with a repeat sign, take the second one out of the file, measure by measure, or fix the measure after it to its place.",
      measures: alignment.matches.flatMap((slot, i) =>
        slot && second.has(slot.measure) ? [i] : [],
      ),
    });
  }
  if (different) return out;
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
  if (free.length)
    out.push({
      text: `File ${measuresWord(free).toLowerCase()} ${labelRanges(file, free)}: no place on the pages`,
      title:
        "These measures of the file are left out of the score. The uploaded file stays in the campaign unchanged.",
      measures: [],
    });
  if (staffMap.length !== staffCount)
    out.push({
      text: `The file has ${staffMap.length} staves, the pages ${staffCount}`,
      title:
        "The file's staves go to the page's staves from the top down or, where the pages name their instruments, to the staves with the same clef and the same place in a brace; staves without a counterpart stay empty or are left out.",
      measures: [],
    });
  const { movedEvents, crossStaffRemoved, neighbourRemoved, droppedGroups } =
    aligned.merged;
  if (movedEvents)
    out.push({
      text: `${movedEvents} ${movedEvents === 1 ? "mark" : "marks"} moved to the first staff from the file`,
      title:
        "Tempo, rehearsal marks, directions and dynamics on staves that are left out now stand on the first staff that comes from the file.",
      measures: [],
    });
  const crossStaff = crossStaffRemoved + neighbourRemoved;
  if (crossStaff)
    out.push({
      text: `${crossStaff} cross-staff ${crossStaff === 1 ? "note" : "notes"} returned to ${crossStaff === 1 ? "its" : "their"} own staff`,
      title:
        "These notes, chords, rests or beams were drawn on a staff that is left out or no longer next to theirs, so they stay on their own staff.",
      measures: [],
    });
  if (droppedGroups)
    out.push({
      text: `${droppedGroups} ${droppedGroups === 1 ? "brace or bracket" : "braces or brackets"} left out`,
      title:
        "A brace or bracket of the file is kept only where all its staves are used and stand next to each other in the same order.",
      measures: [],
    });
  for (const p of aligned.problems)
    out.push({
      text: p.text,
      title:
        "The merged score names something it does not contain. Submit is held until this is fixed.",
      measures: p.measure === null ? [] : [p.measure],
    });
  return out;
}
