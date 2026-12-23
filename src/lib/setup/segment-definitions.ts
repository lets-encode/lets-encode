// The score definitions of a piece, as its score definition task (`scoredef`)
// edits them, segment by segment: the full definition of a movement where a
// segment is the first of its movement, and a change of key signature and time
// signature at each marked measure. Pure functions: MEI text and models in,
// plain objects out.

import {
  scoreDefinitions,
  staffKeysig,
  type DefChangeModel,
  type FacsimileModel,
  type PageModel,
  type ParsedFacsimile,
  type ScoreDefModel,
  type StaffModel,
} from "../mei-facsimile.ts";
import type { MovementStaves } from "../encoding-align.ts";
import {
  encodingMovement,
  proposedDefinition,
  withSources,
  type EncodingMovement,
  type PlacedEncoding,
} from "../encoding-movements.ts";
import type { ProposedMeasure } from "../encoding-proposal.ts";
import { segmentRanges, type SegmentRange } from "../mei-segments.ts";

/** The key signature and time signature, with the value conventions of
    ScoreDefModel, and the keys of single staves a change set. */
export type KeyMeter = Pick<
  ScoreDefModel,
  "keysig" | "meterCount" | "meterUnit" | "meterSym"
> &
  Pick<DefChangeModel, "staffKeys">;

