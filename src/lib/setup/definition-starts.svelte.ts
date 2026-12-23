// The score definition task of a piece divided by segment (`scoredef`): the
// places where a score definition starts (segment-definitions.ts), the one
// selected, the definition of each movement and the values of each change of
// key and time signature. The form (SetupModel) holds the definition of the
// movement the selected place lies in; the others are kept here. A movement
// without a definition of its own follows the one before it until something
// in it is changed. A change keeps the values the score or the volunteer
// states, and writes those that differ from the key and meter in force before
// it, or that nothing changes.

import {
  buildFacsimileMei,
  withoutIds,
  withStaffKeys,
  type DefChangeModel,
  type ScoreDefModel,
  type StaffModel,
} from "../mei-facsimile.ts";
import type { ProposedMeasure } from "../encoding-proposal.ts";
import type { SegmentRange } from "../mei-segments.ts";
import { groupsValid as groupsFit } from "../staff-groups.ts";
import { keysigText } from "../transposition.ts";
import type { SetupInput } from "./host.ts";
import {
  METER_NAMES,
  meterFields,
  meterTypeOf,
  meterValidOf,
  type MeterType,
} from "./score-def.ts";
import {
  appliedChange,
  changeValues,
  definitionStarts,
  readOver,
  emptyChangeProblem,
  followedStaffKey,
  keyMeterOf,
  settledChange,
  withProposedValues,
  type DefinitionStart,
  type DefinitionValue,
  type KeyMeter,
} from "./segment-definitions.ts";
import type { SetupModel } from "./setup-model.svelte.ts";

const METER_PROBLEM =
  "enter a valid time signature (at least 1 beat per measure).";

/** A definition as text, to tell whether it was changed; the xml:ids of its
    staves and groups are no change. */
const comparable = (def: ScoreDefModel): string =>
  JSON.stringify(withoutIds(def));

/** The change at a start as DefinitionStarts holds it: the values stated,
    and the key and meter in force before and after it. */
interface ChangeState {
  own: DefChangeModel;
  before: KeyMeter;
  after: KeyMeter;
  staves: StaffModel[];
}

/** A change's key and time signature as KeyTimeFields binds them, and the
    keys of single staves: the values in force after the change; setting one
    states it. */
export class ChangeFields {
  /** The number of the measure the change is at. */
  readonly label: string;
  #state: () => ChangeState;

  constructor(label: string, state: () => ChangeState) {
    this.label = label;
    this.#state = state;
  }

  #shown = () => this.#state().after;
  // The stated values, to set one; that nothing changes no longer holds.
  #own = () => {
    const { own } = this.#state();
    delete own.unchanged;
    return own;
  };

  /** Whether it is stated that nothing changes here, which drops the values. */
  get none() {
    return this.#state().own.unchanged === true;
  }
  set none(value: boolean) {
    const own = this.#own();
    if (value)
      for (const field of Object.keys(own) as (keyof DefChangeModel)[])
        delete own[field];
    if (value) own.unchanged = true;
  }

  /** The movement's staves. */
  get staves() {
    return this.#state().staves;
  }
  /** The key staff `n` (from 1) has without one of its own here. */
  followedKey(n: number): string {
    const { before, after, staves } = this.#state();
    return followedStaffKey(before, after.keysig, staves[n - 1], n);
  }
  /** The key set for staff `n` here; undefined for none. */
  staffKey(n: number): string | undefined {
    return this.#state().own.staffKeys?.[n];
  }
  setStaffKey(n: number, key: string | undefined) {
    const own = this.#own();
    const { [n]: _, ...others } = own.staffKeys ?? {};
    own.staffKeys = key === undefined ? others : { ...others, [n]: key };
  }

  get keysig() {
    return this.#shown().keysig;
  }
  set keysig(value: string) {
    this.#own().keysig = value;
  }
  get meterType(): MeterType {
    return meterTypeOf(this.#shown().meterSym);
  }
  set meterType(type: MeterType) {
    this.#setMeter(type, this.meterCount, this.meterUnit);
  }
  get meterCount() {
    return this.#shown().meterCount;
  }
  set meterCount(count: string) {
    this.#setMeter("numeric", count, this.meterUnit);
  }
  get meterUnit() {
    return this.#shown().meterUnit;
  }
  set meterUnit(unit: string) {
    this.#setMeter("numeric", this.meterCount, unit);
  }
  get meterValid() {
    return meterValidOf(this.meterType, this.meterCount);
  }

  #setMeter(type: MeterType, count: string, unit: string) {
    const own = this.#own();
    delete own.meterSym;
    delete own.meterCount;
    delete own.meterUnit;
    if (type === "numeric") {
      own.meterCount = count;
      own.meterUnit = unit;
    } else own.meterSym = type;
  }
}

