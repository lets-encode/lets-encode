// What an uploaded encoding proposes for the setup of a
// piece: its movements and sections, the changes of key and meter, the double
// and final barlines, repeats, endings and signs, each at the measure of the
// score its measure was placed in. But for the barlines, the encoding alignment
// leaves these out of the score; the segmentation, the repeats and endings and
// the score definition tasks can start from them.
//
// Pure functions: MEI text and the alignment record in, plain data out. No
// DOM, forge or network access.

import type { MeasureInfo } from "./encoding-align.ts";
import { placedEncoding, type PlacedEncoding } from "./encoding-movements.ts";
import { repeatStructure } from "./encoding-passages.ts";
import {
  dividingBars,
  fileSignOf,
  movementStarts,
} from "./encoding-structure.ts";
import {
  MEASURE_SIGNS,
  withoutIds,
  type DefChangeModel,
  type MeasureSign,
  type ScoreDefModel,
  type ZoneModel,
} from "./mei-facsimile.ts";
import { scoreSegments } from "./mei-segments.ts";
import { elementsNamed, startTags, tagAttribute } from "./mei-xml.ts";

/**
 * A section's name: its `@label`, else its xml:id where that is a name typed
 * by a person ("Walzer1", "Trio_2"), not a generated identifier.
 */
export function sectionNameOf(label: string, id: string): string {
  if (label) return label;
  if (
    !/^\p{Lu}\p{Ll}{2,}(?:[-_ ]?(?:\d{1,2}|\p{Lu}?\p{Ll}+))*$/u.test(id) ||
    /^(?:Section|Mdiv|Measure)[-_ ]?\d*$/.test(id)
  )
    return "";
  return id
    .replace(/[-_ ]+/g, " ")
    .replace(/(\p{L})(\d)/gu, "$1 $2")
    .trim();
}

/** The marks an encoding proposes for a measure of the score. */
export type ProposedMeasure = Pick<
  ZoneModel,
  | "division"
  | "mdivName"
  | "sectionName"
  | "rptStart"
  | "rptEnd"
  | "rptBoth"
  | "barline"
  | "ending"
  | "signs"
> & {
  /** The key and meter that change at the measure; empty for none. */
  change: DefChangeModel;
  /** The staves of an uploaded encoding, by number, whose key it writes there
      apart from the score's; absent for none. */
  keyed?: number[];
  /** Those whose meter it changes there apart from the score's. */
  metered?: number[];
  /** The definition in force at the measure, without ids: an uploaded
      encoding's in its own staves, a transcription's in the score's. */
  scoreDef: ScoreDefModel;
  /** Where a movement starts in a transcription: a definition with what is
      read there. */
  readOver?: (def: ScoreDefModel) => ScoreDefModel;
};

/** The staves `definitions` (DefinitionState.kept) write a key for. */
const keyedStaves = (definitions: string[]): number[] =>
  definitions.flatMap((definition) =>
    [...startTags(definition, "staffDef")].flatMap(({ tag }) =>
      tagAttribute(tag, "keysig") === null
        ? []
        : [Number(tagAttribute(tag, "n"))],
    ),
  );

/** The marks `file` (with an xml:id on every element) carries, per measure. */
function fileMarks(file: string, measures: MeasureInfo[]) {
  const marks = measures.map(
    (): Omit<ProposedMeasure, "change" | "scoreDef"> => ({}),
  );
  const movements = movementStarts(file, measures);
  for (const [m, name] of movements) {
    if (m > 0) marks[m].division = "mdiv";
    if (name) marks[m].mdivName = name;
  }
  // The sections, where every measure lies in one; else the movements alone.
  const read = scoreSegments(file);
  if (read.ok) {
    let at = 0;
    for (const segment of read.segments) {
      if (segment.kind === "section") {
        if (at > 0) marks[at].division ??= "section";
        const name = sectionNameOf(segment.label, segment.id);
        if (name) marks[at].sectionName = name;
      }
      at += segment.measures;
    }
  }
  measures.forEach((measure, m) => {
    const tag = /^<[^>]*>/.exec(file.slice(measure.start, measure.end))![0];
    const [left, right] = [
      tagAttribute(tag, "left"),
      tagAttribute(tag, "right"),
    ];
    const [before, after] = [marks[m - 1], marks[m + 1]];
    if (left === "rptstart") marks[m].rptStart = true;
    if (left === "rptend" && before) before.rptEnd = true;
    if (left === "rptboth" && before) before.rptBoth = true;
    if (right === "rptstart" && after) after.rptStart = true;
    if (right === "rptend") marks[m].rptEnd = true;
    if (right === "rptboth") marks[m].rptBoth = true;
    const ending = measure.ending?.replace(/\.\s*$/, "").trim();
    if (ending) marks[m].ending = ending;
    const signs = new Set<MeasureSign>();
    const inner = file.slice(measure.start, measure.end);
    for (const name of ["repeatMark", "dir"])
      for (const el of elementsNamed(inner, name, true)) {
        const sign = fileSignOf(inner.slice(el.start, el.end));
        if (sign) signs.add(sign);
      }
    if (signs.size) marks[m].signs = MEASURE_SIGNS.filter((s) => signs.has(s));
  });
  // A double repeat takes the place of a repeat end and of the start after it.
  marks.forEach((mark, m) => {
    if (!mark.rptBoth) return;
    delete mark.rptEnd;
    if (marks[m + 1]) delete marks[m + 1].rptStart;
  });
  return marks;
}

