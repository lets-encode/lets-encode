// The score definition editor's values as text: a group's symbol and line, a
// staff's transposition, a change of key or time signature.

import type { MusicGlyphName } from "../components/MusicGlyph.svelte";
import {
  staffKeysig,
  type DefChangeModel,
  type StaffGroupModel,
  type StaffModel,
  type TimeSignature,
  type TimesInForce,
} from "../mei-facsimile.ts";
import { transOf, transposes, unpitched } from "../staff-edit.ts";
import { keysigText, soundsText, toCustom } from "../transposition.ts";
import { METER_NAMES } from "./score-def.ts";
import { changeValues, type KeyMeter } from "./segment-definitions.ts";

export const symbolName = (symbol: string) =>
  symbol === "brace" ? "Brace" : "Bracket";

export const symbolGlyph = (symbol: string): MusicGlyphName =>
  symbol === "brace" ? "brace" : "bracket";

/** "staves 7–8 · Pianoforte · one instrument · barlines through" */
export const groupText = (g: StaffGroupModel) =>
  [
    `staves ${g.start}–${g.end}`,
    g.label.trim(),
    g.symbol === "brace"
      ? g.oneInstrument
        ? "one instrument"
        : "separate staves"
      : "",
    g.barThru ? "barlines through" : "barlines per staff",
  ]
    .filter(Boolean)
    .join(" · ");

/** "in B♭, sounds a major 2nd lower", or '' for a staff that does not transpose. */
export function transText(staff: StaffModel): string {
  if (!transposes(staff)) return "";
  const c = toCustom(transOf(staff));
  const pitch =
    c && !(c.pitch === "C" && c.octaves > 0) ? `in ${c.pitch}, ` : "";
  return `${pitch}sounds ${soundsText(transOf(staff))}`;
}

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

/** "1–3, 5" */
function ranges(numbers: number[]): string {
  const runs: [number, number][] = [];
  for (const n of numbers) {
    const last = runs.at(-1);
    if (last && last[1] === n - 1) last[1] = n;
    else runs.push([n, n]);
  }
  return runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(", ");
}

/** The staves with a value of their own, by their numbers: "8–11, 13: None ·
    14: 2♭"; '' for none. `own` gives each staff's, undefined for none. */
function ownText(own: (string | undefined)[]): string {
  const staves = new Map<string, number[]>();
  own.forEach((value, i) => {
    if (value !== undefined)
      staves.set(value, [...(staves.get(value) ?? []), i + 1]);
  });
  return [...staves]
    .map(([value, numbers]) => `${ranges(numbers)}: ${value}`)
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
        unpitched(staff) ||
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

/** The staves (from 1) a change request names in front of its text: "Staff 3
    (Violine I): …" or "Staves 2–3 (brace): …" (ReviewActions); null for none. */
export function stavesNamed(text: string): [number, number] | null {
  const [, a, b] =
    /^Sta(?:ff|ves) (\d+)(?:\s*[–-]\s*(\d+))?\b[^:]*:/.exec(text) ?? [];
  return a ? [Number(a), Number(b ?? a)] : null;
}
