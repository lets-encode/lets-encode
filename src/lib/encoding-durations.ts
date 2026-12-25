// The measures of an uploaded encoding whose durations do not add up to the
// meter in force.
//
// Pure functions: MEI text in, plain data out. No DOM, forge or network
// access.

import { type MeasureInfo } from "./encoding-align.ts";
import { movementStarts } from "./encoding-structure.ts";
import { elementsNamed, startTags, tagAttribute, tagsIn } from "./mei-xml.ts";

/** A measure with staves whose durations are not the meter's. */
export interface UnevenMeasure {
  /** Its `@n`; its position from 1 where it has none. */
  label: string;
  /** Per staff `@n`, whether its durations fall short of the meter or exceed it. */
  staves: Map<number, "short" | "long">;
}

/** The measure lengths a meter allows, in whole notes; empty for a free meter. */
type Lengths = number[];

const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/** The length one meter signature gives; null for none. */
function meterLength(count: string | null, unit: string | null, sym: string) {
  const beats = (count ?? "")
    .split("+")
    .reduce((sum, part) => sum + Number(part), 0);
  if (beats > 0 && Number(unit) > 0) return beats / Number(unit);
  return sym === "common" || sym === "cut" ? 1 : null;
}

/**
 * The lengths a `<scoreDef>` or `<staffDef>` states with its attributes or
 * its own `<meterSig>` elements; null when it states no meter. Of a group of
 * signatures each one counts, and their sum.
 */
function meterOf(tag: string, own: string): Lengths | null {
  const read = (from: string, prefix: string) =>
    meterLength(
      tagAttribute(from, `${prefix}count`),
      tagAttribute(from, `${prefix}unit`),
      tagAttribute(from, `${prefix}sym`) ?? "",
    );
  const signatures = [...startTags(own, "meterSig")].map((sig) => sig.tag);
  if (!signatures.length) {
    if (!/\smeter\./.test(tag)) return null;
    const length = read(tag, "meter.");
    return length === null ? [] : [length];
  }
  const lengths = signatures.map((sig) => read(sig, ""));
  if (lengths.some((length) => length === null)) return [];
  const all = lengths as number[];
  return all.length > 1 ? [...all, all.reduce((a, b) => a + b)] : all;
}

/** The meters in force: the score's, and those of single staves. */
interface Meters {
  score: Lengths;
  staves: Map<number, Lengths>;
}

/** Apply a definition as MeasureInfo.leading gives it. */
function applyMeter(meters: Meters, definition: string): void {
  const tag = definition.slice(0, definition.indexOf(">") + 1);
  if (tag.startsWith("<scoreDef")) {
    const staves = definition.search(/<staff(?:Grp|Def)\b/);
    const own = definition.slice(tag.length, staves < 0 ? undefined : staves);
    const length = meterOf(tag, own);
    if (length) {
      meters.score = length;
      meters.staves.clear();
    }
  }
  for (const staff of elementsNamed(definition, "staffDef", true)) {
    const length = meterOf(staff.tag, staff.inner);
    if (length) meters.staves.set(Number(tagAttribute(staff.tag, "n")), length);
  }
}

const LONG_NOTES: Record<string, number> = { breve: 2, long: 4, maxima: 8 };
const TIMED = new Set(["note", "chord", "rest", "space", "tabGrp"]);
/** What stands for a whole measure, or for a time it does not state. */
const UNTIMED = new Set([
  "mRest",
  "mSpace",
  "mRpt",
  "mRpt2",
  "multiRest",
  "multiRpt",
  "halfmRpt",
  "beatRpt",
]);
/** Elements that hold several versions of one place; the first one counts. */
const VERSIONS = new Set(["app", "choice", "subst"]);

/** The duration a tag states, in whole notes; NaN where it states none. */
function durationOf(attributes: Map<string, string>): number {
  const dur = attributes.get("dur") ?? "";
  const plain = LONG_NOTES[dur] ?? 1 / Number(dur || NaN);
  const dots = Number(attributes.get("dots") ?? 0);
  const [num, base] = [attributes.get("num"), attributes.get("numbase")];
  return (
    plain * (2 - 2 ** -dots) * (num && base ? Number(base) / Number(num) : 1)
  );
}

/**
 * How long each staff of a measure is, by `@n`: the sum of the durations of
 * its longest layer, as a second voice is often written only where it sounds;
 * NaN where a layer does not state all of its durations. Grace notes take no
 * time, the two notes of an `<fTrem>` share the duration each is written
 * with, and an `<ossia>` is not part of its staff. `meters` gets the meters
 * written inside the layers, by staff.
 */
