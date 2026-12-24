// The score definition form's working copy of the score definition: the staves,
// the staff groups, the key and the time signature, with their validity and
// the definition they make.

import { untrack } from "svelte";
import { SvelteSet } from "svelte/reactivity";
import type { SetupInput } from "./host.ts";
import {
  timeOf,
  type ScoreDefModel,
  type StaffGroupModel,
  type StaffModel,
  type TimeSignature,
} from "../mei-facsimile.ts";
import {
  groupsValid as groupsFit,
  guessOneInstrument,
  sortGroups,
} from "../staff-groups.ts";
import { setClef as setStaffClef } from "../staff-edit.ts";
import { StaffPitchEditor } from "../staff-pitch.svelte.ts";
import {
  meterFields,
  meterTypeOf,
  meterValidOf,
  type MeterType,
} from "./score-def.ts";

/** The form's values as the undo history keeps them: each staff and group with
    the object that holds it, which stays the same when they are put back. */
export interface FormState {
  staves: {
    ref: StaffModel;
    value: StaffModel;
    /** StaffPitchEditor.chosen and .custom. */
    chosen: boolean;
    custom: boolean;
  }[];
  groups: { ref: StaffGroupModel; value: StaffGroupModel; chosen: boolean }[];
  keysig: string;
  time: TimeSignature;
}

const mark = <T>(set: Set<T>, item: T, on: boolean) =>
  on ? set.add(item) : set.delete(item);
function write<T extends object>(ref: T, value: T): T {
  for (const key of Object.keys(ref))
    if (!(key in value)) delete ref[key as keyof T];
  return Object.assign(ref, structuredClone(value));
}

export interface SetupModelHost {
  /** Whether the viewer holds the task and edits it. */
  canEdit: () => boolean;
  taskId: () => string;
}

