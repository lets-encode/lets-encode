// The problems of an encoding alignment worth a look, each one line.

import {
  emptyBoxes,
  labelRanges,
  type MeasureInfo,
  type Pin,
} from "../encoding-align.ts";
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
          text: `Encoding ${measuresWord(free).toLowerCase()} ${labelRanges(named, free)}: no place on the pages`,
          title:
            "These measures of the encoding are not written into the score. The uploaded file stays in the campaign unchanged.",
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
        "The pages do not decide which encoding measures go here, so they have to be checked against the encoding.",
      measures: alignment.ambiguous,
    });
  const empty = emptyBoxes(file, alignment);
  if (empty.length)
    out.push({
      text: `${measuresWord(empty)} ${labelRanges(layout, empty)}: empty`,
      title:
        "The score holds no music here. If the page has music there, its notes are entered in the encoding task.",
      measures: empty,
    });
  const conflicts = alignment.conflicts.flatMap((c, i) => (c ? [i] : []));
  if (conflicts.length)
    out.push({
      text: `${measuresWord(conflicts)} ${labelRanges(layout, conflicts)}: ${conflicts.length === 1 ? "differs" : "differ"} from the encoding`,
      title:
        "The encoding measure placed here has a break, pickup or other mark the page does not show, or the other way round.",
      measures: conflicts,
    });
  out.push(...unplaced);
  // Counted over the whole file, without the measures.
  for (const problem of staffProblems(
    aligned.merged,
    "the first staff from the encoding",
  ))
    out.push({ ...problem, measures: [] });
  for (const p of aligned.problems)
    out.push({
      text: p.text,
      title: "The score has this error. Correct it before submitting.",
      measures: p.measure === null ? [] : [p.measure],
    });
  return out;
}

/** What to confirm before an alignment is submitted: how many placements are
    not certain, how many measures are empty and, with `unseen`, that the score
    could not be shown; null for nothing. */
export function submitQuestion(
  {
    alignment,
    summary: { empty },
  }: Pick<AlignedEncoding, "alignment" | "summary">,
  unseen = false,
): string | null {
  const uncertain = alignment.ambiguous.length;
  const parts = [
    ...(uncertain
      ? [
          `${uncertain} ${uncertain === 1 ? "placement is" : "placements are"} not certain`,
        ]
      : []),
    ...(empty
      ? [`${empty} ${empty === 1 ? "measure is" : "measures are"} empty`]
      : []),
  ];
  if (unseen) parts.push("the score could not be shown");
  const text = parts.join(", ");
  return text ? `${text[0].toUpperCase()}${text.slice(1)}. Submit?` : null;
}

/** Why the layout measure `box` holds no measure of the encoding. */
const emptyCause = (box: number, pins: Pin[]) =>
  pins.some((pin) => pin.box === box)
    ? "anchored"
    : pins.some((pin) => pin.box > box && pin.slot)
      ? "held"
      : "none";

/**
 * Why the layout measures `boxes` hold no measure of the encoding, `pins`
 * being the anchored ones, a line per cause; with `ways` also what can be done
 * about it.
 */
export function emptyTexts(
  boxes: number[],
  layout: MeasureInfo[],
  pins: Pin[],
  ways: boolean,
): string[] {
  return (["anchored", "held", "none"] as const).flatMap((cause) => {
    const own = boxes.filter((box) => emptyCause(box, pins) === cause);
    if (!own.length) return [];
    const one = own.length === 1;
    const [it, its] = one ? ["it", "its box"] : ["them", "their boxes"];
    const after = pins.filter((pin) => pin.slot && pin.box > own[0]).length;
    const why = {
      anchored: `${one ? "it is" : "they are"} anchored without an encoding measure`,
      held: `the anchored ${after === 1 ? "measure" : "measures"} after ${it} ${after === 1 ? "does" : "do"} not move up`,
      none: "no encoding measure fits there",
    }[cause];
    const other = {
      anchored: "",
      held: `release the anchored ${after === 1 ? "measure" : "measures"} after ${it}`,
      none: `choose an encoding measure for ${it}`,
    }[cause];
    const name = `${measuresWord(own)} ${labelRanges(layout, own)}`;
    if (ways && cause === "anchored")
      return [
        `${name} ${one ? "holds" : "hold"} no encoding measure. If the page has music there, leave ${it}: the notes are entered in the encoding task. If not, remove ${its} with "Correct boxes".`,
      ];
    return [
      `${name} ${one ? "is" : "are"} empty because ${why}.` +
        (ways
          ? ` Remove ${its} with "Correct boxes" if the page has no measure there, or ${other}.`
          : ""),
    ];
  });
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
        "Tempo and rehearsal marks hold for the whole score. Those on staves that are left out now stand on the first staff that comes from the encoding.",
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
        "A brace or bracket of the encoding is kept only where all its staves are used and stand next to each other in the same order.",
      measures: [],
    });
  return out;
}