/** A place where a score definition starts. */
export type DefinitionStart = {
  /** The xml:id of the segment it lies in. */
  segment: string;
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

/** A definition start's values as the score definition task submits them. A
    later movement without values has a copy of the definition before it. */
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

/** The key staff `n` (from 1) is written in where the score's key is `keysig`
    after `before`, without a key set for it there. */
export const followedStaffKey = (
  before: KeyMeter,
  keysig: string,
  staff: StaffModel,
  n: number,
): string =>
  (keysig === before.keysig ? before.staffKeys?.[n] : undefined) ??
  staffKeysig(keysig, staff);

/** `change` without the keys of `staves` that they have there anyway. */
export function settledChange(
  before: KeyMeter,
  change: DefChangeModel,
  staves: StaffModel[],
): DefChangeModel {
  const { staffKeys = {}, ...rest } = change;
  const own = Object.entries(staffKeys).filter(([n, key]) => {
    const staff = staves[Number(n) - 1];
    return (
      staff &&
      key !==
        followedStaffKey(
          before,
          change.keysig ?? before.keysig,
          staff,
          Number(n),
        )
    );
  });
  return own.length ? { ...rest, staffKeys: Object.fromEntries(own) } : rest;
}

/** The key and meter in force after a change with `change`'s values. */
export function appliedChange(
  before: KeyMeter,
  change: DefChangeModel,
): KeyMeter {
  const staffKeys = {
    ...((change.keysig ?? before.keysig) === before.keysig
      ? before.staffKeys
      : {}),
    ...change.staffKeys,
  };
  return {
    ...appliedKeyMeter(before, change),
    ...(Object.keys(staffKeys).length ? { staffKeys } : {}),
  };
}

function appliedKeyMeter(before: KeyMeter, change: DefChangeModel): KeyMeter {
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
 * it differs, the time signature where it differs, whole (a symbol, or
 * the beats with the beat unit), and the keys of single staves that differ,
 * at a change of key all of them. Empty when nothing differs.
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
  const staffKeys = Object.entries(after.staffKeys ?? {}).filter(
    ([n, key]) =>
      change.keysig !== undefined || key !== before.staffKeys?.[Number(n)],
  );
  if (staffKeys.length) change.staffKeys = Object.fromEntries(staffKeys);
  return change;
}

/**
 * The score definitions that start in the score `mei`, whose pages are
 * `pages`, in score order, and the segments they lie in. An error when the
 * score cannot be divided into segments, its segments hold another number of
 * measures than its pages, or it has no score definition.
 */
export function definitionStarts(
  mei: string,
  pages: PageModel[],
): { segments: SegmentRange[]; starts: DefinitionStart[] } | { error: string } {
  const zones = pages.flatMap((page, p) =>
    page.zones.map((zone, z) => ({
      label: zone.label,
      at: { page: p, zone: z },
    })),
  );
  const read = segmentRanges(mei, zones.length);
  if (!read.ok) return { error: read.message };
  const segmentOf = new Map(
    read.segments.flatMap((s) => s.definitions.map((id) => [id, s.id])),
  );
  const starts: DefinitionStart[] = [];
  let movement = 0;
  let movementDef: ScoreDefModel | null = null;
  let inForce: KeyMeter | null = null;
  for (const start of scoreDefinitions(mei)) {
    const zone = zones[start.measure];
    if (!zone) break;
    const segment = segmentOf.get(start.id);
    const place = { segment: segment ?? "", measure: start.measure, ...zone };
    if (start.kind === "movement") {
      movement++;
      movementDef = start.scoreDef;
      inForce = keyMeterOf(start.scoreDef);
      if (segment)
        starts.push({
          kind: "movement",
          movement,
          scoreDef: start.scoreDef,
          ...place,
        });
    } else if (movementDef && inForce) {
      if (segment)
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
  if (!starts.length) return { error: "The score has no score definition." };
  const held = new Set(starts.map((s) => s.segment));
  return { segments: read.segments.filter((s) => held.has(s.id)), starts };
}

/** The keys of single staves of `staves` that an uploaded encoding writes at
    the change of key or meter at `measure`, where they are not those the change
    itself gives them. A staff takes the key of its source. */
export function proposedStaffKeys(
  proposal: ProposedMeasure[],
  measure: number,
  staves: StaffModel[],
): Record<number, string> {
  const written = (at: number, source: number) => {
    const { keysig, staves } = proposal[at].scoreDef;
    const staff = staves[source - 1];
    return staff && staffKeysig(keysig, staff);
  };
  const { change } = proposal[measure];
  return Object.fromEntries(
    staves.flatMap((staff, i) => {
      const key = staff.source ? written(measure, staff.source) : undefined;
      const expected = change.keysig
        ? staffKeysig(change.keysig, staff)
        : written(measure - 1, staff.source ?? 0);
      return key === undefined || key === expected ? [] : [[i + 1, key]];
    }),
  );
}

/**
 * `starts` with the values of the piece's uploaded encoding, `placed` in the
 * score with the proposal `proposal`: a movement whose staves `recorded` names
 * keeps the score's definition, each staff with its source; any other opens
 * with that of the encoding (proposedDefinition). A change without values
 * opens with the change at its measure in the encoding and the keys the
 * encoding writes other staves in there, unless `proposal` is null.
 * `movements` holds, per start of a
 * movement, what the encoding has there.
 */
export function withEncodingValues(
  starts: DefinitionStart[],
  model: FacsimileModel,
  placed: PlacedEncoding,
  proposal: ProposedMeasure[] | null,
  recorded: MovementStaves,
): { starts: DefinitionStart[]; movements: (EncodingMovement | null)[] } {
  const movements = starts.map((start, i) =>
    start.kind === "movement"
      ? encodingMovement(placed, {
          from: start.measure,
          to:
            starts.slice(i + 1).find((s) => s.kind === "movement")?.measure ??
            placed.matches.length,
        })
      : null,
  );
  let before: { movement: EncodingMovement; def: ScoreDefModel } | null = null;
  return {
    movements,
    starts: starts.map((start, i): DefinitionStart => {
      const movement = movements[i];
      if (start.kind === "movement" && movement) {
        const sources = recorded[movementIdOf(start, model)];
        const def =
          sources?.length === start.scoreDef.staves.length
            ? withSources(start.scoreDef, sources)
            : proposedDefinition(movement, before);
        before = { movement, def };
        return { ...start, scoreDef: def };
      }
      if (
        start.kind !== "change" ||
        !proposal ||
        Object.keys(start.change).length
      )
        return start;
      const { change } = proposal[start.measure];
      const staffKeys = proposedStaffKeys(
        proposal,
        start.measure,
        before?.def.staves ?? [],
      );
      return {
        ...start,
        change: {
          ...change,
          ...(Object.keys(staffKeys).length ? { staffKeys } : {}),
        },
      };
    }),
  };
}

/** The xml:id of the measure the movement `start` starts at in `model`. */
export const movementIdOf = (
  { at }: DefinitionStart,
  model: FacsimileModel,
): string => model.pages[at.page].zones[at.zone].id ?? "";

/**
 * `starts` with the values of the piece's transcription (`proposal`, per
 * measure) where the score `model` has none of its own: a movement after the
 * first without a definition of its own opens with the definition read there,
 * its staves keeping their ids, and a change without values with the change
 * at its measure. A definition for another number of staves is not taken.
 */
export function withProposedValues(
  starts: DefinitionStart[],
  model: FacsimileModel,
  proposal: ProposedMeasure[],
): DefinitionStart[] {
  return starts.map((start): DefinitionStart => {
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

/**
 * The definition of a movement as a transcription reads it (`read`), on the
 * staves of the movement before it as they are now (`followed`): the clefs,
 * the keys of single staves, the key and the meter are read, the names,
 * transpositions and groups follow.
 */
export const readOver = (
  read: ScoreDefModel,
  followed: ScoreDefModel,
): ScoreDefModel => ({
  ...followed,
  ...keyMeterOf(read),
  staves: followed.staves.map((staff, i) => {
    const own = read.staves[i];
    if (!own) return staff;
    const { keysig: _, ...rest } = staff;
    return {
      ...rest,
      clefShape: own.clefShape,
      clefLine: own.clefLine,
      clefDis: own.clefDis,
      clefDisPlace: own.clefDisPlace,
      ...(own.keysig ? { keysig: own.keysig } : {}),
    };
  }),
});

/** A definition start's name in the step list: "Movement 2 · measure 1",
    "Key / time signature · measure 45". */
export const startName = (start: DefinitionStart): string =>
  `${start.kind === "movement" ? `Movement ${start.movement}` : "Key / time signature"} · measure ${start.label}`;

/** The refusal of a change that changes nothing. */
export const emptyChangeProblem = (label: string): string =>
  `Measure ${label}: enter the key signature or time signature that changes here, or choose "No change here".`;

/**
 * The model of `parsed` with the definitions of `starts` set from `values`:
 * a movement's definition as `scoreDef` for the first movement and in
 * `movementDefs` for a later one, a change in `defChanges`. A later movement
 * without a value gets no definition of its own. Every other field is the
 * parsed one. An error when another start has no value, or a change changes
 * nothing without stating so (`unchanged`); with `allowEmpty`, such a
 * change is left without values instead.
 */
export function withDefinitions(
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
    if (!value) {
      if (start.kind !== "movement" || start.measure === 0)
        return { error: `The values for measure ${start.label} are missing.` };
      delete movementDefs[start.measure];
      continue;
    }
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
