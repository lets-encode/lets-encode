// A segment's score definition task (`scoredef-<segment id>`): the score
// definitions that start in the segment (segment-definitions.ts), the one
// selected in the step list, and the values of each change of key and time
// signature. A movement's definition is the form's (SetupModel); a change
// keeps the values the score or the volunteer states, and writes those that
// differ from the key and meter in force before it.

import {
  buildFacsimileMei,
  type DefChangeModel,
  type ScoreDefModel,
} from "../mei-facsimile.ts";
import type { ProposedMeasure } from "../encoding-proposal.ts";
import type { ScoreSegment } from "../mei-segments.ts";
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
  emptyChangeProblem,
  keyMeterOf,
  segmentDefinitionStarts,
  withProposedValues,
  type DefinitionStart,
  type DefinitionValue,
  type KeyMeter,
} from "./segment-definitions.ts";
import type { SetupModel } from "./setup-model.svelte.ts";

/** A change's key and time signature as KeyTimeFields binds them: the
    values in force after the change; setting one states it. */
export class ChangeFields {
  /** The number of the measure the change is at. */
  readonly label: string;
  #own: () => DefChangeModel;
  #shown: () => KeyMeter;

  constructor(label: string, own: () => DefChangeModel, shown: () => KeyMeter) {
    this.label = label;
    this.#own = own;
    this.#shown = shown;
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
  #task: () => { segment: string; name: string } | null;

  /** The task's segment; null before a load and in any other task. */
  segment = $state.raw<ScoreSegment | null>(null);
  /** The score definitions that start in the segment, in score order. */
  starts = $state.raw<DefinitionStart[]>([]);
  /** Per start, the change's values the score or the volunteer states;
      empty for a movement. */
  own = $state<DefChangeModel[]>([]);
  /** Per start, a change's fields; null for a movement. */
  fields = $state.raw<(ChangeFields | null)[]>([]);
  /** The start selected in the step list. */
  selected = $state(0);

  /** `task` gives the task's segment id and the name of that id; null in
      any other task. */
  constructor(
    model: SetupModel,
    task: () => { segment: string; name: string } | null,
  ) {
    this.#model = model;
    this.#task = task;
  }

  /** Whether the task holds the definition of a movement, the form's. */
  holdsMovement = $derived(this.starts[0]?.kind === "movement");

  /** Per start, the key and meter in force before and after a change; null
      for a movement. A change follows the form's definition of its
      movement where the task holds it, and the changes before it. */
  chain = $derived.by(() => {
    let inForce: KeyMeter | null = this.holdsMovement
      ? keyMeterOf(this.#model.scoreDef)
      : null;
    return this.starts.map((start, i) => {
      if (start.kind === "movement") return null;
      const before = inForce ?? start.before;
      const after = appliedChange(before, this.own[i] ?? {});
      inForce = after;
      return { before, after };
    });
  });

  current = $derived(this.starts[this.selected] ?? null);
  /** The selected change's fields; null while a movement is selected. */
  change = $derived(
    this.current?.kind === "change" ? this.fields[this.selected] : null,
  );

  /** The segment's name: its label, else the name of its id. */
  name = $derived.by(() => this.segment?.label || this.#task()?.name || "");

  /** What the preview renders while a change is selected: the movement's
      staves with the key and meter in force after the change, null while
      a value is invalid; undefined while no change is selected. */
  changeDef = $derived.by((): ScoreDefModel | null | undefined => {
    const fields = this.change;
    const after = this.chain[this.selected]?.after;
    const start = this.current;
    if (!fields || !after || start?.kind !== "change") return undefined;
    if (!fields.meterValid) return null;
    if (this.holdsMovement && !this.#model.groupsValid) return null;
    return {
      ...(this.holdsMovement ? this.#model.scoreDef : start.movementDef),
      keysig: after.keysig,
      ...meterFields(
        meterTypeOf(after.meterSym),
        after.meterCount,
        after.meterUnit,
      ),
    };
  });

  /** The values each start submits. */
  values = $derived.by((): DefinitionValue[] =>
    this.starts.map((start, i) =>
      start.kind === "movement"
        ? {
            kind: "movement",
            measure: start.measure,
            scoreDef: this.#model.scoreDef,
          }
        : {
            kind: "change",
            measure: start.measure,
            change: changeValues(this.chain[i]!.before, this.chain[i]!.after),
          },
    ),
  );

  /** Why the submission is refused: the first change that changes nothing. */
  problem = $derived.by(() => {
    const i = this.values.findIndex(
      (v) => v.kind === "change" && !Object.keys(v.change).length,
    );
    return i < 0 ? null : emptyChangeProblem(this.starts[i].label);
  });

  /** Every change's time signature is one a renderer can read. */
  ready = $derived(this.fields.every((f) => !f || f.meterValid));

  /**
   * Read the segment's definition starts from the loaded score; returns the
   * definition the form opens with (the movement's, else the movement of
   * the first change), or undefined in any other task. With `proposal`, what
   * the piece's uploaded encoding holds per measure, a definition the score
   * has no values for starts from the encoding's (withProposedValues).
   * Throws when the segment is unknown or no definition starts in it.
   */
  load(
    d: SetupInput,
    proposal: ProposedMeasure[] | null = null,
  ): ScoreDefModel | undefined {
    const task = this.#task();
    if (task === null) return undefined;
    // The score as the builder writes it, which gives the segments and the
    // definitions their ids.
    const mei = buildFacsimileMei(d.model, { withBreaks: true });
    const found = segmentDefinitionStarts(
      mei,
      d.model.pages,
      task.segment,
      task.name,
    );
    if ("error" in found) throw new Error(found.error);
    this.segment = found.segment;
    const starts = proposal
      ? withProposedValues(found.starts, d.model, proposal)
      : found.starts;
    this.starts = starts;
    this.own = starts.map((s) => (s.kind === "change" ? { ...s.change } : {}));
    this.fields = starts.map((s, i) =>
      s.kind === "change"
        ? new ChangeFields(
            s.label,
            () => this.own[i],
            () => this.chain[i]!.after,
          )
        : null,
    );
    if (this.selected >= found.starts.length) this.selected = 0;
    const first = starts[0];
    return first.kind === "movement" ? first.scoreDef : first.movementDef;
  }
}
