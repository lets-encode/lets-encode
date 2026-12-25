// The score definition task of a movement (`scoredef-<xml:id>`): its definition,
// which the form (SetupModel) holds, and the changes of key and time signature
// within it (segment-definitions.ts). The other movements are as the score has
// them. A change stands on its measure of the edit pages (EditZone.change),
// whose history takes it back; it keeps the values the score or the volunteer
// states, and is submitted with those that differ from the key and meter in
// force before it.
//
// A movement nothing was entered for yet opens with the definition of the
// movement before it, or with what the uploaded encoding or the transcription
// of a piece prepared by OMR has there, and with the changes these propose. In a
// piece with an uploaded encoding each staff names the staff of the encoding its
// music comes from (StaffModel.source).

import {
  buildFacsimileMei,
  followsKey,
  isPercussion,
  openingTimes,
  sameTime,
  staffKeysig,
  statesTime,
  timeOf,
  withoutIds,
  type DefChangeModel,
  type ScoreDefModel,
  type StaffModel,
  type TimeSignature,
  type TimesInForce,
} from "../mei-facsimile.ts";
import {
  placedEncoding,
  type EncodingMovement,
  type PlacedEncoding,
} from "../encoding-movements.ts";
import { proposalOf, type ProposedMeasure } from "../encoding-proposal.ts";
import type { UploadedEncoding } from "../segment-submission.ts";
import { segmentName, type SegmentRange } from "../mei-segments.ts";
import { groupsValid as groupsFit } from "../staff-groups.ts";
import { formatRanges } from "../util.ts";
import type { EditPage, EditZone } from "../zones/edit-pages.ts";
import type { SetupInput } from "./host.ts";
import { meterFields, meterTypeOf, meterValidOf } from "./score-def.ts";
import {
  appliedChange,
  changeValues,
  definitionStarts,
  emptyChangeProblem,
  followedStaffKey,
  followedStaffTime,
  keyMeterOf,
  movementIndex,
  proposedChange,
  proposedChanges,
  settledChange,
  withEncodingStaves,
  withKeyMeter,
  withoutRestated,
  type DefinitionPlace,
  type DefinitionValue,
  type KeyMeter,
  type MovementStart,
} from "./segment-definitions.ts";
import { comparable as textOf } from "./setup-history.svelte.ts";
import type { FormState, SetupModel } from "./setup-model.svelte.ts";

const METER_PROBLEM =
  "enter a valid time signature (at least 1 beat per measure).";
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/** Where the changes that are not entered by hand come from. */
export type ChangeOrigin = "encoding" | "transcription";

/** A change of key or time signature with the key and meter in force around it. */
export interface ChangeState extends DefinitionPlace {
  /** The movement it lies in, by its index. */
  movement: number;
  /** The values stated; empty while none are entered. */
  own: DefChangeModel;
  before: KeyMeter;
  after: KeyMeter;
  /** What the encoding or transcription has in force after its own change
      here; null where it has none. */
  proposed: KeyMeter | null;
  /** The movement's staves. */
  staves: StaffModel[];
}

/** Which of `count` staves have a time signature in `times` that no renderer can
    read and that they did not have in `before`: "staff 3" with the first of
    them, by its place, or '' and "all"; null for none. */
function unreadTime(
  count: number,
  times: TimesInForce,
  before?: TimesInForce,
): { text: string; time: number | "all" } | null {
  const staves = Array.from({ length: count }, (_, i) => i + 1).filter((n) => {
    const time = times.staffMeters?.[n] ?? times;
    const was = before && (before.staffMeters?.[n] ?? before);
    return (
      !meterValidOf(meterTypeOf(time.meterSym), time.meterCount) &&
      !(was && sameTime(was, time))
    );
  });
  if (!staves.length) return null;
  return staves.length === count
    ? { text: "", time: "all" }
    : {
        text: `${staves.length > 1 ? "staves" : "staff"} ${formatRanges(staves)}`,
        time: staves[0] - 1,
      };
}

