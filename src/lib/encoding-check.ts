// What the tasks after the upload need of an uploaded encoding beside the MEI
// schema: a score with measures, a score definition that covers its staves,
// and ids that hold together.
//
// Pure functions: MEI text in, a sentence out. No DOM, forge or network
// access.

import { readMeasures, type MeasureInfo } from "./encoding-align.ts";
import { parseScoreDef } from "./mei-facsimile.ts";
import {
  elementsNamed,
  firstElementNamed,
  startTags,
  tagAttribute,
  tagsIn,
} from "./mei-xml.ts";

/** The label of the measure of `measures` around offset `at`; "" outside one. */
export const measureAt = (measures: MeasureInfo[], at: number): string =>
  measures.find((m) => m.start <= at && at < m.end)?.label ?? "";

/** `problem` with the measure around offset `at` in front, where there is one. */
export function inMeasure(
  measures: MeasureInfo[],
  at: number,
  problem: string,
): string {
  const label = measureAt(measures, at);
  return label ? `Measure ${label}: ${problem}` : problem;
}

/** The attributes of MEI's notation that point to elements by `#id`. */
const POINTERS = [
  "startid",
  "endid",
  "plist",
  "corresp",
  "sameas",
  "copyof",
  "stem.sameas",
  "next",
  "prev",
  "join",
  "synch",
  "follows",
  "precedes",
  "when",
  "since",
  "origin.startid",
  "origin.endid",
  "facs",
  "source",
  "resp",
  "hand",
  "decls",
  "data",
  "def",
  "instr",
  "chordref",
  "altsym",
  "head.altsym",
];

/** Notation a multi-measure rest on another staff would replace. */
const SOUNDING = /<(note|mRpt|mRpt2|multiRpt|beatRpt|halfmRpt)\b/;

/**
 * Why a well-formed MEI encoding cannot be used in a campaign, as a sentence
 * that names the measure where it is known; null when it can. The schema is
 * checked apart (mei-check.ts).
 */
export function encodingProblem(mei: string): string | null {
  const measures = readMeasures(mei);
  return (
    kindProblem(mei, measures) ??
    staffProblem(mei, measures) ??
    restProblem(mei, measures) ??
    idProblem(mei, measures)
  );
}

/** Neumes, parts, or no measures. */
function kindProblem(mei: string, measures: MeasureInfo[]): string | null {
  const neumes =
    /<(neume|syllable)\b/.test(mei) ||
    [...startTags(mei, "staffDef")].some(({ tag }) =>
      tagAttribute(tag, "notationtype")?.startsWith("neume"),
    );
  if (neumes) return "The file holds neumes, which are not supported.";
  // The measures of parts would be read as further measures of the score.
  const parts = firstElementNamed(mei, "parts");
  if (parts && /<measure\b/.test(parts.inner))
    return [...startTags(mei, "score")].length
      ? "The file holds parts beside the score. Parts are not supported yet."
      : "The file holds parts and no score. Parts are not supported yet.";
  return measures.length ? null : "The file has no measures.";
}

/**
 * A staff the first score definition does not define, or defines without a
 * clef. The staves of the file are read from that definition and found by
 * their position in it, so they have to be numbered in order. A staff of one
 * line has no pitches and needs no clef.
 */
function staffProblem(mei: string, measures: MeasureInfo[]): string | null {
  const scoreDef = firstElementNamed(mei, "scoreDef", true);
  if (!scoreDef) return "The file has no score definition.";
  const defs = [...elementsNamed(scoreDef.inner, "staffDef", true)];
  if (!defs.length) return "The score definition has no staves.";
  if (defs.some(({ tag }, i) => Number(tagAttribute(tag, "n")) !== i + 1))
    return `The ${defs.length} staves of the score definition are not numbered from 1 in order.`;

  const used = new Set<number>();
  for (const { name, kind, start, attributes } of tagsIn(mei)) {
    if (name !== "staff" || kind === "end") continue;
    const n = attributes?.get("n");
    if (n === undefined)
      return inMeasure(measures, start, "a staff has no number.");
    if (!defs[Number(n) - 1])
      return inMeasure(
        measures,
        start,
        `staff ${n} is not in the first score definition, which has ${defs.length} ${defs.length === 1 ? "staff" : "staves"}.`,
      );
    used.add(Number(n));
  }
  const { staves } = parseScoreDef(mei);
  const bare = defs.findIndex(
    ({ tag, inner }, i) =>
      used.has(i + 1) &&
      staves[i].lines !== 1 &&
      tagAttribute(tag, "clef.shape") === null &&
      !/<clef\b/.test(inner),
  );
  if (bare < 0) return null;
  const { label } = staves[bare];
  return `Staff ${bare + 1}${label ? ` (${label})` : ""} has no clef in the score definition.`;
}

/**
 * A multi-measure rest beside notes. The alignment places such a measure in
 * as many measures as the rest counts, with a rest on every staff.
 */
function restProblem(mei: string, measures: MeasureInfo[]): string | null {
  const mixed = measures.find(
    (m) => m.span > 1 && SOUNDING.test(mei.slice(m.start, m.end)),
  );
  return mixed
    ? inMeasure(
        measures,
        mixed.start,
        `a rest of ${mixed.span} measures stands beside notes on another staff.`,
      )
    : null;
}

/** An xml:id the music uses again, or a reference to an id that is missing. */
function idProblem(mei: string, measures: MeasureInfo[]): string | null {
  const music = mei.indexOf("<music");
  const ids = new Set<string>();
  const references: { at: number; element: string; id: string }[] = [];
  for (const { start, name, attributes } of tagsIn(mei)) {
    const id = attributes?.get("xml:id");
    if (id !== undefined) {
      if (ids.has(id) && start > music)
        return inMeasure(
          measures,
          start,
          `the xml:id "${id}" is used more than once.`,
        );
      ids.add(id);
    }
    if (start < music) continue;
    for (const pointer of POINTERS)
      for (const value of attributes?.get(pointer)?.split(/\s+/) ?? [])
        if (value.startsWith("#"))
          references.push({ at: start, element: name, id: value.slice(1) });
  }
  const missing = references.find(({ id }) => !ids.has(id));
  return missing
    ? inMeasure(
        measures,
        missing.at,
        `<${missing.element}> points to "#${missing.id}", which is not in the file.`,
      )
    : null;
}
