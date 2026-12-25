// The score definitions of a piece, as its score definition tasks
// (`scoredef-<xml:id>`) edit them, one movement each: the movement's full
// definition, and the places in it where the key signature or time signature
// changes, with their values. An uploaded encoding or a
// transcription proposes both. Pure functions: MEI text and models in, plain
// objects out.

import {
  changedTimes,
  followsKey,
  isPercussion,
  openingTimes,
  sameTime,
  scoreDefinitions,
  staffKeysig,
  statesTime,
  timeOf,
  withScoreTime,
  withStaffKeys,
  withStaffTimes,
  type DefChangeModel,
  type FacsimileModel,
  type PageModel,
  type ParsedFacsimile,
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

/** A definition as the score definition task of a movement submits it: that of
    the movement, which starts at `measure`, or a change of key or time signature
    there. */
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
    after `before`, without a key set for it there; one that does not follow the
    score's (followsKey) keeps the one it has. */
export const followedStaffKey = (
  before: KeyMeter,
  keysig: string,
  staff: StaffModel,
  n: number,
): string =>
  (keysig === before.keysig || !followsKey(staff)
    ? before.staffKeys?.[n]
    : undefined) ?? staffKeysig(keysig, staff);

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
    ends those of single staves, also where it is the one before, but for a staff
    that does not follow it (followsKey), whose key is then stated again; the time
    signatures are those of withScoreTime. */
export function settledChange(
  before: KeyMeter,
  change: DefChangeModel,
  staves: StaffModel[],
): DefChangeModel {
  const {
    staffKeys = {},
    staffMeters = {},
    ...rest
  } = withScoreTime(before, change, staves.length);
  const times = Object.entries(staffMeters).filter(([n]) => staves[+n - 1]);
  const { keysig } = change;
  const keys: Record<number, string> = {};
  if (keysig !== undefined)
    for (const n of Object.keys(before.staffKeys ?? {}).map(Number))
      if (staves[n - 1])
        keys[n] = followsKey(staves[n - 1])
          ? staffKeysig(keysig, staves[n - 1])
          : before.staffKeys![n];
  Object.assign(keys, staffKeys);
  const own = Object.entries(keys).filter(([n, key]) => {
    const staff = staves[Number(n) - 1];
    const restated =
      staff &&
      keysig !== undefined &&
      !followsKey(staff) &&
      before.staffKeys?.[Number(n)] !== undefined;
    return (
      staff &&
      (restated ||
        key !==
          followedStaffKey(
            before,
            change.keysig ?? before.keysig,
            staff,
            Number(n),
          ))
    );
  });
  return {
    ...rest,
    ...(own.length ? { staffKeys: Object.fromEntries(own) } : {}),
    ...(times.length ? { staffMeters: Object.fromEntries(times) } : {}),
  };
}

/** `change` without the keys that a change of the score's key only states again
    for the staves that do not follow it (settledChange). */
export function withoutRestated(
  before: KeyMeter,
  change: DefChangeModel,
  staves: StaffModel[],
): DefChangeModel {
  const { staffKeys, ...others } = change;
  if (!staffKeys || change.keysig === undefined) return change;
  const own = Object.entries(staffKeys).filter(([n, key]) => {
    const staff = staves[+n - 1];
    return (
      !staff ||
      followsKey(staff) ||
      key !== followedStaffKey(before, before.keysig, staff, +n)
    );
  });
  return {
    ...others,
    ...(own.length ? { staffKeys: Object.fromEntries(own) } : {}),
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

/** The staves, by number, whose clef an encoding changes to or from percussion at
    `measure`: the score's key ends or begins there. */
const turned = (proposal: ProposedMeasure[], measure: number): number[] =>
  proposal[measure].scoreDef.staves.flatMap((staff, i) => {
    const before = proposal[measure - 1]?.scoreDef.staves[i];
    return before && isPercussion(before) !== isPercussion(staff)
      ? [i + 1]
      : [];
  });

/** The keys of single staves of `staves` that an uploaded encoding writes at
    `measure`, where they are not those the staves have there anyway: at a change
    of the score's key what that gives those that follow it (followsKey), else the
    key before. A staff takes the key of its source; one without a source has
    none, nor has one that opens the movement, at `from`, with a percussion clef
    where the source does not, or the other way round: only one of them follows
    the score's key. */
function proposedStaffKeys(
  proposal: ProposedMeasure[],
  measure: number,
  staves: StaffModel[],
  from: number,
): Record<number, string> {
  const written = (at: number, source: number) =>
    writtenIn(proposal[at], source)?.key;
  const { change, keyed = [] } = proposal[measure];
  const changes = Object.keys(change).length > 0;
  return Object.fromEntries(
    staves.flatMap((staff, i) => {
      if (
        !staff.source ||
        !(
          changes ||
          keyed.includes(staff.source) ||
          turned(proposal, measure).includes(staff.source)
        )
      )
        return [];
      const opening = proposal[from].scoreDef.staves[staff.source - 1];
      if (opening && isPercussion(opening) !== isPercussion(staff)) return [];
      const key = written(measure, staff.source);
      const expected =
        change.keysig && followsKey(staff)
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
 * with the staves `staves` that starts at measure `from`: the score's, with the keys and time signatures the
 * encoding writes for other staves, or those of single staves alone; null for
 * none, also where it leaves every staff the encoding gives as it was.
 */
export function proposedChange(
  proposal: ProposedMeasure[],
  measure: number,
  staves: StaffModel[],
  from: number,
): DefChangeModel | null {
  const proposed = proposal[measure];
  if (
    !proposed ||
    measure === 0 ||
    !(
      Object.keys(proposed.change).length ||
      proposed.keyed?.length ||
      proposed.metered?.length ||
      turned(proposal, measure).length
    )
  )
    return null;
  if (leavesStaves(proposal, measure, staves)) return null;
  const staffKeys = proposedStaffKeys(proposal, measure, staves, from);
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
    const change = proposedChange(
      proposal,
      measure,
      movement.staves,
      movement.measure,
    );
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

/** The index in `movements` of the movement with the xml:id `id`, which one of
    `segments` is or lies in; -1 for none. */
export function movementIndex(
  {
    segments,
    movements,
  }: { segments: SegmentRange[]; movements: DefinitionPlace[] },
  id: string,
): number {
  const from = segments.find((s) => s.mdiv === id)?.from;
  return movements.findIndex(({ measure }) => measure === from);
}

/** The xml:id of the measure the movement `start` starts at in `model`. */
export const movementIdOf = (
  { at }: DefinitionPlace,
  model: FacsimileModel,
): string => model.pages[at.page].zones[at.zone].id ?? "";

/** The refusal of a change that changes nothing, at measure `label`. */
export const emptyChangeProblem = (label: string): string =>
  `Measure ${label}: the key and time signature are the same as before it. Enter what changes here, or remove the change.`;

/** The score definition in force at the movement that starts at measure
    `ordinal` of `model`: its own (movementDefs), else that of the movement
    before it, the opening one (scoreDef) for the first. */
export function definitionAt(
  model: ParsedFacsimile,
  ordinal: number,
): ScoreDefModel {
  const at = Object.keys(model.movementDefs ?? {})
    .map(Number)
    .filter((k) => k <= ordinal)
    .sort((a, b) => b - a)[0];
  return at === undefined ? model.scoreDef : model.movementDefs![at];
}

/**
 * The number of the first measure of the movement of `model` that starts at
 * measure `from` marked as a change of key or time signature at which nothing
 * changes; null for none.
 */
export function emptyChange(model: ParsedFacsimile, from = 0): string | null {
  const zones = model.pages.flatMap((page) => page.zones);
  const def = definitionAt(model, from);
  let inForce = keyMeterOf(def);
  for (let i = from + 1; i < zones.length; i++) {
    if (zones[i].division === "mdiv") break;
    if (!zones[i].defChange) continue;
    const after = appliedChange(
      inForce,
      settledChange(inForce, model.defChanges?.[i] ?? {}, def.staves),
    );
    if (!Object.keys(changeValues(inForce, after)).length)
      return zones[i].label;
    inForce = after;
  }
  return null;
}

/**
 * The model of `parsed`, whose movements start at `movements`, with the
 * definition and the changes `values` of its movement `own` (by its index) in
 * place of the score's. Every other field is the parsed one, and every other
 * movement keeps its definition and changes: a later one has its definition as
 * its own, also where that was a copy of the one before. An error when the
 * movement has no value, or a change stands at no measure within it or changes
 * nothing; with `allowEmpty`, such a change is left without values instead.
 */
export function withDefinition(
  parsed: ParsedFacsimile,
  movements: { measure: number }[],
  own: number,
  values: DefinitionValue[],
  allowEmpty = false,
): ParsedFacsimile | { error: string } {
  const from = movements[own].measure;
  const zoneCount = parsed.pages.reduce((n, page) => n + page.zones.length, 0);
  const to = movements[own + 1]?.measure ?? zoneCount;
  const value = values.find((v) => v.kind === "movement" && v.measure === from);
  if (value?.kind !== "movement")
    return { error: "The score definition of the movement is missing." };
  const within = (measure: number) => measure > from && measure < to;
  const submitted = new Map(
    values.flatMap((v) => (v.kind === "change" ? [[v.measure, v.change]] : [])),
  );
  if (![...submitted.keys()].every(within))
    return {
      error:
        "A change of key or time signature stands at no measure within the movement.",
    };
  const defs = Object.fromEntries(
    movements.map(({ measure }, i) => [
      measure,
      i === own ? value.scoreDef : definitionAt(parsed, measure),
    ]),
  );
  const { 0: scoreDef, ...movementDefs } = defs;
  const defChanges = Object.fromEntries([
    ...Object.entries(parsed.defChanges ?? {}).filter(([i]) => !within(+i)),
    ...[...submitted].filter(([, change]) => Object.keys(change).length),
  ]);
  let ordinal = 0;
  const pages = parsed.pages.map((page) => ({
    ...page,
    zones: page.zones.map((zone): ZoneModel => {
      const i = ordinal++;
      if (!within(i)) return zone;
      const { defChange: _, ...rest } = zone;
      return submitted.has(i) ? { ...rest, defChange: true } : rest;
    }),
  }));
  const { movementDefs: _, defChanges: __, ...rest } = parsed;
  const model: ParsedFacsimile = {
    ...rest,
    scoreDef,
    ...(Object.keys(movementDefs).length ? { movementDefs } : {}),
    ...(Object.keys(defChanges).length ? { defChanges } : {}),
    pages,
  };
  const empty = allowEmpty ? null : emptyChange(model, from);
  return empty === null ? model : { error: emptyChangeProblem(empty) };
}