/**
 * What the uploaded encoding `placed` proposes for each measure of the score
 * it was aligned with. A mark at a measure of the file that has no place in
 * the score goes to the next measure that has one (a repeat end to the one
 * before), a division not past the division after it; a repeat start or a
 * sign there is left out. Double and final barlines are those of dividingBars,
 * where no repeat ends. A passage the file writes out again proposes the
 * repeat signs and endings the pages print in its place (repeatStructure); the
 * marks of its later times are left out.
 */
export function proposalOf(placed: PlacedEncoding): ProposedMeasure[] {
  const {
    upload: file,
    measures,
    matches,
    passages,
    repeated,
    states,
  } = placed;
  const marks = fileMarks(file, measures);
  for (const m of repeated.keys()) marks[m] = {};
  for (const { start, ends } of repeatStructure(measures, passages)) {
    // A movement repeats from its start without a sign.
    if (start > 0 && marks[start].division !== "mdiv")
      marks[start].rptStart = true;
    for (const [k, { ending, last, repeats }] of ends.entries()) {
      for (const m of ending) marks[m].ending ??= String(k + 1);
      const end = marks[repeated.get(last) ?? last];
      if (repeats && !end.rptBoth) end.rptEnd = true;
    }
  }
  const plain = new Map<ScoreDefModel, ScoreDefModel>();
  const defOf = (def: ScoreDefModel) => {
    if (!plain.has(def)) plain.set(def, withoutIds(def));
    return plain.get(def)!;
  };
  // Per file measure, the first and last score measure it is placed in.
  const first = new Map<number, number>();
  const last = new Map<number, number>();
  matches.forEach((slot, i) => {
    if (!slot) return;
    if (!first.has(slot.measure)) first.set(slot.measure, i);
    last.set(slot.measure, i);
  });
  let inForce = states[0].def;
  const out = matches.map((slot): ProposedMeasure => {
    if (slot) inForce = states[slot.measure]?.def ?? inForce;
    return { change: {}, scoreDef: defOf(inForce) };
  });
  const nextPlaced = (m: number, to = measures.length) => {
    for (let k = m; k < to; k++) if (first.has(k)) return first.get(k)!;
    return null;
  };
  const divides = (m: number) => m === 0 || !!marks[m].division;
  marks.forEach((mark, m) => {
    if (divides(m) || mark.mdivName || mark.sectionName) {
      let to = m + 1;
      while (to < marks.length && !divides(to)) to++;
      const i = nextPlaced(m, to);
      if (i !== null) {
        if (mark.division) out[i].division = mark.division;
        if (mark.mdivName) out[i].mdivName = mark.mdivName;
        if (mark.sectionName) out[i].sectionName = mark.sectionName;
      }
    }
    const single = repeated.has(m)
      ? {}
      : { keyed: keyedStaves(states[m].kept), metered: states[m].metered };
    for (const field of ["keyed", "metered"] as const) {
      const i = single[field]?.length ? nextPlaced(m) : null;
      if (i !== null)
        out[i][field] = [
          ...new Set([...(out[i][field] ?? []), ...single[field]!]),
        ];
    }
    if (!repeated.has(m) && Object.keys(states[m].change).length) {
      const i = nextPlaced(m);
      if (i !== null) {
        const { change } = states[m];
        const earlier = { ...out[i].change };
        if (change.meterSym || change.meterCount) {
          delete earlier.meterSym;
          delete earlier.meterCount;
          delete earlier.meterUnit;
        }
        out[i].change = { ...earlier, ...change };
      }
    }
    if (mark.rptStart && first.has(m)) out[first.get(m)!].rptStart = true;
    if (mark.rptEnd || mark.rptBoth) {
      let k = m;
      while (k >= 0 && !last.has(k)) k--;
      if (k >= 0) {
        const at = out[last.get(k)!];
        if (mark.rptBoth) {
          at.rptBoth = true;
          delete at.rptEnd;
        } else if (!at.rptBoth) at.rptEnd = true;
      }
    }
    if (mark.signs && first.has(m)) out[first.get(m)!].signs = mark.signs;
  });
  const bars = dividingBars(file, measures, matches, repeated);
  matches.forEach((slot, i) => {
    const ending = slot && marks[slot.measure]?.ending;
    if (ending) out[i].ending = ending;
    if (bars.has(i) && !out[i].rptEnd && !out[i].rptBoth)
      out[i].barline = bars.get(i);
  });
  return out;
}

/** The proposal (proposalOf) of the uploaded encoding `upload` as the
    alignment record `record` places it; throws as placedEncoding does. */
export const encodingProposal = (
  upload: string,
  record: string,
): ProposedMeasure[] => proposalOf(placedEncoding(upload, record));