/** Whether a change leaves the key and time signature as they are. */
export const changesNothing = ({ before, after }: ChangeState): boolean =>
  !Object.keys(changeValues(before, after)).length;

/** Whether two states of key and meter are the same, with those of single
    staves. */
const sameState = (a: KeyMeter, b: KeyMeter): boolean =>
  !Object.keys(changeValues(a, b)).length &&
  JSON.stringify(a.staffKeys ?? {}) === JSON.stringify(b.staffKeys ?? {});

/** Whether a change's values are not those the encoding or transcription has. */
export const edited = ({ after, proposed }: ChangeState): boolean =>
  !!proposed && !sameState(proposed, after);

/** A change's key and time signature and those of single staves: the values in
    force after the change; setting one states it. */
export class ChangeFields {
  #state: () => ChangeState;
  #set: (own: DefChangeModel) => void;

  constructor(state: () => ChangeState, set: (own: DefChangeModel) => void) {
    this.#state = state;
    this.#set = set;
  }

  get state() {
    return this.#state();
  }
  #state_ = (change: DefChangeModel) =>
    this.#set({ ...this.#state().own, ...change });

  /** The key staff `n` (from 1) has without one of its own here. */
  followedKey(n: number): string {
    const { own, before, after, staves } = this.#state();
    return own.keysig === undefined || !followsKey(staves[n - 1])
      ? followedStaffKey(before, after.keysig, staves[n - 1], n)
      : staffKeysig(after.keysig, staves[n - 1]);
  }
  setStaffKey(n: number, key: string | undefined) {
    const { [n]: _, ...others } = this.#state().own.staffKeys ?? {};
    this.#state_({
      staffKeys: key === undefined ? others : { ...others, [n]: key },
    });
  }

  /** The score's time signature after the change. */
  get scoreTime(): TimeSignature {
    return timeOf(this.#state().after);
  }
  /** The time signature staff `n` (from 1) has without one of its own here. */
  followedTime(n: number): TimeSignature {
    const { before, own } = this.#state();
    return followedStaffTime(before, own, n);
  }
  setStaffTime(n: number, time: TimeSignature | undefined) {
    const { [n]: _, ...others } = this.#state().own.staffMeters ?? {};
    this.#state_({
      staffMeters: time === undefined ? others : { ...others, [n]: time },
    });
  }

  get keysig() {
    return this.#state().after.keysig;
  }
  set keysig(value: string) {
    const { keysig: _, ...own } = this.#state().own;
    // The key before is none stated: single staves keep theirs.
    this.#set(
      value === this.#state().before.keysig ? own : { ...own, keysig: value },
    );
  }
  /** Set the score's time signature. */
  setTime({
    meterSym: symbol,
    meterCount: count,
    meterUnit: unit,
  }: TimeSignature) {
    const { own, before, staves } = this.#state();
    const { meterSym, meterCount, meterUnit, staffMeters, ...others } = own;
    const type = meterTypeOf(symbol);
    const now = this.scoreTime;
    const time = meterFields(type, count, unit);
    // A staff set to the score's stays with it.
    const times = Object.entries(staffMeters ?? {}).map(
      ([n, own]): [string, TimeSignature] => [
        n,
        sameTime(own, now) ? time : own,
      ],
    );
    this.#set({
      ...others,
      // The one before is none stated: single staves keep theirs.
      ...(sameTime(time, before)
        ? {}
        : type === "numeric"
          ? { meterCount: time.meterCount, meterUnit: unit }
          : { meterSym: type }),
      // The time signature of a single staff is the score's.
      ...(staffMeters && staves.length > 1
        ? { staffMeters: Object.fromEntries(times) }
        : {}),
    });
  }
}

/** Why a definition cannot be submitted, and where it is entered. */
interface DefinitionProblem {
  /** The first measure of its movement, or the change's. */
  measure: number;
  part: "staves" | "groups" | "changes";
  text: string;
  /** What puts it right there: another time signature for this staff, by its
      place, or for all, or the change removed. */
  fix?: { time: number | "all" } | "remove";
}

