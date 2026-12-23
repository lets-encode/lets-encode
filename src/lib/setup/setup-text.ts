// The score definition editor's values as text: a group's symbol and line, a
// staff's transposition, a change of key or time signature.

import type { MusicGlyphName } from "../components/MusicGlyph.svelte";
import {
  staffKeysig,
  type DefChangeModel,
  type StaffGroupModel,
  type StaffModel,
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
export const meterText = (
  m: Pick<KeyMeter, "meterCount" | "meterUnit" | "meterSym">,
): string =>
  m.meterSym
    ? METER_NAMES[m.meterSym as keyof typeof METER_NAMES].toLowerCase()
    : `${m.meterCount}/${m.meterUnit}`;

/** The key and time signature a change states: "2♯ · 3/4"; '' for neither. */
export const statedText = (change: DefChangeModel): string =>
  [
    change.keysig === undefined ? "" : keysigText(change.keysig),
    change.meterSym || change.meterCount || change.meterUnit
      ? meterText({ meterCount: "", meterUnit: "", meterSym: "", ...change })
      : "",
  ]
    .filter(Boolean)
    .join(" · ");

/** What a change from `before` to `after` changes: "2♯ · 3/4", "2 staves"
    where only keys of single staves differ, "not set" for nothing. */
export function changeText(before: KeyMeter, after: KeyMeter): string {
  const change = changeValues(before, after);
  const n = Object.keys(change.staffKeys ?? {}).length;
  return (
    statedText(change) ||
    (n ? `${n} ${n === 1 ? "staff" : "staves"}` : "not set")
  );
}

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

/** The staves of `staves` written in a key of their own under `state`, by
    their numbers: "8–11, 13: None · 14: 2♭"; '' for none. */
export function ownKeysText(state: KeyMeter, staves: StaffModel[]): string {
  const byKey = new Map<string, number[]>();
  staves.forEach((staff, i) => {
    const { keysig, ...plain } = staff;
    const own = state.staffKeys?.[i + 1] ?? keysig;
    if (
      own === undefined ||
      unpitched(staff) ||
      own === staffKeysig(state.keysig, plain)
    )
      return;
    byKey.set(own, [...(byKey.get(own) ?? []), i + 1]);
  });
  return [...byKey]
    .map(([key, numbers]) => `${ranges(numbers)}: ${keysigText(key)}`)
    .join(" · ");
}
