// The score definition editor's working values: the limits of the form, the
// staff a new row starts with and a new staff group.

import {
  measureLength,
  type ScoreDefModel,
  type StaffGroupModel,
  type StaffModel,
  type TimeSignature,
} from "../mei-facsimile.ts";
import { guessOneInstrument, removeStaffFromGroups } from "../staff-groups.ts";

/** `def` without the names of its staves and groups. */
export const withoutNames = (def: ScoreDefModel): ScoreDefModel => ({
  ...def,
  staves: def.staves.map((staff) => ({ ...staff, label: "", labelAbbr: "" })),
  groups: def.groups.map((group) => ({ ...group, label: "", labelAbbr: "" })),
});

/** `def` without the staves at the places `hidden` (0-based), its groups over
    the staves left. `def` keeps its own. */
export const withoutStaves = (
  def: ScoreDefModel,
  hidden: number[],
): ScoreDefModel => ({
  ...def,
  staves: def.staves.filter((_, i) => !hidden.includes(i)),
  // From the last, so the places of the others stay.
  groups: [...hidden]
    .sort((a, b) => b - a)
    .reduce(
      (groups, i) => removeStaffFromGroups(groups, i),
      def.groups.map((group) => ({ ...group })),
    ),
});

export const METER_NAMES = { common: "Common time", cut: "Cut time" };
export const MAX_STAVES = 24;

/** The time signature: numbers (count over unit), or one of the two MEI
    symbols — common time (C) and cut time (¢). */
export type MeterType = "numeric" | "common" | "cut";

/** The time signature's form for a meter.sym value ('' for numbers). */
export const meterTypeOf = (meterSym: string): MeterType =>
  meterSym === "" ? "numeric" : (meterSym as "common" | "cut");

/** The time signature as ScoreDefModel holds it. A symbol implies its
    numeric meter — common time is 4/4, cut time 2/2 — matching what
    parseScoreDef reads back. */
export const meterFields = (
  type: MeterType,
  count: string,
  unit: string,
): Pick<ScoreDefModel, "meterCount" | "meterUnit" | "meterSym"> => ({
  meterCount: type === "numeric" ? count.trim() : type === "cut" ? "2" : "4",
  meterUnit: type === "numeric" ? unit : type === "cut" ? "2" : "4",
  meterSym: type === "numeric" ? "" : type,
});

/** A count of 0, a blank, or anything non-numeric would emit a meter no
    renderer can read; a symbol carries no count to get wrong. */
export const meterValidOf = (type: MeterType, count: string): boolean =>
  type !== "numeric" || /^[1-9]\d*$/.test(count.trim());

export const plainStaff = (): StaffModel => ({
  clefShape: "G",
  clefLine: 2,
  clefDis: "",
  clefDisPlace: "",
  lines: 5,
  notationType: "",
  label: "",
});

/** A group over staves `start` to `end` (1-based); a brace guesses from the
    staves' labels and clefs whether it joins one instrument. */
export const newGroup = (
  start: number,
  end: number,
  symbol: string,
  staves: StaffModel[],
): StaffGroupModel => ({
  start,
  end,
  symbol,
  label: "",
  barThru: true,
  oneInstrument:
    symbol === "brace" && guessOneInstrument({ start, end, label: "" }, staves),
});