/** What a movement is loaded with (DefinitionStarts.load). */
export interface DefinitionSource {
  /** The xml:id of the movement to define. */
  movement: string;
  /** What the piece's transcription has per measure; none in other pieces. */
  transcription?: ProposedMeasure[] | null;
  /** The piece's uploaded encoding; none in other pieces. */
  encoding?: UploadedEncoding | null;
  /** Nothing was entered for the movement yet. */
  fresh: boolean;
}

export interface DefinitionStartsHost {
  /** The edit pages, whose measures hold the changes. */
  pages: () => EditPage[];
}

/** What is entered in the form and in the changes, as the undo
    history keeps it. */
export interface DefinitionState {
  form: FormState;
  /** Per measure with a change, the values stated. */
  changes: [number, DefChangeModel][];
  /** The state as text, to tell whether something was changed. */
  key: string;
}

export class DefinitionStarts {
  #model: SetupModel;
  #host: DefinitionStartsHost;

  /** The piece's segments, in score order; empty before a load. */
  segments = $state.raw<SegmentRange[]>([]);
  /** The movements, in score order. */
  movements = $state.raw<MovementStart[]>([]);

  // The piece's uploaded encoding and what it has per movement; null for any
  // other piece.
  #encoding = $state.raw<{
    placed: PlacedEncoding;
    held: EncodingMovement[];
  } | null>(null);
  // What the encoding or the transcription has per measure; null for none.
  #proposal = $state.raw<ProposedMeasure[] | null>(null);
  /** Where the proposed changes come from; null for none. */
  origin = $state.raw<ChangeOrigin | null>(null);
  // How many staves the form has, as the changes count them.
  #count = 0;
  // The movement to define, by its index.
  #inForm = $state(0);

  constructor(model: SetupModel, host: DefinitionStartsHost) {
    this.#model = model;
    this.#host = host;
  }

  /** Every measure of the score, with its zone on the edit pages. */
  #measures = $derived.by(() => {
    let measure = 0;
    return this.#host.pages().flatMap((page, p) =>
      page.zones.map((zone, z) => ({
        place: {
          measure: measure++,
          label: zone.label,
          at: { page: p, zone: z },
        },
        zone,
      })),
    );
  });
  #zoneAt = (measure: number): EditZone | undefined =>
    this.#measures[measure]?.zone;

  /** The movement measure `measure` lies in, by its index. */
  movementAt = (measure: number): number =>
    Math.max(
      0,
      this.movements.findLastIndex((m) => m.measure <= measure),
    );

  // The changes with the values stated, in score order.
  #stated = $derived.by(() =>
    this.#measures.flatMap(({ place, zone }) =>
      zone.change
        ? [
            {
              ...place,
              movement: this.movementAt(place.measure),
              own: zone.change,
            },
          ]
        : [],
    ),
  );

  /** The definition of movement `i`. */
  definitionOf(i: number): ScoreDefModel {
    return i === this.#inForm
      ? this.#model.scoreDef
      : this.movements[i].scoreDef;
  }

  /** The changes of key and time signature, in score order. */
  changes = $derived.by((): ChangeState[] => {
    const proposal = this.#proposal;
    let movement = -1;
    let inForce: KeyMeter;
    let staves: StaffModel[];
    return this.#stated.map((change) => {
      if (change.movement !== movement) {
        movement = change.movement;
        const def = this.definitionOf(movement);
        inForce = keyMeterOf(def);
        staves = def.staves;
      }
      const before = inForce;
      const after = appliedChange(
        before,
        settledChange(before, change.own, staves),
      );
      const proposed =
        proposal &&
        proposedChange(
          proposal,
          change.measure,
          staves,
          this.movements[movement].measure,
        );
      inForce = after;
      return {
        ...change,
        before,
        after,
        proposed:
          proposed &&
          appliedChange(before, settledChange(before, proposed, staves)),
        staves,
      };
    });
  });

  changeAt = (measure: number): ChangeState | null =>
    this.changes.find((change) => change.measure === measure) ?? null;

  /** The changes of the encoding or transcription in the movement that are not
      used, with the values they state. */
  unused = $derived.by((): (DefinitionPlace & { change: DefChangeModel })[] =>
    this.#proposal
      ? [
          ...proposedChanges(
            this.#proposal,
            this.movements.map(({ measure }, i) => ({
              measure,
              staves: this.definitionOf(i).staves,
            })),
          ),
        ].flatMap(([measure, change]) => {
          const found = this.#measures[measure];
          return found &&
            !found.zone.change &&
            this.movementAt(measure) === this.#inForm
            ? [{ ...found.place, change }]
            : [];
        })
      : [],
  );

  /** Set the change at `measure`, as the score will hold it: what a reload gives.
      One that changes nothing for now keeps the values stated. */
  #write(measure: number, change: DefChangeModel | undefined) {
    const zone = this.#zoneAt(measure);
    if (!zone) return;
    zone.change = change;
    const state = change && this.changeAt(measure);
    if (!state || changesNothing(state)) return;
    const { before, after, staves } = state;
    zone.change = withoutRestated(before, changeValues(before, after), staves);
  }
  /** Set the change at `measure`, which lost values; without any left that
      change something it goes. */
  #reduce(measure: number, change: DefChangeModel) {
    this.#write(measure, change);
    const state = this.changeAt(measure);
    if (state && changesNothing(state)) this.#write(measure, undefined);
  }
  /** What the encoding or transcription has at `measure`; null for no change. */
  #proposedAt(measure: number): DefChangeModel | null {
    const movement = this.movementAt(measure);
    const { staves } = this.definitionOf(movement);
    const from = this.movements[movement].measure;
    return (
      this.#proposal && proposedChange(this.#proposal, measure, staves, from)
    );
  }
  /** Set a change at `measure`, with the values in force there and the keys and
      time signatures the encoding writes for single staves there, unless they
      belong to a change of the score's. */
  add(measure: number) {
    const { staffKeys, staffMeters, ...score } =
      this.#proposedAt(measure) ?? {};
    this.#write(measure, {
      ...(staffKeys && score.keysig === undefined ? { staffKeys } : {}),
      ...(staffMeters && !statesTime(score) ? { staffMeters } : {}),
    });
  }
  remove(measure: number) {
    this.#write(measure, undefined);
  }
  /** Put the change of the encoding or transcription at `measure` back. */
  use(measure: number) {
    const change = this.#proposedAt(measure);
    if (change) this.#write(measure, change);
  }
  /** Take the keys away that the changes set for staff `n` (from 1) of the
      movement; with `none` give it the score's where it is set to have none. */
  dropStaffKeys(n: number, none: boolean) {
    for (const { measure, movement, own } of this.#stated) {
      const { [n]: key, ...staffKeys } = own.staffKeys ?? {};
      if (movement !== this.#inForm || key === undefined) continue;
      if (none && key !== "0") continue;
      const { staffKeys: _, ...others } = own;
      const { staves } = this.definitionOf(movement);
      if (none)
        staffKeys[n] = staffKeysig(this.inForceAt(measure).keysig, {
          ...staves[n - 1],
          keysig: undefined,
        });
      this.#reduce(measure, {
        ...others,
        ...(Object.keys(staffKeys).length ? { staffKeys } : {}),
      });
    }
  }
  snapshot(): DefinitionState {
    const form = this.#model.snapshot();
    const changes = this.#stated.map(
      ({ measure, own }): [number, DefChangeModel] => [
        measure,
        $state.snapshot(own),
      ],
    );
    const { staves, groups, keysig, time } = form;
    const key = textOf([
      staves.map(({ value, custom }) => [value, custom]),
      groups.map(({ value }) => value),
      keysig,
      time,
      changes,
    ]);
    return { form, changes, key };
  }
  /** Put back what `snapshot` gave. */
  restore({ form, changes }: DefinitionState) {
    this.#model.restore(form);
    this.#count = this.#model.staves.length;
    const own = new Map(changes);
    this.#measures.forEach(({ zone, place }) => {
      zone.change = structuredClone(own.get(place.measure));
    });
  }

  /** Measure `measure` with its zone on the pages. */
  placeAt = (measure: number): DefinitionPlace | undefined =>
    this.#measures[measure]?.place;

  /** The fields of the change at `measure`, which has one. */
  fieldsAt = (measure: number): ChangeFields =>
    new ChangeFields(
      () => this.changeAt(measure)!,
      (own) => this.#write(measure, own),
    );

  /** The uploaded encoding of the piece; null without one. */
  placed = $derived(this.#encoding?.placed ?? null);
  /** What the encoding has in the movement; null without one. */
  movement = $derived(this.#encoding?.held[this.#inForm] ?? null);

  /** The key and meter in force at `measure`, with the measure they are in
      force since. */
  inForceAt(measure: number): KeyMeter & { since: DefinitionPlace } {
    const movement = this.movementAt(measure);
    const change = this.changes.findLast(
      (c) => c.movement === movement && c.measure <= measure,
    );
    return change
      ? { ...change.after, since: change }
      : {
          ...keyMeterOf(this.definitionOf(movement)),
          since: this.movements[movement],
        };
  }

  /** The movement to define, which the form holds, by its index. */
  get inForm(): number {
    return this.#inForm;
  }

  /** The definition in force at measure `measure` of the movement, also with a
      time signature that cannot be read; null while the groups are invalid. */
  defAt(measure: number): ScoreDefModel | null {
    const def = this.#model.scoreDef;
    if (!this.#model.groupsValid) return null;
    const change = this.changes.findLast(
      (c) => c.movement === this.#inForm && c.measure <= measure,
    );
    if (!change) return def;
    const { after } = change;
    return withKeyMeter(def, {
      ...after,
      meterCount: after.meterCount.trim(),
    });
  }

  /** The values the task submits and a draft keeps: the movement's definition,
      and its changes. */
  values = $derived.by((): DefinitionValue[] =>
    this.movements.length
      ? [
          {
            kind: "movement",
            measure: this.movements[this.#inForm].measure,
            scoreDef: this.definitionOf(this.#inForm),
          },
          ...this.changes.flatMap(
            ({ measure, movement, before, after }): DefinitionValue[] =>
              movement === this.#inForm
                ? [
                    {
                      kind: "change",
                      measure,
                      change: changeValues(before, after),
                    },
                  ]
                : [],
          ),
        ]
      : [],
  );

  /** The definition in force at each measure of the movement as the encoding has
      it, with all its staves, from the first; empty without one. */
  #encoded = $derived.by((): ScoreDefModel[] => {
    const { movement } = this;
    if (!movement || !this.#proposal) return [];
    const { from, to } = movement;
    const staves = movement.staves.map(({ n, staff }) => ({
      ...staff,
      source: n,
    }));
    const def = { ...movement.def, staves };
    let inForce = keyMeterOf(def);
    return Array.from({ length: to - from }, (_, i) => {
      const change =
        i > 0 && proposedChange(this.#proposal!, from + i, staves, from);
      if (change)
        inForce = appliedChange(
          inForce,
          settledChange(inForce, change, staves),
        );
      return withKeyMeter(def, inForce);
    });
  });

  /**
   * Give staff `n` (from 1), taken back from the encoding, the key and time
   * signature the encoding has for it at each measure of the movement, stated
   * where the staff would have another. Where every staff `others` holds that
   * has the same in the encoding was given another, it has theirs.
   */
  #takeBack(n: number, others: StaffModel[]) {
    const from = this.movements[this.#inForm].measure;
    const model = this.#model;
    const staff = model.staves[n - 1];
    const keyOf = (def: ScoreDefModel, s: StaffModel) =>
      staffKeysig(def.keysig, s);
    const timeIn = (def: ScoreDefModel, s: StaffModel) =>
      timeOf(s.meter ?? def);
    const follows = (def: ScoreDefModel, s: StaffModel) =>
      !isPercussion(s) &&
      keyOf(def, s) === staffKeysig(def.keysig, { ...s, keysig: undefined });
    this.#encoded.forEach((there, i) => {
      const measure = from + i;
      const now = withKeyMeter(model.scoreDef, this.inForceAt(measure));
      const written = (source: StaffModel["source"]) =>
        there.staves.find((s) => s.source === source);
      const own = written(staff.source);
      if (!own) return;
      const pairs = others.flatMap((other) => {
        const was = written(other.source);
        const is = now.staves[model.staves.indexOf(other)];
        return was && is ? [{ was, is }] : [];
      });
      const alike = pairs.filter(({ was }) =>
        sameTime(timeIn(there, was), timeIn(there, own)),
      );
      const kept = alike.some(({ was, is }) =>
        sameTime(timeIn(there, was), timeIn(now, is)),
      );
      const time =
        kept || !alike.length ? timeIn(there, own) : timeIn(now, alike[0].is);
      const followers = follows(there, own)
        ? pairs.filter(({ was }) => follows(there, was))
        : [];
      const key =
        !followers.length ||
        followers.some(({ was, is }) => keyOf(there, was) === keyOf(now, is))
          ? keyOf(there, own)
          : staffKeysig(now.keysig, { ...staff, keysig: undefined });
      const has = now.staves[n - 1];
      const timed = !sameTime(time, timeIn(now, has));
      const keyed = key !== keyOf(now, has);
      if (measure === from) {
        if (timed) staff.meter = time;
        if (keyed) staff.keysig = key;
        model.settleTimes();
      } else if (timed || keyed) {
        const stated = this.#zoneAt(measure)?.change;
        this.#write(measure, {
          ...stated,
          ...(timed
            ? { staffMeters: { ...stated?.staffMeters, [n]: time } }
            : {}),
          ...(keyed ? { staffKeys: { ...stated?.staffKeys, [n]: key } } : {}),
        });
      }
    });
  }

  /**
   * The staves of the movement stand in another order: `from` gives per staff
   * its place before, or null for a new one. The keys and time signatures of
   * single staves its changes set go with their staves; a new staff that takes
   * its music from the encoding has those written there.
   */
  restaff(from: (number | null)[]) {
    const removed = from.length < this.#count;
    this.#count = from.length;
    this.#model.settleTimes();
    for (const { measure, movement, own } of this.#stated) {
      if (movement !== this.#inForm) continue;
      const { staffKeys, staffMeters, ...others } = own;
      const moved = <T>(had: Record<number, T> = {}): Record<number, T> =>
        Object.fromEntries(
          from.flatMap((was, k) =>
            was !== null && had[was + 1] ? [[k + 1, had[was + 1]]] : [],
          ),
        );
      const keys = moved(staffKeys);
      const times = moved(staffMeters);
      const change = {
        ...others,
        ...(Object.keys(keys).length ? { staffKeys: keys } : {}),
        ...(Object.keys(times).length ? { staffMeters: times } : {}),
      };
      // A change of removed staves alone goes with them; one without values yet
      // stays.
      if (removed && Object.keys(own).length) this.#reduce(measure, change);
      else this.#write(measure, change);
    }
    const { staves } = this.#model;
    from.forEach((was, k) => {
      if (was === null && staves[k].source)
        this.#takeBack(
          k + 1,
          staves.filter((_, i) => from[i] !== null),
        );
    });
  }

  /** Why the submission is refused, in score order, each with the measure to go
      to: the values no renderer can read, and the changes that change nothing.
      `part` is what to open there. */
  problems = $derived.by((): DefinitionProblem[] => {
    const at = this.movements[this.#inForm];
    if (!at) return [];
    const { measure } = at;
    const def = this.definitionOf(this.#inForm);
    const problems: DefinitionProblem[] = [];
    const unread = unreadTime(def.staves.length, openingTimes(def));
    if (unread !== null)
      problems.push({
        measure,
        part: "staves",
        text: capital(`${unread.text && `${unread.text}: `}${METER_PROBLEM}`),
        fix: { time: unread.time },
      });
    else if (!groupsFit(def.groups, def.staves.length))
      problems.push({
        measure,
        part: "groups",
        text: "Fix the staff groups.",
      });
    for (const change of this.changes) {
      if (change.movement !== this.#inForm) continue;
      const { measure, label, before, after, staves } = change;
      const unread = unreadTime(staves.length, after, before);
      if (unread)
        problems.push({
          measure,
          part: "changes",
          text: `Measure ${label}${unread.text && `, ${unread.text}`}: ${METER_PROBLEM}`,
          fix: { time: unread.time },
        });
      else if (changesNothing(change))
        problems.push({
          measure,
          part: "changes",
          text: emptyChangeProblem(label),
          fix: "remove",
        });
    }
    return problems;
  });

  /**
   * Read the definitions from the loaded score `d`, take that of `movement` into
   * the form and put the changes on the edit pages, which hold the measures of
   * `d`. A `fresh` movement after the first opens with the definition of the
   * one before it, with what the `transcription` reads there over it; one
   * whose staves of the `encoding` were not chosen yet opens with those of the
   * encoding. The changes the encoding or transcription has in a `fresh`
   * movement are set, beside any the score marks; else none is. Throws when the
   * score has no segments, no definition or no such movement, and when the
   * encoding cannot be read as the alignment recorded it.
   */
  load(
    d: SetupInput,
    {
      movement,
      transcription = null,
      encoding = null,
      fresh,
    }: DefinitionSource,
  ): void {
    // The score as the builder writes it, which gives the segments and the
    // definitions their ids.
    const mei = buildFacsimileMei(d.model, { withBreaks: true });
    const found = definitionStarts(mei, d.model.pages);
    if ("error" in found) throw new Error(found.error);
    const own = movementIndex(found, movement);
    if (own < 0) throw new Error(`The score has no ${segmentName(movement)}.`);
    let { movements } = found;
    let proposal = transcription;
    this.#encoding = null;
    if (encoding) {
      const placed = placedEncoding(encoding.upload, encoding.record);
      const opened = withEncodingStaves(
        movements,
        d.model,
        placed,
        encoding.staves,
      );
      movements = opened.movements;
      this.#encoding = { placed, held: opened.held };
      proposal = proposalOf(placed);
    } else if (fresh && own > 0) {
      const before = withoutIds(movements[own - 1].scoreDef);
      const read = transcription?.[movements[own].measure]?.readOver;
      // The key and meter in force before it: those of the movement before it
      // after its changes.
      let inForce = keyMeterOf(before);
      for (const { measure, change } of found.changes)
        if (
          measure > movements[own - 1].measure &&
          measure < movements[own].measure
        )
          inForce = appliedChange(
            inForce,
            settledChange(inForce, change, before.staves),
          );
      movements = movements.with(own, {
        ...movements[own],
        scoreDef: read
          ? read(withKeyMeter(before, keyMeterOf(inForce)))
          : before,
      });
    }
    this.#proposal = proposal;
    this.origin = encoding
      ? "encoding"
      : transcription
        ? "transcription"
        : null;
    this.segments = found.segments;
    this.movements = movements;
    this.#inForm = own;
    // The staves of the movement before are as they were decided on there.
    this.#model.load(d, movements[own].scoreDef, fresh && own === 0);
    this.#count = this.#model.staves.length;
    // The changes: the score's, and those proposed where nothing was entered.
    const changes = new Map(
      found.changes.map(({ measure, change }) => [measure, change]),
    );
    if (fresh && proposal)
      for (const [measure, change] of proposedChanges(
        proposal,
        movements.map(({ measure, scoreDef }) => ({
          measure,
          staves: scoreDef.staves,
        })),
      ))
        if (
          this.movementAt(measure) === own &&
          !Object.keys(changes.get(measure) ?? {}).length
        )
          changes.set(measure, change);
    this.#measures.forEach(({ zone, place }) => {
      zone.change = changes.get(place.measure);
    });
    for (const { measure, movement } of this.#stated)
      if (movement === own) this.#write(measure, this.#zoneAt(measure)?.change);
  }
}
