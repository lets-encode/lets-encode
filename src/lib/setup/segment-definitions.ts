// The score definitions that start in one larger segment, as the score
// definition task of the segment (`scoredef-<segment id>`) edits them: the
// full definition of a movement where the segment is the first of its
// movement, and a change of key signature and time signature at each marked
// measure in it. Pure functions: MEI text and models in, plain objects out.

import {
  scoreDefinitions,
  type DefChangeModel,
  type FacsimileModel,
  type PageModel,
  type ParsedFacsimile,
  type ScoreDefModel,
} from "../mei-facsimile.ts";
import type { ProposedMeasure } from "../encoding-proposal.ts";
import { scoreSegments, type ScoreSegment } from "../mei-segments.ts";

/** The key signature and time signature, with the value conventions of ScoreDefModel. */
export type KeyMeter = Pick<
  ScoreDefModel,
  "keysig" | "meterCount" | "meterUnit" | "meterSym"
>;

/** A score definition that starts in the segment. */
export type DefinitionStart = {
  /** The ordinal of the measure it starts at, over the zones of all pages
      (the keys of FacsimileModel.movementDefs and defChanges). */
  measure: number;
  /** That measure's number. */
  label: string;
  /** The number of the movement it lies in, from 1. */
  movement: number;
  /** That measure's page and its zone on the page (indexes). */
  at: { page: number; zone: number };
} & (
  | {
      kind: "movement";
      /** The definition the score holds for the movement. */
      scoreDef: ScoreDefModel;
    }
  | {
      kind: "change";
      /** The values the score holds for the change. */
      change: DefChangeModel;
      /** The key and meter in force before the measure in the score. */
      before: KeyMeter;
      /** The definition of the movement the change lies in. */
      movementDef: ScoreDefModel;
    }
);

/** A definition start's values as the score definition task submits them. */
export type DefinitionValue = { measure: number } & (
  | { kind: "movement"; scoreDef: ScoreDefModel }
  | { kind: "change"; change: DefChangeModel }
);

export const keyMeterOf = (def: KeyMeter): KeyMeter => ({
  keysig: def.keysig,
  meterCount: def.meterCount,
  meterUnit: def.meterUnit,
  meterSym: def.meterSym,
});

/** The key and meter in force after a change with `change`'s values. */
export function appliedChange(
  before: KeyMeter,
  change: DefChangeModel,
): KeyMeter {
  const keysig = change.keysig ?? before.keysig;
  if (change.meterSym)
    return {
      keysig,
      meterCount: change.meterSym === "cut" ? "2" : "4",
      meterUnit: change.meterSym === "cut" ? "2" : "4",
      meterSym: change.meterSym,
    };
  if (change.meterCount !== undefined || change.meterUnit !== undefined)
    return {
      keysig,
      meterCount: change.meterCount ?? before.meterCount,
      meterUnit: change.meterUnit ?? before.meterUnit,
      meterSym: "",
    };
  return { ...keyMeterOf(before), keysig };
}

/**
 * The values a change writes to go from `before` to `after`: the key where
 * it differs, and the time signature where it differs, whole (a symbol, or
 * the beats with the beat unit). Empty when nothing differs.
 */
export function changeValues(
  before: KeyMeter,
  after: KeyMeter,
): DefChangeModel {
  const change: DefChangeModel = {};
  if (after.keysig !== before.keysig) change.keysig = after.keysig;
  const count = after.meterCount.trim();
  const meterDiffers =
    after.meterSym !== before.meterSym ||
    (!after.meterSym &&
      (count !== before.meterCount || after.meterUnit !== before.meterUnit));
  if (meterDiffers && after.meterSym) change.meterSym = after.meterSym;
  else if (meterDiffers) {
    change.meterCount = count;
    change.meterUnit = after.meterUnit;
  }
  return change;
}

/**
 * The score definitions that start in the larger segment `segmentId` of
 * `mei` (scoreSegments), in score order, with their values (scoreDefinitions);
 * `pages` are the score's pages as parseFacsimileMei reads them, `name` the
 * segment's name from its id, which messages use for a segment without a
 * label. An error
 * when the segments cannot be read, the score has no such segment, or no
 * score definition starts in it.
 */