function staffLengths(
  measure: string,
  meters: Map<number, Lengths>,
): Map<number, number> {
  interface Frame {
    name: string;
    factor: number;
    /** Its content takes no time of the layer. */
    silent: boolean;
    versions: number;
    /** What a `<dot>` in it adds, where it has no `@dots`. */
    dot?: number;
  }
  const lengths = new Map<number, number>();
  const stack: Frame[] = [{ name: "", factor: 1, silent: false, versions: 0 }];
  let staff = 0;
  let layer: { sum: number; events: number } | null = null;
  for (const { name, kind, start, end, attributes } of tagsIn(measure)) {
    if (kind === "end") {
      const { silent } = stack.pop() ?? {};
      if (name === "layer" && !silent && layer) {
        // Math.max gives NaN where either is.
        if (layer.events)
          lengths.set(staff, Math.max(lengths.get(staff) ?? 0, layer.sum));
        layer = null;
      }
      continue;
    }
    const parent = stack[stack.length - 1];
    const own = attributes ?? new Map<string, string>();
    if (name === "dot" && parent.dot && layer) {
      layer.sum += parent.dot;
      parent.dot /= 2;
    }
    const silent =
      parent.silent ||
      name === "ossia" ||
      name === "graceGrp" ||
      name === "del" ||
      own.has("grace") ||
      (VERSIONS.has(parent.name) && parent.versions++ > 0);
    let factor = parent.factor;
    let dot: number | undefined;
    if (!silent) {
      if (name === "staff") staff = Number(own.get("n"));
      else if (name === "layer" && kind === "start")
        layer = { sum: 0, events: 0 };
      else if (name === "tuplet")
        factor *= Number(own.get("numbase")) / Number(own.get("num"));
      else if (name === "fTrem") factor /= 2;
      else if (name === "meterSig") {
        const tag = measure.slice(start, end);
        meters.set(staff, meterOf("", tag) ?? []);
      } else if (layer && (TIMED.has(name) || UNTIMED.has(name))) {
        const length = TIMED.has(name) ? durationOf(own) * factor : NaN;
        layer.sum += length;
        layer.events++;
        if (!own.has("dots")) dot = length / 2;
      }
    }
    // The notes of a chord or a tablature group have its duration.
    const timed = TIMED.has(name);
    if (kind === "start")
      stack.push({ name, factor, silent: silent || timed, versions: 0, dot });
  }
  return lengths;
}

const DIVIDING = new Set(["dbl", "end", "rptstart", "rptend", "rptboth"]);

/**
 * Whether a measure may be incomplete where it stands: at the start or end of
 * a movement, section or ending, or beside a repeat or double barline.
 */
function atDivision(
  mei: string,
  measures: MeasureInfo[],
  index: number,
): boolean {
  const barline = (i: number, side: "left" | "right") =>
    !!measures[i] &&
    DIVIDING.has(tagAttribute(mei.slice(measures[i].start), side) ?? "");
  const divided = (before: number) =>
    !measures[before] ||
    !measures[before + 1] ||
    /<\/?(?:mdiv|section|ending)\b/.test(
      mei.slice(measures[before].end, measures[before + 1].start),
    ) ||
    barline(before, "right") ||
    barline(before + 1, "left");
  return divided(index - 1) || divided(index);
}

/**
 * The measures in which a staff is shorter or longer than the meter. These
 * are none of them: a measure marked incomplete (`@metcon="false"`), one
 * whose staves all have the same shorter length at a division of the score
 * (a pickup, a measure split by a repeat), and one that a neighbour completes
 * (a measure split by a system break). Staves without notes and rests, with a
 * whole-measure rest or repeat, or with durations that are not all stated are
 * not compared.
 */
export function unevenMeasures(
  mei: string,
  measures: MeasureInfo[],
): UnevenMeasure[] {
  const movements = movementStarts(mei, measures);
  let meters: Meters = { score: [], staves: new Map() };
  const read = measures.map((measure, m) => {
    if (movements.has(m)) meters = { score: [], staves: new Map() };
    for (const definition of measure.leading) applyMeter(meters, definition);
    const text = mei.slice(measure.start, measure.end);
    const inside = new Map<number, Lengths>();
    // A <tupletSpan> changes durations from outside the layers.
    const lengths =
      measure.pickup || measure.span > 1 || /<tupletSpan\b/.test(text)
        ? new Map<number, number>()
        : staffLengths(text, inside);
    const compared = [...lengths].flatMap(([staff, length]) => {
      const before = meters.staves.get(staff) ?? meters.score;
      const now = inside.get(staff);
      const allowed = now ? [...before, ...now] : before;
      return !Number.isNaN(length) && before.length && (!now || now.length)
        ? [{ staff, length, allowed }]
        : [];
    });
    for (const [staff, lengths] of inside) meters.staves.set(staff, lengths);
    const [first] = compared;
    const uniform =
      first && compared.every(({ length }) => same(length, first.length))
        ? first.length
        : null;
    return { compared, uniform };
  });

  return measures.flatMap((measure, m) => {
    const { compared, uniform } = read[m];
    const wrong = compared.filter(
      ({ length, allowed }) => !allowed.some((a) => same(a, length)),
    );
    if (!wrong.length) return [];
    const { allowed } = wrong[0];
    if (uniform !== null && uniform < Math.max(...allowed)) {
      const completes = (other: number | null | undefined) =>
        !!other && allowed.some((a) => same(a, uniform + other));
      if (
        atDivision(mei, measures, m) ||
        completes(read[m - 1]?.uniform) ||
        completes(read[m + 1]?.uniform)
      )
        return [];
    }
    const staves = new Map<number, "short" | "long">();
    for (const { staff, length, allowed } of wrong)
      staves.set(staff, length < Math.min(...allowed) ? "short" : "long");
    return [{ label: measure.label || String(m + 1), staves }];
  });
}
