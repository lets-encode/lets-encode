// The score definitions of a piece, as its score definition task (`scoredef`)
// edits them, segment by segment: the full definition of a movement where a
// segment is the first of its movement, and the places where the key signature
// or time signature changes, with their values. An uploaded encoding or a
// transcription proposes both. Pure functions: MEI text and models in, plain
// objects out.

import {
  changedTimes,
  openingTimes,
  sameTime,
  scoreDefinitions,
  staffKeysig,
  statesTime,
  timeOf,
  withStaffKeys,
  withStaffTimes,
  type DefChangeModel,
  type FacsimileModel,
  type PageModel,
  type ZoneModel,
  type ScoreDefModel,
  type StaffModel,
  type TimeSignature,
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
    ScoreDefModel, the keys of single staves a change set, and the time
    signatures of the staves that have another than the score's. */
export type KeyMeter = Pick<
  ScoreDefModel,
  "keysig" | "meterCount" | "meterUnit" | "meterSym"
> &
  Pick<DefChangeModel, "staffKeys" | "staffMeters">;

/** A measure at which the score sets a definition. */
export interface DefinitionPlace {
  /** Its ordinal over the zones of all pages (the keys of
      FacsimileModel.movementDefs and defChanges). */
  measure: number;
  /** Its number. */
  label: string;
  /** Its page and its zone on the page (indexes). */
  at: { page: number; zone: number };
}

/** The first measure of a movement, with the definition the score holds for
    the movement. */
export type MovementStart = DefinitionPlace & { scoreDef: ScoreDefModel };

/** A measure at which the key or time signature changes, with the values the
    score holds for it; empty while none are entered. */
export type ChangeStart = DefinitionPlace & { change: DefChangeModel };

/** A definition as the score definition task submits it: that of the movement
    that starts at `measure`, or a change of key or time signature there. A later
    movement without one has a copy of the definition before it; the changes are
    those submitted. */
export type DefinitionValue = { measure: number } & (
  | { kind: "movement"; scoreDef: ScoreDefModel }
  | { kind: "change"; change: DefChangeModel }
);

/** The key and time signatures `def` gives, without keys of single staves. */
export function keyMeterOf(def: ScoreDefModel | KeyMeter): KeyMeter {
  const times = "staves" in def ? openingTimes(def) : def;
  const { staffMeters } = times;
  return {
    keysig: def.keysig,
    ...timeOf(times),
    ...(staffMeters ? { staffMeters } : {}),
  };
}

/** `def` with the key and time signatures of `state` in force. */
export const withKeyMeter = (
  def: ScoreDefModel,
  state: KeyMeter,
): ScoreDefModel => ({
  ...def,
  keysig: state.keysig,
  ...timeOf(state),
  staves: withStaffTimes(withStaffKeys(def.staves, state.staffKeys), state),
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

/** The time signature staff `n` (from 1) has after `change` without one set for
    it there. */
export function followedStaffTime(
  before: KeyMeter,
  change: DefChangeModel,
  n: number,
): TimeSignature {
  const { staffMeters: _, ...score } = change;
  const times = changedTimes(before, score);
  return times.staffMeters?.[n] ?? timeOf(times);
}

/** `change` without the keys of `staves` that they have there anyway, and
    without the values of staves it does not have. A key it states for the score
    ends those of single staves, also where it is the one before; the time
    signature of a single staff is the score's. */
export function settledChange(
  before: KeyMeter,
  change: DefChangeModel,
  staves: StaffModel[],
): DefChangeModel {
  const { staffKeys = {}, staffMeters = {}, ...stated } = change;
  const rest = { ...stated };
  if (staves.length === 1 && staffMeters[1]) {
    const { meterCount, meterUnit, meterSym } = staffMeters[1];
    delete rest.meterSym;
    Object.assign(rest, meterSym ? { meterSym } : { meterCount, meterUnit });
  }
  const times = Object.entries(staffMeters).filter(
    ([n]) => staves.length > 1 && staves[+n - 1],
  );
  const { keysig } = change;
  const keys: Record<number, string> = {};
  if (keysig !== undefined)
    for (const n of Object.keys(before.staffKeys ?? {}).map(Number))
      if (staves[n - 1]) keys[n] = staffKeysig(keysig, staves[n - 1]);
  Object.assign(keys, staffKeys);
  const own = Object.entries(keys).filter(([n, key]) => {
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
  return {
    ...rest,
    ...(own.length ? { staffKeys: Object.fromEntries(own) } : {}),
    ...(times.length ? { staffMeters: Object.fromEntries(times) } : {}),
  };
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
    keysig: change.keysig ?? before.keysig,
    ...changedTimes(before, change),
    ...(Object.keys(staffKeys).length ? { staffKeys } : {}),
  };
}

/**
 * The values a change writes to go from `before` to `after`: the key where
 * it differs, the time signature where it differs, whole (a symbol, or
 * the beats with the beat unit), the keys of single staves that differ, at a
 * change of key all of them, and the time signatures of single staves that
 * are not those changedTimes gives them. Empty when nothing differs.
 */
export function changeValues(
  before: KeyMeter,
  after: KeyMeter,
): DefChangeModel {
  const change: DefChangeModel = {};
  if (after.keysig !== before.keysig) change.keysig = after.keysig;
  const time = { ...timeOf(after), meterCount: after.meterCount.trim() };
  const meterDiffers = !sameTime(time, before);
  if (meterDiffers && time.meterSym) change.meterSym = time.meterSym;
  else if (meterDiffers) {
    change.meterCount = time.meterCount;
    change.meterUnit = time.meterUnit;
  }
  const staffKeys = Object.entries(after.staffKeys ?? {}).filter(
    ([n, key]) =>
      change.keysig !== undefined || key !== before.staffKeys?.[Number(n)],
  );
  if (staffKeys.length) change.staffKeys = Object.fromEntries(staffKeys);
  const kept = (!meterDiffers && before.staffMeters) || {};
  const own = after.staffMeters ?? {};
  const staffMeters = Object.keys({ ...kept, ...own }).flatMap((n) => {
    const now = own[+n] ?? time;
    return sameTime(now, kept[+n] ?? time) ? [] : [[n, now] as const];
  });
  if (staffMeters.length) change.staffMeters = Object.fromEntries(staffMeters);
  return change;
}

/**
 * The definitions the score `mei`, whose pages are `pages`, sets, in score
 * order: its movements' and its changes of key or time signature, and its
 * segments. An error when the score cannot be divided into segments, its
 * segments hold another number of measures than its pages, or it has no score
 * definition.
 */
export function definitionStarts(
  mei: string,
  pages: PageModel[],
):
  | {
      segments: SegmentRange[];
      movements: MovementStart[];
      changes: ChangeStart[];
    }
  | { error: string } {
  const zones = pages.flatMap((page, p) =>
    page.zones.map((zone, z) => ({
      label: zone.label,
      at: { page: p, zone: z },
    })),
  );
  const read = segmentRanges(mei, zones.length);
  if (!read.ok) return { error: read.message };
  const movements: MovementStart[] = [];
  const changes: ChangeStart[] = [];
  for (const start of scoreDefinitions(mei)) {
    const zone = zones[start.measure];
    if (!zone) break;
    const place = { measure: start.measure, ...zone };
    if (start.kind === "movement")
      movements.push({ scoreDef: start.scoreDef, ...place });
    else changes.push({ change: start.change, ...place });
  }
  if (!movements.length) return { error: "The score has no score definition." };
  return { segments: read.segments, movements, changes };
}

/** The key and time signature that `at` gives the encoding's staff `source`;
    undefined where it lacks the staff. */
function writtenIn(
  { scoreDef }: ProposedMeasure,
  source: number,
): KeyAndTime | undefined {
  const staff = scoreDef.staves[source - 1];
  return (
    staff && {
      key: staffKeysig(scoreDef.keysig, staff),
      time: timeOf(staff.meter ?? scoreDef),
    }
  );
}

/** Whether the encoding has every staff of `staves` at `measure` as at the one
    before it, as where a change ends at a measure without a place; an empty
    staff follows the score. False without staves of an encoding. */
function leavesStaves(
  proposal: ProposedMeasure[],
  measure: number,
  staves: StaffModel[],
): boolean {
  if (!staves.some(({ source }) => source)) return false;
  const [was, is] = [proposal[measure - 1], proposal[measure]];
  const same = (a?: KeyAndTime, b?: KeyAndTime) =>
    !!a && !!b && a.key === b.key && sameTime(a.time, b.time);
  return staves.every(({ source }) =>
    source
      ? same(writtenIn(was, source), writtenIn(is, source))
      : was.scoreDef.keysig === is.scoreDef.keysig &&
        sameTime(was.scoreDef, is.scoreDef),
  );
}
type KeyAndTime = { key: string; time: TimeSignature };

/** The keys of single staves of `staves` that an uploaded encoding writes at
    `measure`, where they are not those the staves have there anyway: at a change
    of the score's key what that gives them, else the key before. A staff takes
    the key of its source; one without a source has none. */
function proposedStaffKeys(
  proposal: ProposedMeasure[],
  measure: number,
  staves: StaffModel[],
): Record<number, string> {
  const written = (at: number, source: number) =>
    writtenIn(proposal[at], source)?.key;
  const { change, keyed = [] } = proposal[measure];
  const changes = Object.keys(change).length > 0;
  return Object.fromEntries(
    staves.flatMap((staff, i) => {
      if (!staff.source || !(changes || keyed.includes(staff.source)))
        return [];
      const key = written(measure, staff.source);
      const expected = change.keysig
        ? staffKeysig(change.keysig, staff)
        : written(measure - 1, staff.source);
      return key === undefined || key === expected ? [] : [[i + 1, key]];
    }),
  );
}

/** The time signatures of single staves of `staves` that an uploaded encoding
    writes at `measure`, as proposedStaffKeys gives the keys. */
function proposedStaffTimes(
  proposal: ProposedMeasure[],
  measure: number,
  staves: StaffModel[],
): Record<number, TimeSignature> {
  const written = (at: number, source: number) =>
    writtenIn(proposal[at], source)?.time;
  const { change, metered = [], scoreDef } = proposal[measure];
  return Object.fromEntries(
    staves.flatMap(({ source }, i) => {
      if (!source || !metered.includes(source)) return [];
      const time = written(measure, source);
      const expected = statesTime(change)
        ? scoreDef
        : written(measure - 1, source);
      return !time || (expected && sameTime(time, expected))
        ? []
        : [[i + 1, time]];
    }),
  );
}

/**
 * The change of key or time signature the piece's uploaded encoding or
 * transcription (`proposal`, per measure) has at `measure`, for a movement
 * with the staves `staves`: the score's, with the keys and time signatures the
 * encoding writes for other staves, or those of single staves alone; null for
 * none, also where it leaves every staff the encoding gives as it was.
 */
export function proposedChange(
  proposal: ProposedMeasure[],
  measure: number,
  staves: StaffModel[],
): DefChangeModel | null {
  const proposed = proposal[measure];
  if (
    !proposed ||
    measure === 0 ||
    !(
      Object.keys(proposed.change).length ||
      proposed.keyed?.length ||
      proposed.metered?.length
    )
  )
    return null;
  if (leavesStaves(proposal, measure, staves)) return null;
  const staffKeys = proposedStaffKeys(proposal, measure, staves);
  const staffMeters = proposedStaffTimes(proposal, measure, staves);
  const change = {
    ...proposed.change,
    ...(Object.keys(staffKeys).length ? { staffKeys } : {}),
    ...(Object.keys(staffMeters).length ? { staffMeters } : {}),
  };
  return Object.keys(change).length ? change : null;
}

/** The changes `proposal` has within the movements that start at `movements`,
    each with its staves, by their measures (proposedChange). */
export function proposedChanges(
  proposal: ProposedMeasure[],
  movements: { measure: number; staves: StaffModel[] }[],
): Map<number, DefChangeModel> {
  const changes = new Map<number, DefChangeModel>();
  for (const measure of proposal.keys()) {
    const movement = movements.filter((m) => m.measure <= measure).at(-1);
    if (!movement || movement.measure === measure) continue;
    const change = proposedChange(proposal, measure, movement.staves);
    if (change) changes.set(measure, change);
  }
  return changes;
}

/**
 * `movements` with the staves of the piece's uploaded encoding `placed`: one
 * whose staves `recorded` names keeps the score's definition, each staff with
 * its source; any other opens with that of the encoding (proposedDefinition).
 * `held` is what the encoding has in each.
 */
export function withEncodingStaves(
  movements: MovementStart[],
  model: FacsimileModel,
  placed: PlacedEncoding,
  recorded: MovementStaves,
): { movements: MovementStart[]; held: EncodingMovement[] } {
  const held = movements.map((start, i) =>
    encodingMovement(placed, {
      from: start.measure,
      to: movements[i + 1]?.measure ?? placed.matches.length,
    }),
  );
  let before: { movement: EncodingMovement; def: ScoreDefModel } | null = null;
  return {
    held,
    movements: movements.map((start, i) => {
      const sources = recorded[movementIdOf(start, model)];
      const def =
        sources?.length === start.scoreDef.staves.length
          ? withSources(start.scoreDef, sources)
          : proposedDefinition(held[i], before);
      before = { movement: held[i], def };
      return { ...start, scoreDef: def };
    }),
  };
}

/** The xml:id of the measure the movement `start` starts at in `model`. */
export const movementIdOf = (
  { at }: DefinitionPlace,
  model: FacsimileModel,
): string => model.pages[at.page].zones[at.zone].id ?? "";

/**
 * `movements` with the values of the piece's transcription (`proposal`, per
 * measure) where the score `model` has none of its own: a movement after the
 * first without a definition of its own opens with the definition read there,
 * its staves keeping their ids. A definition for another number of staves is
 * not taken.
 */
export function withProposedValues(
  movements: MovementStart[],
  model: FacsimileModel,
  proposal: ProposedMeasure[],
): MovementStart[] {
  return movements.map((start) => {
    const proposed = proposal[start.measure];
    const { staves } = start.scoreDef;
    if (
      !proposed ||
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

/** The refusal of a change that changes nothing, at measure `label` of the
    movement `movement`; '' where that needs no name. */
export const emptyChangeProblem = (label: string, movement = ""): string =>
  `Measure ${label}${movement && ` of ${movement}`}: the key and time signature are the same as before it. Enter what changes here, or remove the change.`;

/**
 * The number of the first measure of `model` marked as a change of key or time
 * signature at which nothing changes; null for none.
 */
export function emptyChange(model: FacsimileModel): string | null {
  let def = model.scoreDef ?? null;
  let inForce = def && keyMeterOf(def);
  for (const [i, zone] of model.pages.flatMap((page) => page.zones).entries()) {
    if (i === 0 || zone.division === "mdiv") {
      def = model.movementDefs?.[i] ?? def;
      inForce = def && keyMeterOf(def);
    } else if (zone.defChange && def && inForce) {
      const after = appliedChange(
        inForce,
        settledChange(inForce, model.defChanges?.[i] ?? {}, def.staves),
      );
      if (!Object.keys(changeValues(inForce, after)).length) return zone.label;
      inForce = after;
    }
  }
  return null;
}

/**
 * The model of `parsed`, whose movements start at `movements`, with the
 * definitions `values`: a movement's as `scoreDef` for the first movement and
 * in `movementDefs` for a later one, which gets none without a value, and the
 * changes in `defChanges` at the measures they name, in place of the score's
 * own. Every other field is the parsed one. An error when the first movement
 * has no value, a change names no measure within a movement, or changes
 * nothing; with `allowEmpty`, such a change is left without values instead.
 */
export function withDefinitions(
  parsed: FacsimileModel,
  movements: MovementStart[],
  values: DefinitionValue[],
  allowEmpty = false,
): FacsimileModel | { error: string } {
  let scoreDef = parsed.scoreDef;
  const movementDefs: Record<number, ScoreDefModel> = {};
  for (const start of movements) {
    const value = values.find(
      (v) => v.kind === "movement" && v.measure === start.measure,
    );
    if (value?.kind === "movement") {
      if (start.measure === 0) scoreDef = value.scoreDef;
      else movementDefs[start.measure] = value.scoreDef;
    } else if (start.measure === 0)
      return { error: `The values for measure ${start.label} are missing.` };
  }
  const changes = new Map(
    values.flatMap((v) => (v.kind === "change" ? [[v.measure, v.change]] : [])),
  );
  let ordinal = 0;
  const pages = parsed.pages.map((page) => ({
    ...page,
    zones: page.zones.map((zone): ZoneModel => {
      const { defChange: _, ...rest } = zone;
      return changes.has(ordinal++) ? { ...rest, defChange: true } : rest;
    }),
  }));
  for (const measure of changes.keys())
    if (
      measure < 1 ||
      measure >= ordinal ||
      movements.some((start) => start.measure === measure)
    )
      return {
        error:
          "A change of key or time signature stands at no measure within a movement.",
      };
  const defChanges = Object.fromEntries(
    [...changes].filter(([, change]) => Object.keys(change).length),
  );
  const model: FacsimileModel = {
    headXml: parsed.headXml,
    scoreDef,
    ...(Object.keys(movementDefs).length ? { movementDefs } : {}),
    ...(Object.keys(defChanges).length ? { defChanges } : {}),
    pages,
  };
  const empty = allowEmpty ? null : emptyChange(model);
  return empty === null ? model : { error: emptyChangeProblem(empty) };
}
