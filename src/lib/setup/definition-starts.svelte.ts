// The score definition task (`scoredef`): the definition of each movement and
// the changes of key and time signature within them (segment-definitions.ts).
// The form (SetupModel) holds the definition of one movement; the others are
// kept here. A movement without a definition of its own follows the one before
// it until something in it is changed. A change stands on its measure of the
// edit pages (EditZone.change), whose history takes it back; it keeps the
// values the score or the volunteer states, and is submitted with those that
// differ from the key and meter in force before it.
//
// In a piece with an uploaded encoding each staff names the staff of the
// encoding its music comes from (StaffModel.source); a movement in which the
// encoding has the staves of the movement before it follows the choice made
// there. The encoding, or the transcription of a piece prepared by OMR,
// proposes changes with their values.

import {
  buildFacsimileMei,
  sameScoreDef,
  sameTime,
  staffKeysig,
  statesTime,
  timeOf,
  withoutIds,
  type DefChangeModel,
  type ScoreDefModel,
  type StaffModel,
  type TimeSignature,
} from "../mei-facsimile.ts";
import {
  placedEncoding,
  proposedDefinition,
  sameStaves,
  type EncodingMovement,
  type PlacedEncoding,
} from "../encoding-movements.ts";
import { proposalOf, type ProposedMeasure } from "../encoding-proposal.ts";
import type { UploadedEncoding } from "../segment-submission.ts";
import type { SegmentRange } from "../mei-segments.ts";
import { groupsValid as groupsFit } from "../staff-groups.ts";
import type { EditPage, EditZone } from "../zones/edit-pages.ts";
import type { SetupInput } from "./host.ts";
import {
  meterFields,
  meterTypeOf,
  meterValidOf,
  type MeterType,
} from "./score-def.ts";
import {
  appliedChange,
  changeValues,
  definitionStarts,
  emptyChangeProblem,
  followedStaffKey,
  followedStaffTime,
  keyMeterOf,
  movementIdOf,
  proposedChange,
  proposedChanges,
  settledChange,
  withEncodingStaves,
  withKeyMeter,
  withProposedValues,
  type DefinitionPlace,
  type DefinitionValue,
  type KeyMeter,
  type MovementStart,
} from "./segment-definitions.ts";
import { comparable as textOf } from "./setup-history.svelte.ts";
import type { FormState, SetupModel } from "./setup-model.svelte.ts";

const METER_PROBLEM =
  "enter a valid time signature (at least 1 beat per measure).";

/** A definition as text, to tell whether it was changed; the xml:ids of its
    staves and groups are no change. */
const comparable = (def: ScoreDefModel): string =>
  JSON.stringify(withoutIds(def));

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

const meterValid = ({ after }: ChangeState): boolean =>
  meterValidOf(meterTypeOf(after.meterSym), after.meterCount);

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