export class DefinitionStarts {
  #model: SetupModel;
  #active: () => boolean;
  #input: SetupInput | null = null;

  /** The segments a score definition starts in, in score order; empty before
      a load and in any other task. */
  segments = $state.raw<SegmentRange[]>([]);
  /** The places where a score definition starts, in score order. */
  starts = $state.raw<DefinitionStart[]>([]);
  /** Per start, the change's values the score or the volunteer states;
      empty for a movement. */
  own = $state<DefChangeModel[]>([]);
  /** Per start, a change's fields; null for a movement. */
  fields = $state.raw<(ChangeFields | null)[]>([]);
  /** The selected start. */
  selected = $state(0);

  // Per start, a movement's definition as it was when the form left it; null
  // for a change and for a movement that follows the one before it.
  #kept = $state.raw<(ScoreDefModel | null)[]>([]);
  // Per start, what the transcription reads for a movement that follows the
  // one before it otherwise (readOver); null for none.
  #read = $state.raw<(ScoreDefModel | null)[]>([]);
  // The start of the movement in the form, and the form's definition as it
  // was loaded.
  #inForm = $state(0);
  #loaded = $state.raw("");

  /** `active` tells whether the task is a score definition by segment. */
  constructor(model: SetupModel, active: () => boolean) {
    this.#model = model;
    this.#active = active;
  }

