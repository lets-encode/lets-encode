// The score definition task of a piece divided by segment (`scoredef`): the
// places where a score definition starts (segment-definitions.ts), the one
// selected, the definition of each movement and the values of each change of
// key and time signature. The form (SetupModel) holds the definition of the
// movement the selected place lies in; the others are kept here. A movement
// without a definition of its own follows the one before it until something
// in it is changed. A change keeps the values the score or the volunteer
// states, and writes those that differ from the key and meter in force before
// it, or that nothing changes.
//
// In a piece with an uploaded encoding each staff names the staff of the
// encoding its music comes from (StaffModel.source); a movement in which the
// encoding has the staves of the movement before it follows the choice made
// there.

import {
  buildFacsimileMei,
  sameScoreDef,
  withoutIds,
  withStaffKeys,
  type DefChangeModel,
  type ScoreDefModel,
  type StaffModel,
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
  emptyChangeProblem,
  followedStaffKey,
  keyMeterOf,
  movementIdOf,
  proposedStaffKeys,
  settledChange,
  withEncodingValues,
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
  // Per start, what puts the transcription's reading of a movement over the
  // definition it follows otherwise (ProposedMeasure.readOver); null for none.
  #read = $state.raw<(((def: ScoreDefModel) => ScoreDefModel) | null)[]>([]);
  // The piece's uploaded encoding with what it proposes per measure, and per
  // start of a movement what it has there; null for any other piece.
  #encoding = $state.raw<{
    placed: PlacedEncoding;
    proposal: ProposedMeasure[];
    movements: (EncodingMovement | null)[];
  } | null>(null);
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
    const at = this.#movementOf(i - 1);
    const before = withoutIds(this.#definitionOf(at));
    const movements = this.#encoding?.movements;
    if (movements)
      return proposedDefinition(movements[i]!, {
        movement: movements[at]!,
        def: before,
      });
    const read = this.#read[i];
    return read ? read({ ...before, ...this.#inForceBefore(i) }) : before;
  }

  /** The key and meter in force before the movement that starts at `i`: those
      of the movement before it after its changes. */
  #inForceBefore(i: number): KeyMeter {
    const movement = this.#movementOf(i - 1);
    const def = this.#definitionOf(movement);
    let inForce = keyMeterOf(def);
    for (let k = movement + 1; k < i; k++)
      inForce = appliedChange(
        inForce,
        settledChange(inForce, this.own[k] ?? {}, def.staves),
      );
    return keyMeterOf(inForce);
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

  /** The uploaded encoding of the piece; null without one. */
  placed = $derived(this.#encoding?.placed ?? null);
  /** What the encoding has in the movement the form holds; null without one. */
  movement = $derived(this.#encoding?.movements[this.#inForm] ?? null);

  /** What the preview renders while a change is selected: the movement's
      staves with the key and meter in force after the change, null while
      a value is invalid; undefined while no change is selected. */
  changeDef = $derived.by(() => this.#defAfter(this.selected));

  /** The definition in force at measure `measure` of the movement in the
      form; null while a value is invalid. */
  defAt(measure: number): ScoreDefModel | null {
    let at = this.#inForm;
    for (let i = at + 1; this.starts[i]?.kind === "change"; i++)
      if (this.starts[i].measure <= measure) at = i;
    const changed = this.#defAfter(at);
    if (changed !== undefined) return changed;
    return this.#model.meterValid && this.#model.groupsValid
      ? this.#model.scoreDef
      : null;
  }

  #defAfter(i: number): ScoreDefModel | null | undefined {
    const fields = this.fields[i];
    const after = this.chain[i]?.after;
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
  }

  /** The values the task submits: every change's, and the definition of each
      movement that has one of its own or takes its music from an uploaded
      encoding. */
  values = $derived.by(() => this.#valuesOf(false));
  /** The values a draft keeps: without the movements that follow the one
      before them, which follow it again when the draft is loaded. */
  draftValues = $derived.by(() => this.#valuesOf(true));

  #valuesOf = (draft: boolean): DefinitionValue[] =>
    this.starts.flatMap((start, i): DefinitionValue[] => {
      const { measure } = start;
      if (start.kind === "movement") {
        // A copy is made when the score is built.
        return this.#follows(i) && !this.#read[i] && (draft || !this.#encoding)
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
    });

  /**
   * The staves of the movement in the form stand in another order: `from`
   * gives per staff its place before, or null for a new one. The keys of single
   * staves its changes set go with their staves, and so do those of the later
   * movements that follow it; a new staff that takes its music from the
   * encoding has the keys written there.
   */
  restaff(from: (number | null)[]) {
    const proposal = this.#encoding?.proposal;
    for (let i = this.#inForm + 1; i < this.starts.length; i++) {
      const start = this.starts[i];
      if (start.kind === "movement") {
        if (this.#kept[i]) break;
        continue;
      }
      const own = this.own[i];
      const { staves } = this.#definitionOf(this.#movementOf(i));
      const written = proposal
        ? proposedStaffKeys(proposal, start.measure, staves)
        : {};
      if (!own.staffKeys && !Object.keys(written).length) continue;
      own.staffKeys = Object.fromEntries(
        from.flatMap((was, k) => {
          const key = was === null ? written[k + 1] : own.staffKeys?.[was + 1];
          return key === undefined ? [] : [[k + 1, key]];
        }),
      );
    }
  }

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
   * transcription holds per measure, a definition the score has no values for
   * starts from it (withProposedValues); `transcribed` tells that a movement
   * follows it with the definition before it. With `encoding`, the piece's
   * uploaded encoding, each movement whose staves were not chosen yet opens
   * with those of the encoding, and with `fresh` each change without values
   * with the encoding's (withEncodingValues). `fresh` tells that nothing was
   * entered yet: else no value is proposed, and a movement follows the
   * transcription where its definition is still the one read there. Throws when
   * the score has no segments or no definition, and when the encoding cannot be
   * read as the alignment recorded it.
   */
  load(
    d: SetupInput,
    proposal: ProposedMeasure[] | null = null,
    transcribed = false,
    encoding: UploadedEncoding | null = null,
    fresh = false,
  ): boolean {
    if (!this.#active()) return false;
    // The score as the builder writes it, which gives the segments and the
    // definitions their ids.
    const mei = buildFacsimileMei(d.model, { withBreaks: true });
    const found = definitionStarts(mei, d.model.pages);
    if ("error" in found) throw new Error(found.error);
    let starts =
      proposal && fresh
        ? withProposedValues(found.starts, d.model, proposal)
        : found.starts;
    this.#encoding = null;
    if (encoding) {
      const placed = placedEncoding(encoding.upload, encoding.record);
      const proposed = proposalOf(placed);
      const opened = withEncodingValues(
        found.starts,
        d.model,
        placed,
        fresh ? proposed : null,
        encoding.staves,
      );
      starts = opened.starts;
      this.#encoding = {
        placed,
        proposal: proposed,
        movements: opened.movements,
      };
    }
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
    this.#read = starts.map((s) =>
      s.kind === "movement" && transcribed && s.measure > 0
        ? (proposal?.[s.measure]?.readOver ?? null)
        : null,
    );
    // A definition of its own: the first, and one the score holds; from an
    // uploaded encoding one whose staves were chosen, or are not those of the
    // movement before.
    const movements = this.#encoding?.movements;
    this.#kept = starts.map((s, i) =>
      s.kind === "movement" &&
      (s.measure === 0 ||
        (movements && encoding
          ? encoding.staves[movementIdOf(s, d.model)] ||
            !sameStaves(movements[i]!, movements[this.#movementOf(i - 1)]!)
          : d.model.movementDefs?.[s.measure] || (!fresh && this.#read[i])))
        ? s.scoreDef
        : null,
    );
    // One the score holds as the transcription reads it follows.
    this.#inForm = -1;
    this.#kept.forEach((def, i) => {
      if (def && this.#read[i] && sameScoreDef(def, this.#followedAt(i)))
        this.#kept = this.#kept.with(i, null);
    });
    this.selected = 0;
    this.#fill(0, this.#kept[0]!);
    return true;
  }
}