/** A change's key and time signature as KeyTimeFields binds them, and those of
    single staves: the values in force after the change; setting one
    states it. */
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
    return own.keysig === undefined
      ? followedStaffKey(before, after.keysig, staves[n - 1], n)
      : staffKeysig(after.keysig, staves[n - 1]);
  }
  /** The key set for staff `n` here; undefined for none. */
  staffKey(n: number): string | undefined {
    return this.#state().own.staffKeys?.[n];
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
  /** The time signature set for staff `n` here; undefined for none. */
  staffTime(n: number): TimeSignature | undefined {
    return this.#state().own.staffMeters?.[n];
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
  get meterType(): MeterType {
    return meterTypeOf(this.#state().after.meterSym);
  }
  set meterType(type: MeterType) {
    this.#setMeter(type, this.meterCount, this.meterUnit);
  }
  get meterCount() {
    return this.#state().after.meterCount;
  }
  set meterCount(count: string) {
    this.#setMeter("numeric", count, this.meterUnit);
  }
  get meterUnit() {
    return this.#state().after.meterUnit;
  }
  set meterUnit(unit: string) {
    this.#setMeter("numeric", this.meterCount, unit);
  }
  get meterValid() {
    return meterValid(this.#state());
  }

  #setMeter(type: MeterType, count: string, unit: string) {
    const { own, before, staves } = this.#state();
    const { meterSym, meterCount, meterUnit, staffMeters, ...others } = own;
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
}

export interface DefinitionStartsHost {
  /** The edit pages, whose measures hold the changes. */
  pages: () => EditPage[];
}

/** What is entered for the movement in the form and in the changes, as the undo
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
  #input: SetupInput | null = null;

  /** The piece's segments, in score order; empty before a load. */
  segments = $state.raw<SegmentRange[]>([]);
  /** The movements, in score order. */
  movements = $state.raw<MovementStart[]>([]);

  // Per movement, its definition as it was when the form left it; null for one
  // that follows the one before it.
  #kept = $state.raw<(ScoreDefModel | null)[]>([]);
  // Per movement, what puts the transcription's reading of it over the
  // definition it follows otherwise (ProposedMeasure.readOver); null for none.
  #read = $state.raw<(((def: ScoreDefModel) => ScoreDefModel) | null)[]>([]);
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
  // The movement in the form, and the form's definition as it was loaded.
  #inForm = $state(0);
  #loaded = $state.raw("");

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

  /** The definition movement `i` follows while nothing in it is changed: that
      of the movement before it, with what the transcription reads here. */
  #followedAt(i: number): ScoreDefModel {
    const before = withoutIds(this.#definitionOf(i - 1));
    const held = this.#encoding?.held;
    if (held)
      return proposedDefinition(held[i], {
        movement: held[i - 1],
        def: before,
      });
    const read = this.#read[i];
    if (!read) return before;
    // The key and meter in force before it: those of the movement before it
    // after its changes.
    let inForce = keyMeterOf(before);
    for (const { movement, own } of this.#stated)
      if (movement === i - 1)
        inForce = appliedChange(
          inForce,
          settledChange(inForce, own, before.staves),
        );
    return read(withKeyMeter(before, keyMeterOf(inForce)));
  }

  /** The definition of movement `i`: its own, else the one it follows. */
  #definitionOf(i: number): ScoreDefModel {
    return i === this.#inForm
      ? this.#model.scoreDef
      : (this.#kept[i] ?? this.#followedAt(i));
  }

  /** Whether movement `i` only copies the one before it. */
  #follows(i: number): boolean {
    if (this.#kept[i]) return false;
    return (
      i !== this.#inForm || comparable(this.#model.scoreDef) === this.#loaded
    );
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
        const def = this.#definitionOf(movement);
        inForce = keyMeterOf(def);
        staves = def.staves;
      }
      const before = inForce;
      const after = appliedChange(
        before,
        settledChange(before, change.own, staves),
      );
      const proposed =
        proposal && proposedChange(proposal, change.measure, staves);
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

  /** The changes of the encoding or transcription that are not used, with the
      values they state. */
  unused = $derived.by((): (DefinitionPlace & { change: DefChangeModel })[] =>
    this.#proposal
      ? [
          ...proposedChanges(
            this.#proposal,
            this.movements.map(({ measure }, i) => ({
              measure,
              staves: this.#definitionOf(i).staves,
            })),
          ),
        ].flatMap(([measure, change]) => {
          const found = this.#measures[measure];
          return found && !found.zone.change
            ? [{ ...found.place, change }]
            : [];
        })
      : [],
  );

  #write(measure: number, change: DefChangeModel | undefined) {
    const zone = this.#zoneAt(measure);
    if (zone) zone.change = change;
  }
  /** What the encoding or transcription has at `measure`; null for no change. */
  #proposedAt(measure: number): DefChangeModel | null {
    const { staves } = this.#definitionOf(this.movementAt(measure));
    return this.#proposal && proposedChange(this.#proposal, measure, staves);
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
  /** Put back what `snapshot` gave, while the same movement is in the form. */
  restore({ form, changes }: DefinitionState) {
    this.#model.restore(form);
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
  /** What the encoding has in the movement the form holds; null without one. */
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
          ...keyMeterOf(this.#definitionOf(movement)),
          since: this.movements[movement],
        };
  }

  /** The definition in force at measure `measure` of the movement in the
      form; null while a value is invalid. */
  defAt(measure: number): ScoreDefModel | null {
    const def = this.#model.scoreDef;
    if (!this.#model.meterValid || !this.#model.groupsValid) return null;
    const change = this.changes.findLast(
      (c) => c.movement === this.#inForm && c.measure <= measure,
    );
    if (!change) return def;
    if (!meterValid(change)) return null;
    const { after } = change;
    return withKeyMeter(def, {
      ...after,
      meterCount: after.meterCount.trim(),
    });
  }

  /** The values the task submits: every change's, and the definition of each
      movement that has one of its own or takes its music from an uploaded
      encoding. */
  values = $derived.by(() => this.#valuesOf(false));
  /** The values a draft keeps: without the movements that follow the one
      before them, which follow it again when the draft is loaded. */
  draftValues = $derived.by(() => this.#valuesOf(true));

  #valuesOf = (draft: boolean): DefinitionValue[] => [
    ...this.movements.flatMap(({ measure }, i): DefinitionValue[] =>
      // A copy is made when the score is built.
      this.#follows(i) && !this.#read[i] && (draft || !this.#encoding)
        ? []
        : [{ kind: "movement", measure, scoreDef: this.#definitionOf(i) }],
    ),
    ...this.changes.map(
      ({ measure, before, after }): DefinitionValue => ({
        kind: "change",
        measure,
        change: changeValues(before, after),
      }),
    ),
  ];

  /**
   * The staves of the movement in the form stand in another order: `from`
   * gives per staff its place before, or null for a new one. The keys and time
   * signatures of single staves its changes set go with their staves, and so do
   * those of the later movements that follow it; a new staff that takes its music
   * from the encoding has those written there, and brings the changes that are
   * its alone.
   */
  restaff(from: (number | null)[]) {
    let last = this.#inForm;
    while (last + 1 < this.movements.length && !this.#kept[last + 1]) last++;
    const end = this.movements[last + 1]?.measure ?? this.#measures.length;
    const starts = this.movements.map(({ measure }) => measure);
    const first = this.movements[this.#inForm].measure;
    for (let measure = first; measure < end; measure++) {
      const own = this.#zoneAt(measure)?.change;
      const read = this.#proposal?.[measure];
      if (starts.includes(measure) || !(own || read?.keyed || read?.metered))
        continue;
      const { staffKeys, staffMeters, ...others } = own ?? {};
      const {
        staffKeys: keysThere,
        staffMeters: timesThere,
        ...score
      } = this.#proposedAt(measure) ?? {};
      // Without a change there, only one of new staves alone is set.
      const taken = own || !Object.keys(score).length;
      const moved = <T>(
        had: Record<number, T> | undefined,
        there: Record<number, T> | undefined,
      ): Record<number, T> =>
        Object.fromEntries(
          from.flatMap((was, k) => {
            const value =
              was === null ? taken && there?.[k + 1] : had?.[was + 1];
            return value ? [[k + 1, value]] : [];
          }),
        );
      const keys = moved(staffKeys, keysThere);
      const times = moved(staffMeters, timesThere);
      const change: DefChangeModel = {
        ...others,
        ...(Object.keys(keys).length ? { staffKeys: keys } : {}),
        ...(Object.keys(times).length ? { staffMeters: times } : {}),
      };
      const had = [staffKeys, staffMeters].some(
        (values) => Object.keys(values ?? {}).length,
      );
      if (Object.keys(change).length) this.#write(measure, change);
      // A change of removed staves alone goes with them.
      else if (had) this.#write(measure, undefined);
    }
  }

  /** The name of movement `i`. */
  #nameOf(i: number): string {
    const at = this.movements[i]?.measure;
    const first = this.segments.find(({ from }) => from === at);
    return (
      first?.movement ||
      (first?.kind === "mdiv" && first.label) ||
      `Movement ${i + 1}`
    );
  }
  /** Why the submission is refused, in score order, each with the measure to go
      to: the values no renderer can read, and the changes that change nothing.
      `part` is what to open there. */
  problems = $derived.by((): DefinitionProblem[] => {
    const problems = this.movements.flatMap(({ measure }, i) => {
      const def = this.#definitionOf(i);
      const name = this.#nameOf(i);
      const refuse = (
        part: "staves" | "groups",
        text: string,
      ): DefinitionProblem[] => [{ measure, part, text: `${name}: ${text}` }];
      if (!meterValidOf(meterTypeOf(def.meterSym), def.meterCount))
        return refuse("staves", METER_PROBLEM);
      return groupsFit(def.groups, def.staves.length)
        ? []
        : refuse("groups", "fix the staff groups.");
    });
    const changes = this.changes.flatMap((change): DefinitionProblem[] => {
      const { measure, label } = change;
      const movement =
        this.movements.length > 1 ? this.#nameOf(change.movement) : "";
      const text = !meterValid(change)
        ? `Measure ${label}${movement && ` of ${movement}`}: ${METER_PROBLEM}`
        : changesNothing(change)
          ? emptyChangeProblem(label, movement)
          : null;
      return text ? [{ measure, part: "changes", text }] : [];
    });
    return [...problems, ...changes].sort((a, b) => a.measure - b.measure);
  });

  /** The segment with the xml:id `id`. */
  segmentOf = (id: string): SegmentRange | undefined =>
    this.segments.find((s) => s.id === id);
  /** Whether segment `id` is the first of its movement. */
  opens = (id: string): boolean => {
    const from = this.segmentOf(id)?.from;
    return this.movements.some(({ measure }) => measure === from);
  };
  /** The changes in segment `id`. */
  changesIn = (id: string): ChangeState[] => {
    const s = this.segmentOf(id);
    return s
      ? this.changes.filter((c) => c.measure >= s.from && c.measure < s.to)
      : [];
  };

  /** What segment `id` sets, for the step list: the number of staves of the
      movement it starts, and of its changes. */
  summary = (id: string): string => {
    const n = this.changesIn(id).length;
    const changes = n ? `${n} change${n === 1 ? "" : "s"}` : "no changes";
    const from = this.segmentOf(id)?.from ?? 0;
    if (!this.opens(id)) return changes;
    const staves = this.#definitionOf(this.movementAt(from)).staves.length;
    return `${staves} ${staves === 1 ? "staff" : "staves"} · ${changes}`;
  };

  /** Take the definition of the movement measure `measure` lies in into the
      form. */
  openMovement(measure: number) {
    const movement = this.movementAt(measure);
    if (movement === this.#inForm) return;
    const def = this.#definitionOf(movement);
    const left = this.#inForm;
    this.#kept = this.#kept.with(
      left,
      this.#follows(left) ? null : this.#model.scoreDef,
    );
    this.#fill(movement, def);
  }

  /** Take the definition `def` of movement `i` into the form. */
  #fill(i: number, def: ScoreDefModel) {
    this.#inForm = i;
    this.#model.load(this.#input!, def);
    this.#loaded = comparable(this.#model.scoreDef);
  }

  /**
   * Read the definitions from the loaded score `d`, take the first movement's
   * into the form and put the changes on the edit pages, which hold the
   * measures of `d`. `transcription` is what the piece's transcription has per
   * measure: a movement the score has no values for starts from it
   * (withProposedValues) and follows it with the definition before it. With
   * `encoding`, the piece's uploaded encoding, each movement whose staves were
   * not chosen yet opens with those of the encoding. `fresh` tells that
   * nothing was entered yet: the changes of the encoding or transcription are
   * then set, beside any the score marks; else none is, and a movement follows
   * the transcription where its definition is still the one read there. Throws
   * when the score has no segments or no definition, and when the encoding cannot
   * be read as the alignment recorded it.
   */
  load(
    d: SetupInput,
    transcription: ProposedMeasure[] | null = null,
    encoding: UploadedEncoding | null = null,
    fresh = false,
  ): void {
    // The score as the builder writes it, which gives the segments and the
    // definitions their ids.
    const mei = buildFacsimileMei(d.model, { withBreaks: true });
    const found = definitionStarts(mei, d.model.pages);
    if ("error" in found) throw new Error(found.error);
    let movements =
      transcription && fresh
        ? withProposedValues(found.movements, d.model, transcription)
        : found.movements;
    let opened: { placed: PlacedEncoding; held: EncodingMovement[] } | null =
      null;
    let proposal = transcription;
    if (encoding) {
      const placed = placedEncoding(encoding.upload, encoding.record);
      const { movements: withStaves, held } = withEncodingStaves(
        found.movements,
        d.model,
        placed,
        encoding.staves,
      );
      movements = withStaves;
      opened = { placed, held };
      proposal = proposalOf(placed);
    }
    this.#input = d;
    this.#encoding = opened;
    this.#proposal = proposal;
    this.origin = encoding
      ? "encoding"
      : transcription
        ? "transcription"
        : null;
    this.segments = found.segments;
    this.movements = movements;
    this.#read = movements.map(({ measure }) =>
      measure > 0 ? (transcription?.[measure]?.readOver ?? null) : null,
    );
    // A definition of its own: the first, and one the score holds; from an
    // uploaded encoding one whose staves were chosen, or are not those of the
    // movement before.
    this.#kept = movements.map((start, i) =>
      i === 0 ||
      (opened && encoding
        ? encoding.staves[movementIdOf(start, d.model)] ||
          !sameStaves(opened.held[i], opened.held[i - 1])
        : d.model.movementDefs?.[start.measure] || (!fresh && this.#read[i]))
        ? start.scoreDef
        : null,
    );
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
        if (!Object.keys(changes.get(measure) ?? {}).length)
          changes.set(measure, change);
    this.#measures.forEach(({ zone, place }) => {
      zone.change = changes.get(place.measure);
    });
    // One the score holds as the transcription reads it follows.
    this.#inForm = -1;
    this.#kept.forEach((def, i) => {
      if (def && this.#read[i] && sameScoreDef(def, this.#followedAt(i)))
        this.#kept = this.#kept.with(i, null);
    });
    this.#fill(0, this.#kept[0]!);
  }
}