export class SetupModel {
  staves = $state<StaffModel[]>([]);
  groups = $state<StaffGroupModel[]>([]);
  keysig = $state("0");
  #time = $state<TimeSignature>({
    meterCount: "4",
    meterUnit: "4",
    meterSym: "",
  });
  /** Groups whose one-instrument value the volunteer set or the file holds;
      the others follow the guess from the labels and clefs. */
  readonly instrChosen = new SvelteSet<StaffGroupModel>();
  // The staves hidden in the preview, held by the staff itself: it takes its
  // state along when it is moved, and a loaded definition has none.
  readonly #hidden = new SvelteSet<StaffModel>();
  /** The staves' transposition fields (StaffPitchSelects, StaffCustomPitch). */
  readonly pitch = new StaffPitchEditor(() => this.keysig);
  #labelsReadFor = $state<string | null>(null);
  /** Whether the loaded score holds notation (SetupInput). */
  #hasNotation = false;
  /** Whether the form was filled from the viewer's saved work. */
  #saved = false;
  #host: SetupModelHost;

  /** The score's time signature; a single staff's own is the score's. */
  time = $derived.by((): TimeSignature => {
    const [only, ...more] = this.staves;
    return timeOf((more.length ? null : only?.meter) ?? this.#time);
  });
  #setTime(type: MeterType, count: string, unit: string) {
    if (this.staves.length === 1) this.staves[0].meter = undefined;
    this.#time = {
      meterCount: count,
      meterUnit: unit,
      meterSym: type === "numeric" ? "" : type,
    };
  }
  get meterType(): MeterType {
    return meterTypeOf(this.time.meterSym);
  }
  set meterType(type: MeterType) {
    this.#setTime(type, this.meterCount, this.meterUnit);
  }
  get meterCount() {
    return this.time.meterCount;
  }
  set meterCount(count: string) {
    this.#setTime(this.meterType, count, this.meterUnit);
  }
  get meterUnit() {
    return this.time.meterUnit;
  }
  set meterUnit(unit: string) {
    this.#setTime(this.meterType, this.meterCount, unit);
  }

  // The submission waits for a whole number of beats above zero.
  meterValid = $derived(meterValidOf(this.meterType, this.meterCount));

  // Groups must fit the staves and nest without crossing (staff-groups.ts).
  groupsValid = $derived(groupsFit(this.groups, this.staves.length));

  scoreDef = $derived<ScoreDefModel>({
    staves: this.staves.map((s) => ({ ...s, label: s.label.trim() })),
    groups: this.groups.map((g) => ({ ...g, label: g.label.trim() })),
    keysig: this.keysig,
    ...meterFields(this.meterType, this.meterCount, this.meterUnit),
  });

  /** The groups in staff order, an outer group before the groups inside it. */
  ordered = $derived(sortGroups(this.groups));

  /** The places (0-based) of the staves hidden in the preview. Hiding is part of
      the view: neither the definition nor anything counted from it follows. */
  hiddenStaves = $derived(
    this.staves.flatMap((staff, i) => (this.#hidden.has(staff) ? [i] : [])),
  );
  /** Hide staff `i` in the preview, or show it again; the last one shown
      stays. */
  toggleStaff = (i: number) => {
    const staff = this.staves[i];
    if (this.#hidden.delete(staff)) return;
    if (this.hiddenStaves.length < this.staves.length - 1)
      this.#hidden.add(staff);
  };
  showAllStaves = () => this.#hidden.clear();

  constructor(host: SetupModelHost) {
    this.#host = host;
  }

  /** Take the loaded task's definition, or `def`, into the form. */
  load(d: SetupInput, def: ScoreDefModel = d.model.scoreDef) {
    this.#hasNotation = d.hasNotation;
    this.#saved = Boolean(d.workSource);
    this.#hidden.clear();
    this.staves = def.staves.map((s) => ({ ...s }));
    this.groups = def.groups.map((g) => ({ ...g }));
    // A loaded group's one-instrument value is kept, not guessed again.
    this.instrChosen.clear();
    this.groups.forEach((g) => this.instrChosen.add(g));
    this.keysig = def.keysig;
    this.#time = timeOf(def);
  }

  snapshot(): FormState {
    return {
      staves: this.staves.map((ref) => ({
        ref,
        value: $state.snapshot(ref),
        chosen: this.pitch.chosen.has(ref),
        custom: this.pitch.custom.has(ref),
      })),
      groups: this.groups.map((ref) => ({
        ref,
        value: $state.snapshot(ref),
        chosen: this.instrChosen.has(ref),
      })),
      keysig: this.keysig,
      time: $state.snapshot(this.#time),
    };
  }
  /** Put back what `snapshot` gave. */
  restore({ staves, groups, keysig, time }: FormState) {
    this.staves = staves.map(({ ref, value, chosen, custom }) => {
      mark(this.pitch.chosen, ref, chosen);
      mark(this.pitch.custom, ref, custom);
      return write(ref, value);
    });
    this.groups = groups.map(({ ref, value, chosen }) => {
      mark(this.instrChosen, ref, chosen);
      return write(ref, value);
    });
    this.keysig = keysig;
    this.#time = { ...time };
    // One staff at least is shown in the preview.
    if (this.hiddenStaves.length === this.staves.length) this.showAllStaves();
  }

  /** Run inside an `$effect`: a group whose one-instrument value nobody
      chose follows the guess from the labels and clefs. */
  followInstrumentGuess() {
    for (const g of this.groups) {
      if (this.instrChosen.has(g)) continue;
      const guess = g.symbol === "brace" && guessOneInstrument(g, this.staves);
      if (g.oneInstrument !== guess) g.oneInstrument = guess;
    }
  }

  setOneInstrument(g: StaffGroupModel, value: boolean) {
    g.oneInstrument = value;
    this.instrChosen.add(g);
  }

  /** Whether the groups stay valid with one group's values changed. */
  fitsWith = (g: StaffGroupModel, change: Partial<StaffGroupModel>) =>
    groupsFit(
      this.groups.map((h) => (h === g ? { ...h, ...change } : h)),
      this.staves.length,
    );

  // The staff edits against the score's key (staff-edit.ts).
  setClef = (staff: StaffModel, key: string) =>
    setStaffClef(this.keysig, staff, key);

  /** Run inside an `$effect`: labels already in the campaign's score fill the
      transpositions once the holder opens the task. Where the score holds
      notation, and in saved work, a staff without a transposition has none. */
  fillLabelsOnce() {
    if (
      !this.#host.canEdit() ||
      this.staves.length === 0 ||
      this.#hasNotation ||
      this.#saved ||
      this.#labelsReadFor === this.#host.taskId()
    )
      return;
    this.#labelsReadFor = this.#host.taskId();
    untrack(() =>
      this.staves.forEach((staff) => this.pitch.fillFromLabel(staff)),
    );
  }
}
