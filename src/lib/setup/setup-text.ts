// The score definition editor's values as text: a group's symbol, a
// change of key or time signature.

import {
  staffKeysig,
  type DefChangeModel,
  type StaffGroupModel,
  type StaffModel,
  type TimeSignature,
  type TimesInForce,
} from "../mei-facsimile.ts";
import { isTablature } from "../staff-edit.ts";
import { keysigText } from "../transposition.ts";
import { formatRanges } from "../util.ts";
import type { Choice } from "./score-surface.svelte.ts";
import { METER_NAMES } from "./score-def.ts";
import { changeValues, type KeyMeter } from "./segment-definitions.ts";

export const symbolName = (symbol: string) =>
  symbol === "brace" ? "Brace" : "Bracket";

/** "3/4", "common time". */
export const meterText = (m: TimeSignature): string =>
  m.meterSym
    ? METER_NAMES[m.meterSym as keyof typeof METER_NAMES].toLowerCase()
    : `${m.meterCount}/${m.meterUnit}`;

/** What a change states: "2♯ · 3/4", "2 staves" where it states only values of
    single staves; '' for nothing. */
export function statedText(change: DefChangeModel): string {
  const texts = [
    change.keysig === undefined ? "" : keysigText(change.keysig),
    change.meterSym || change.meterCount || change.meterUnit
      ? meterText({ meterCount: "", meterUnit: "", meterSym: "", ...change })
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const n = Object.keys({ ...change.staffKeys, ...change.staffMeters }).length;
  return texts || (n ? `${n} ${n === 1 ? "staff" : "staves"}` : "");
}

/** What a change from `before` to `after` changes (statedText); "not set" for
    nothing. */
export const changeText = (before: KeyMeter, after: KeyMeter): string =>
  statedText(changeValues(before, after)) || "not set";

/** The staves with a value of their own, by their numbers: "8–11, 13: None ·
    14: 2♭"; '' for none. `own` gives each staff's, undefined for none. */
function ownText(own: (string | undefined)[]): string {
  const staves = new Map<string, number[]>();
  own.forEach((value, i) => {
    if (value !== undefined)
      staves.set(value, [...(staves.get(value) ?? []), i + 1]);
  });
  return [...staves]
    .map(([value, numbers]) => `${formatRanges(numbers)}: ${value}`)
    .join(" · ");
}

/** The staves of `staves` written in a key of their own under `state`
    (ownText). */
export const ownKeysText = (state: KeyMeter, staves: StaffModel[]): string =>
  ownText(
    staves.map((staff, i) => {
      const { keysig, ...plain } = staff;
      const own = state.staffKeys?.[i + 1] ?? keysig;
      return own === undefined ||
        isTablature(staff) ||
        own === staffKeysig(state.keysig, plain)
        ? undefined
        : keysigText(own);
    }),
  );

/** The staves with a time signature of their own under `times` (ownText). */
export function ownTimesText({ staffMeters = {} }: TimesInForce): string {
  const own: (string | undefined)[] = [];
  for (const [n, time] of Object.entries(staffMeters))
    own[Number(n) - 1] = meterText(time);
  return ownText(own);
}

/** The same with their word: "staff 2: 6/8", "staves 1, 3: 6/8". */
export const singleTimesText = (times: TimesInForce): string => {
  const n = Object.keys(times.staffMeters ?? {}).length;
  return n ? `${n > 1 ? "staves" : "staff"} ${ownTimesText(times)}` : "";
};

/** "3/4", with the staves that have another: "3/4, staff 2: 6/8". */
export const timesText = (times: TimesInForce): string =>
  [meterText(times), singleTimesText(times)].filter(Boolean).join(", ");

/** What a change request names for a place of the score, as its staff field holds
    it: "4 (Klarinette in A), clef" or "2–3 (brace)"; '' for a measure. */
export function placeText(
  choice: Choice,
  { staves, groups }: { staves: StaffModel[]; groups: StaffGroupModel[] },
): string {
  if (choice.kind === "group") {
    const { start, end, symbol } = choice.group;
    return `${start}–${end} (${symbolName(symbol).toLowerCase()})`;
  }
  if (!("staff" in choice)) return "";
  const n = staves.indexOf(choice.staff) + 1;
  // A staff without a name of its own has that of the group around it.
  const label = [
    choice.staff,
    ...groups.filter((g) => g.start <= n && n <= g.end),
  ]
    .map((named) => named.label.trim())
    .find(Boolean);
  const what = {
    staff: "",
    name: "name",
    clef: "clef",
    key: "key signature",
    time: "time signature",
  }[choice.kind];
  return [`${n}${label ? ` (${label})` : ""}`, what].filter(Boolean).join(", ");
}

/** The staves (from 1) a change request names in front of its text: "Staff 3
    (Violine I): …" or "Staves 2–3 (brace): …" (ReviewActions); null for none. */
export function stavesNamed(text: string): [number, number] | null {
  const [, a, b] =
    /^Sta(?:ff|ves) (\d+)(?:\s*[–-]\s*(\d+))?\b[^:]*:/.exec(text) ?? [];
  return a ? [Number(a), Number(b ?? a)] : null;
}