  // The start of the movement start `i` lies in.
  #movementOf(i: number): number {
    while (i > 0 && this.starts[i].kind !== "movement") i--;
    return i;
  }

  /** The definition the movement that starts at `i` follows while nothing in
      it is changed: that of the movement before it, with what the
      transcription reads here. */
  #followedAt(i: number): ScoreDefModel {
    const before = withoutIds(this.#definitionOf(this.#movementOf(i - 1)));
    const read = this.#read[i];
    return read ? readOver(read, before) : before;
  }

  /** The definition of the movement that starts at `i`: its own, else the one
      it follows. */
  #definitionOf(i: number): ScoreDefModel {
    return i === this.#inForm
      ? this.#model.scoreDef
      : (this.#kept[i] ?? this.#followedAt(i));
  }

  /** Whether the movement that starts at `i` only copies the one before it. */
  #follows(i: number): boolean {
    if (this.#kept[i]) return false;
    return (
      i !== this.#inForm || comparable(this.#model.scoreDef) === this.#loaded
    );
  }

  /** Per start, the key and meter in force before and after a change; null
      for a movement. */
  chain = $derived.by(() => {
    let def: ScoreDefModel | null = null;
    let inForce: KeyMeter | null = null;
    return this.starts.map((start, i) => {
      if (start.kind === "movement") {
        def = this.#definitionOf(i);
        inForce = keyMeterOf(def);
        return null;
      }
      const before: KeyMeter = inForce ?? start.before;
      const { staves } = def ?? start.movementDef;
      const after = appliedChange(
        before,
        settledChange(before, this.own[i] ?? {}, staves),
      );
      inForce = after;
      return { before, after, staves };
    });
  });

  current = $derived(this.starts[this.selected] ?? null);
  /** The selected change's fields; null while a movement is selected. */
  change = $derived(
    this.current?.kind === "change" ? this.fields[this.selected] : null,
  );

  /** What the preview renders while a change is selected: the movement's
      staves with the key and meter in force after the change, null while
      a value is invalid; undefined while no change is selected. */
  changeDef = $derived.by((): ScoreDefModel | null | undefined => {
    const fields = this.change;
    const after = this.chain[this.selected]?.after;
    if (!fields || !after) return undefined;
    if (!fields.meterValid || !this.#model.groupsValid) return null;
    const def = this.#model.scoreDef;
    return {
      ...def,
      staves: withStaffKeys(def.staves, after.staffKeys),
      keysig: after.keysig,
      ...meterFields(
        meterTypeOf(after.meterSym),
        after.meterCount,
        after.meterUnit,
      ),
    };
  });

  /** The values the task submits: every change's, and the definition of each
      movement that has one of its own. */
  values = $derived.by((): DefinitionValue[] =>
    this.starts.flatMap((start, i): DefinitionValue[] => {
      const { measure } = start;
      if (start.kind === "movement") {
        // A copy is made when the score is built.
        return this.#follows(i) && !this.#read[i]
          ? []
          : [{ kind: "movement", measure, scoreDef: this.#definitionOf(i) }];
      }
      const { before, after } = this.chain[i]!;
      return [
        {
          kind: "change",
          measure,
          change: this.own[i].unchanged
            ? { unchanged: true }
            : changeValues(before, after),
        },
      ];
    }),
  );

  /** Why the submission is refused, and the start to go to: the first value
      no renderer can read, or change that changes nothing without stating
      so; null when there is none. */
  problem = $derived.by((): { at: number; text: string } | null => {
    for (const [i, start] of this.starts.entries()) {
      if (start.kind === "movement") {
        const def = this.#definitionOf(i);
        const name = `Movement ${start.movement}`;
        if (!meterValidOf(meterTypeOf(def.meterSym), def.meterCount))
          return { at: i, text: `${name}: ${METER_PROBLEM}` };
        if (!groupsFit(def.groups, def.staves.length))
          return { at: i, text: `${name}: fix the staff groups.` };
        continue;
      }
      if (!this.fields[i]!.meterValid)
        return { at: i, text: `Measure ${start.label}: ${METER_PROBLEM}` };
      const { before, after } = this.chain[i]!;
      if (
        !this.own[i].unchanged &&
        !Object.keys(changeValues(before, after)).length
      )
        return { at: i, text: emptyChangeProblem(start.label) };
    }
    return null;
  });

  /** The starts of segment `id`, by their indexes. */
  startsIn = (id: string): number[] =>
    this.starts.flatMap((s, i) => (s.segment === id ? [i] : []));

  /** What segment `id` sets, for the step list: the number of staves of the
      movement it starts, else the key and time signature of its first
      change. */
  summary = (id: string): string => {
    const i = this.startsIn(id)[0];
    if (i === undefined) return "";
    if (this.starts[i].kind === "movement") {
      const n = this.#definitionOf(i).staves.length;
      return `${n} ${n === 1 ? "staff" : "staves"}`;
    }
    if (this.own[i].unchanged) return "no change";
    const { before, after } = this.chain[i]!;
    const values = changeValues(before, after);
    const texts = [
      values.keysig === undefined ? "" : keysigText(values.keysig),
      values.meterSym
        ? METER_NAMES[values.meterSym as keyof typeof METER_NAMES]
        : values.meterCount || values.meterUnit
          ? `${after.meterCount}/${after.meterUnit}`
          : "",
    ].filter(Boolean);
    return texts.join(" · ") || "not set";
  };

  /** Select the start `i`; the form then holds its movement's definition. */
  select(i: number) {
    const movement = this.#movementOf(i);
    if (movement !== this.#inForm) {
      const def = this.#definitionOf(movement);
      const left = this.#inForm;
      this.#kept = this.#kept.with(
        left,
        this.#follows(left) ? null : this.#model.scoreDef,
      );
      this.#fill(movement, def);
    }
    this.selected = i;
  }

  /** Take the definition `def` of the movement that starts at `i` into the
      form. */
  #fill(i: number, def: ScoreDefModel) {
    this.#inForm = i;
    this.#model.load(this.#input!, def);
    this.#loaded = comparable(this.#model.scoreDef);
  }

  /**
   * Read the definition starts from the loaded score `d` and take the first
   * into the form; false in any other task. With `proposal`, what the piece's
   * uploaded encoding or transcription holds per measure, a definition the
   * score has no values for starts from it (withProposedValues); `transcribed`
   * tells that it is a transcription (readOver). Throws when
   * the score has no segments or no definition.
   */
  load(
    d: SetupInput,
    proposal: ProposedMeasure[] | null = null,
    transcribed = false,
  ): boolean {
    if (!this.#active()) return false;
    // The score as the builder writes it, which gives the segments and the
    // definitions their ids.
    const mei = buildFacsimileMei(d.model, { withBreaks: true });
    const found = definitionStarts(mei, d.model.pages);
    if ("error" in found) throw new Error(found.error);
    const starts = proposal
      ? withProposedValues(found.starts, d.model, proposal)
      : found.starts;
    this.#input = d;
    this.segments = found.segments;
    this.starts = starts;
    this.own = starts.map((s) => (s.kind === "change" ? { ...s.change } : {}));
    this.fields = starts.map((s, i) =>
      s.kind === "change"
        ? new ChangeFields(s.label, () => ({
            own: this.own[i],
            ...this.chain[i]!,
          }))
        : null,
    );
    const proposed = (s: DefinitionStart, i: number) =>
      s.measure > 0 && s !== found.starts[i];
    this.#read = starts.map((s, i) =>
      s.kind === "movement" && transcribed && proposed(s, i)
        ? s.scoreDef
        : null,
    );
    // A definition of its own: the first, one the score holds, one the
    // uploaded encoding proposes.
    this.#kept = starts.map((s, i) =>
      s.kind === "movement" &&
      (s.measure === 0 ||
        d.model.movementDefs?.[s.measure] ||
        (proposed(s, i) && !transcribed))
        ? s.scoreDef
        : null,
    );
    this.selected = 0;
    this.#fill(0, this.#kept[0]!);
    return true;
  }
}