export function segmentDefinitionStarts(
  mei: string,
  pages: PageModel[],
  segmentId: string,
  name: string,
): { segment: ScoreSegment; starts: DefinitionStart[] } | { error: string } {
  const segments = scoreSegments(mei);
  if (!segments.ok)
    return { error: "The movements and sections of the score cannot be read." };
  const segment = segments.segments.find((s) => s.id === segmentId);
  if (!segment) return { error: `The score has no ${name}.` };
  const zones = pages.flatMap((page, p) =>
    page.zones.map((zone, z) => ({
      label: zone.label,
      at: { page: p, zone: z },
    })),
  );
  const wanted = new Set(segment.definitions.filter(Boolean));
  const starts: DefinitionStart[] = [];
  let movement = 0;
  let movementDef: ScoreDefModel | null = null;
  let inForce: KeyMeter | null = null;
  for (const start of scoreDefinitions(mei)) {
    const zone = zones[start.measure];
    if (!zone) break;
    const place = { measure: start.measure, ...zone };
    if (start.kind === "movement") {
      movement++;
      movementDef = start.scoreDef;
      inForce = keyMeterOf(start.scoreDef);
      if (wanted.has(start.id))
        starts.push({
          kind: "movement",
          movement,
          scoreDef: start.scoreDef,
          ...place,
        });
    } else if (movementDef && inForce) {
      if (wanted.has(start.id))
        starts.push({
          kind: "change",
          movement,
          change: start.change,
          before: inForce,
          movementDef,
          ...place,
        });
      inForce = appliedChange(inForce, start.change);
    }
  }
  if (!starts.length)
    return {
      error: `No score definition starts in ${segment.label || name}.`,
    };
  return { segment, starts };
}

/**
 * `starts` with the values of the piece's uploaded encoding (`proposal`, per
 * measure) where the score `model` has none of its own: a movement after the
 * first without a definition of its own opens with the definition in force
 * there in the encoding, its staves keeping their ids, and a change without
 * values with the change at its measure. A definition for another number of
 * staves is not taken.
 */
export function withProposedValues(
  starts: DefinitionStart[],
  model: FacsimileModel,
  proposal: ProposedMeasure[],
): DefinitionStart[] {
  return starts.map((start) => {
    const proposed = proposal[start.measure];
    if (!proposed) return start;
    if (start.kind === "change")
      return Object.keys(start.change).length
        ? start
        : { ...start, change: { ...proposed.change } };
    const { staves } = start.scoreDef;
    if (
      start.measure === 0 ||
      model.movementDefs?.[start.measure] ||
      proposed.scoreDef.staves.length !== staves.length
    )
      return start;
    return {
      ...start,
      scoreDef: {
        ...proposed.scoreDef,
        staves: proposed.scoreDef.staves.map((staff, i) =>
          staves[i].id ? { ...staff, id: staves[i].id } : { ...staff },
        ),
      },
    };
  });
}

/** A definition start's name in the step list: "Movement 2 · measure 1",
    "Key / time signature · measure 45". */
export const startName = (start: DefinitionStart): string =>
  `${start.kind === "movement" ? `Movement ${start.movement}` : "Key / time signature"} · measure ${start.label}`;

/** The refusal of a change that changes nothing. */
export const emptyChangeProblem = (label: string): string =>
  `Measure ${label}: enter the key signature or time signature that changes here, or ask for the mark to be removed in a comment.`;

/**
 * The model of `parsed` with the definitions of `starts` set from `values`:
 * a movement's definition as `scoreDef` for the first movement and in
 * `movementDefs` for a later one, a change in `defChanges`. Every other
 * field is the parsed one. An error when a start has no value, or a change
 * changes nothing; with `allowEmpty`, a change that changes nothing is
 * left without values instead.
 */
export function withSegmentDefinitions(
  parsed: ParsedFacsimile,
  starts: DefinitionStart[],
  values: DefinitionValue[],
  allowEmpty = false,
): FacsimileModel | { error: string } {
  let scoreDef = parsed.scoreDef;
  const movementDefs = { ...parsed.movementDefs };
  const defChanges = { ...parsed.defChanges };
  for (const start of starts) {
    const value = values.find(
      (v) => v.measure === start.measure && v.kind === start.kind,
    );
    if (!value)
      return { error: `The values for measure ${start.label} are missing.` };
    if (value.kind === "movement") {
      if (start.measure === 0) scoreDef = value.scoreDef;
      else movementDefs[start.measure] = value.scoreDef;
    } else if (Object.keys(value.change).length)
      defChanges[start.measure] = value.change;
    else if (allowEmpty) delete defChanges[start.measure];
    else return { error: emptyChangeProblem(start.label) };
  }
  return {
    headXml: parsed.headXml,
    scoreDef,
    ...(Object.keys(movementDefs).length ? { movementDefs } : {}),
    ...(Object.keys(defChanges).length ? { defChanges } : {}),
    pages: parsed.pages,
  };
}
