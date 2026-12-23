// The score definitions of an uploaded encoding: the one in force at each of
// its measures, the changes of the score's key and meter, and what else the
// definitions between its measures say.
//
// Pure functions: MEI text in, plain data out. No DOM, forge or network
// access.

import {
  readMeasures,
  type FileSlot,
  type MeasureInfo,
} from "./encoding-align.ts";
import {
  MEASURE_SIGNS,
  parseScoreDef,
  SIGN_TEXT,
  signOf,
  staffKeysig,
  type DefChangeModel,
  type MeasureSign,
  type ScoreDefModel,
  type StaffModel,
} from "./mei-facsimile.ts";
import {
  elementsNamed,
  firstElementNamed,
  startTags,
  tagAttribute,
  tagsIn,
  textOf,
} from "./mei-xml.ts";
import { changeValues } from "./setup/segment-definitions.ts";
import { writtenKeysig } from "./transposition.ts";

/**
 * The sign a control event of an uploaded encoding is: one signOf reads, or
 * a `<dir>` that holds nothing else, as the text D.C., D.S. or Fine, or as
 * the symbol of a segno or coda above the staff at the start of its measure.
 * A symbol elsewhere (below a staff in "D.C. bis zum 𝄌", at the end of a
 * measure) is none.
 */
export function fileSignOf(element: string): MeasureSign | undefined {
  const sign = signOf(element);
  if (sign || !element.startsWith("<dir")) return sign;
  const text = textOf(element);
  if (text === "𝄋" || text === "𝄌") {
    const tstamp = tagAttribute(element, "tstamp");
    return tstamp !== null &&
      Number(tstamp) <= 1 &&
      tagAttribute(element, "place") !== "below"
      ? text === "𝄋"
        ? "segno"
        : "coda"
      : undefined;
  }
  return MEASURE_SIGNS.find(
    (s) => SIGN_TEXT[s] !== "" && SIGN_TEXT[s] === text,
  );
}

/** The score definition at a measure of an encoding. */
export interface DefinitionState {
  /** The definition in force, in the file's staves. */
  def: ScoreDefModel;
  /** The key and meter that change at the measure; empty for none. */
  change: DefChangeModel;
  /**
   * What the definitions written before the measure say beside the score's
   * key and meter: `<scoreDef>` and `<staffDef>` elements with a change of
   * clef, transposition, lines or name.
   */
  kept: string[];
}

const KEY_ATTRIBUTE = /\s(?:keysig|key)(?:\.[\w.]+)?="[^"]*"/g;
const METER_ATTRIBUTE = /\smeter\.[\w.]+="[^"]*"/g;
const elementPattern = (names: string) =>
  new RegExp(`<(${names})\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/\\1>)`, "g");
const KEY_ELEMENT = elementPattern("keySig");
const METER_ELEMENT = elementPattern("meterSigGrp|meterSig");

/** `xml` with the pattern removed from its first tag's attributes. */
const withoutAttributes = (xml: string, pattern: RegExp): string =>
  xml.replace(/^<[^>]*>/, (tag) => tag.replace(pattern, ""));

/**
 * A definition an encoding keeps before a measure (DefinitionState.kept)
 * without the keys of its staves; "" where it says nothing else.
 */
export function withoutStaffKeys(definition: string): string {
  const text = definition
    .replace(/<staffDef\b[^>]*>/g, (tag) => tag.replace(KEY_ATTRIBUTE, ""))
    .replace(/<staffDef(?:\s+(?:n|xml:id)="[^"]*")*\s*\/>/g, "")
    .replace(/<staffGrp(?:\s+xml:id="[^"]*")?>\s*<\/staffGrp>/g, "");
  return /^<scoreDef(?:\s+xml:id="[^"]*")?>\s*<\/scoreDef>$/.test(text)
    ? ""
    : text;
}

/** The start tag of the first `name` element of `xml`; "" without one. */
const firstTagOf = (xml: string, name: string): string =>
  firstElementNamed(xml, name, true)?.tag ?? "";

/** The key a definition writes for itself; null for none. */
const keyOf = (tag: string, own: string): string | null =>
  tagAttribute(tag, "keysig") ?? tagAttribute(firstTagOf(own, "keySig"), "sig");

/** The meter a definition writes for itself; null for none. */
export function meterOf(
  tag: string,
  own: string,
): Pick<ScoreDefModel, "meterCount" | "meterUnit" | "meterSym"> | null {
  const sig = firstTagOf(own, "meterSig");
  const read = (name: string) =>
    tagAttribute(tag, `meter.${name}`) ?? tagAttribute(sig, name) ?? "";
  const sym = read("sym");
  if (sym === "common" || sym === "cut") {
    const beats = sym === "cut" ? "2" : "4";
    return { meterCount: beats, meterUnit: beats, meterSym: sym };
  }
  const [count, unit] = [read("count"), read("unit")];
  return count && unit
    ? { meterCount: count, meterUnit: unit, meterSym: "" }
    : null;
}

/** The staff fields a `<staffDef>` states beside its key and meter. */
function staffPatch(tag: string, inner: string): Partial<StaffModel> {
  const own = [...elementsNamed(inner, "layerDef", true)].reduceRight(
    (text, el) => text.slice(0, el.start) + text.slice(el.end),
    inner,
  );
  const clef = firstTagOf(own, "clef");
  const patch: Partial<StaffModel> = {};
  const shape = tagAttribute(tag, "clef.shape") ?? tagAttribute(clef, "shape");
  if (shape !== null) {
    const line = tagAttribute(tag, "clef.line") ?? tagAttribute(clef, "line");
    patch.clefShape = shape;
    if (line !== null) patch.clefLine = Number(line);
    patch.clefDis =
      tagAttribute(tag, "clef.dis") ?? tagAttribute(clef, "dis") ?? "";
    patch.clefDisPlace =
      tagAttribute(tag, "clef.dis.place") ??
      tagAttribute(clef, "dis.place") ??
      "";
  }
  const lines = tagAttribute(tag, "lines");
  if (lines !== null) patch.lines = Number(lines);
  const diat = tagAttribute(tag, "trans.diat");
  const semi = tagAttribute(tag, "trans.semi");
  if (diat !== null || semi !== null) {
    patch.transDiat = Number(diat ?? 0);
    patch.transSemi = Number(semi ?? 0);
  }
  if (firstElementNamed(own, "label"))
    patch.label = parseScoreDef(
      `<scoreDef><staffDef>${own}</staffDef></scoreDef>`,
    ).staves[0].label;
  return patch;
}

/** Whether `patch` says something else than `staff`. */
const patches = (staff: StaffModel, patch: Partial<StaffModel>): boolean =>
  (Object.keys(patch) as (keyof StaffModel)[]).some((field) =>
    field === "transDiat" || field === "transSemi"
      ? (staff[field] ?? 0) !== patch[field]
      : staff[field] !== patch[field],
  );

/** The value most of `values` have, the first of equals; null for none. */
function mostOf(values: string[]): string | null {
  const count = new Map<string, number>();
  for (const value of values) count.set(value, (count.get(value) ?? 0) + 1);
  let best: string | null = null;
  for (const [value, n] of count)
    if (best === null || n > count.get(best)!) best = value;
  return best;
}

/**
 * The definition in force after `definitions` (as MeasureInfo.leading gives
 * them) under `before`, the change of the score's key and meter they make,
 * and what else they say. The score's key changes where a `<scoreDef>` has a
 * key or at least half of the staves get one; it is then the key most of
 * them give, read against their transpositions. A key of fewer staves stays
 * with their definitions, and so do the key written with another
 * transposition and one that is not the score's (timpani written without a
 * key signature).
 */
function applyDefinitions(
  before: ScoreDefModel,
  definitions: string[],
): DefinitionState {
  if (!definitions.length) return { def: before, change: {}, kept: [] };
  const read = definitions.map((text) => {
    const tag = /^<[^>]*>/.exec(text)![0];
    const isScore = tag.startsWith("<scoreDef");
    const staffDefs = [...elementsNamed(text, "staffDef", true)];
    const grpAt = text.search(/<staff(?:Grp|Def)\b/);
    const own = isScore
      ? text
          .slice(tag.length, grpAt < 0 ? undefined : grpAt)
          .replace(/<\/scoreDef>$/, "")
      : "";
    return { tag, isScore, staffDefs, own };
  });
  let key: string | null = null;
  let meter: ReturnType<typeof meterOf> = null;
  const staffKeys = new Map<number, string>();
  const staffPatches = new Map<number, Partial<StaffModel>>();
  for (const { tag, isScore, staffDefs, own } of read) {
    if (isScore) {
      key = keyOf(tag, own) ?? key;
      meter = meterOf(tag, own) ?? meter;
    }
    for (const el of staffDefs) {
      const n = Number(tagAttribute(el.tag, "n"));
      const staffKey = keyOf(el.tag, el.inner);
      if (staffKey !== null) staffKeys.set(n, staffKey);
      staffPatches.set(n, {
        ...staffPatches.get(n),
        ...staffPatch(el.tag, el.inner),
      });
      if (!isScore || !meterOf(tag, own)) meter ??= meterOf(el.tag, el.inner);
    }
  }
  const staves = before.staves.map((staff, i) => ({
    ...staff,
    ...staffPatches.get(i + 1),
  }));
  const ofScore = key !== null || staffKeys.size * 2 >= before.staves.length;
  if (ofScore && key === null)
    key = mostOf(
      [...staffKeys].flatMap(([n, written]) => {
        const staff = staves[n - 1];
        return staff
          ? [
              writtenKeysig(written, {
                diat: -(staff.transDiat ?? 0),
                semi: -(staff.transSemi ?? 0),
              }),
            ]
          : [];
      }),
    );
  const keysig = key ?? before.keysig;
  const def: ScoreDefModel = {
    ...before,
    ...meter,
    keysig,
    staves: staves.map((staff, i) => {
      const written = staffKeys.get(i + 1);
      if (written === undefined) return staff;
      const { keysig: _, ...plain } = staff;
      return written === staffKeysig(keysig, plain)
        ? plain
        : { ...plain, keysig: written };
    }),
  };
  const transposes = (n: number) => {
    const [was, is] = [before.staves[n - 1], staves[n - 1]];
    return (
      !!was &&
      ((was.transDiat ?? 0) !== (is.transDiat ?? 0) ||
        (was.transSemi ?? 0) !== (is.transSemi ?? 0))
    );
  };
  const kept = read.flatMap(({ tag, isScore, staffDefs, own }): string[] => {
    const staffTexts = staffDefs.flatMap((el) => {
      const n = Number(tagAttribute(el.tag, "n"));
      const staff = before.staves[n - 1];
      const written = keyOf(el.tag, el.inner);
      const keptKey =
        written !== null &&
        (!ofScore || transposes(n) || def.staves[n - 1]?.keysig !== undefined)
          ? written
          : null;
      if (
        keptKey === null &&
        staff &&
        !patches(staff, staffPatch(el.tag, el.inner))
      )
        return [];
      // A kept key is written as @keysig, as the score's own changes are.
      const text = withoutAttributes(
        withoutAttributes(el.tag, METER_ATTRIBUTE),
        KEY_ATTRIBUTE,
      ).replace(
        /\s*(\/?)>$/,
        (_, slash: string) =>
          `${keptKey === null ? "" : ` keysig="${keptKey}"`}${slash}>`,
      );
      const inner = el.inner
        .replace(METER_ELEMENT, "")
        .replace(KEY_ELEMENT, "")
        .trim();
      if (text.endsWith("/>")) return [text];
      return [
        inner ? `${text}${inner}</staffDef>` : text.replace(/\s*>$/, "/>"),
      ];
    });
    if (!isScore) return staffTexts;
    const open = withoutAttributes(
      withoutAttributes(tag, METER_ATTRIBUTE),
      KEY_ATTRIBUTE,
    ).replace(/\s*\/?>$/, ">");
    const content =
      own.replace(KEY_ELEMENT, "").replace(METER_ELEMENT, "").trim() +
      (staffTexts.length ? `<staffGrp>${staffTexts.join("")}</staffGrp>` : "");
    const attributes = [...([...tagsIn(open)][0]?.attributes?.keys() ?? [])];
    return content || attributes.some((name) => name !== "xml:id")
      ? [`${open}${content}</scoreDef>`]
      : [];
  });
  return { def, change: changeValues(before, def), kept };
}

/** The measures of `measures` that start an `<mdiv>` of `mei`, with its name. */
export function movementStarts(
  mei: string,
  measures: MeasureInfo[],
): Map<number, string> {
  const starts = new Map<number, string>();
  let m = 0;
  for (const { start, tag } of startTags(mei, "mdiv")) {
    while (m < measures.length && measures[m].start < start) m++;
    if (m < measures.length) starts.set(m, tagAttribute(tag, "label") ?? "");
  }
  return starts;
}

/** Whether `value` of a barline is a double or a final one. */
export const isDividingBar = (
  value: string | null | undefined,
): value is "dbl" | "end" => value === "dbl" || value === "end";

/**
 * The double and final barlines of the uploaded file `file` at the measures of
 * the score, by the score measure they end; `matches` gives the file measure
 * each score measure holds. A barline written at the start of a measure
 * (`@left`) is that of the measure before it, unless a movement starts there.
 * That of a file measure without a place goes to the nearest one before it that
 * has a place and neither a repeat nor such a barline at its end; those of the
 * measures of `repeated` (repeatedMeasures) are left out.
 */
export function dividingBars(
  file: string,
  measures: MeasureInfo[],
  matches: (FileSlot | null)[],
  repeated: ReadonlyMap<number, unknown>,
): Map<number, "dbl" | "end"> {
  const movements = movementStarts(file, measures);
  const tagOf = (m: number) =>
    /^<[^>]*>/.exec(file.slice(measures[m].start))![0];
  // Per file measure, the last score measure it is placed in.
  const last = new Map<number, number>();
  matches.forEach((slot, i) => {
    if (slot) last.set(slot.measure, i);
  });
  const ends = measures.map((_, m) => {
    const right = tagAttribute(tagOf(m), "right");
    if (isDividingBar(right) || right?.startsWith("rpt")) return right;
    const next =
      m + 1 < measures.length && !movements.has(m + 1)
        ? tagAttribute(tagOf(m + 1), "left")
        : null;
    return isDividingBar(next) || next === "rptend" || next === "rptboth"
      ? next
      : null;
  });
  const bars = new Map<number, "dbl" | "end">();
  ends.forEach((bar, m) => {
    if (!isDividingBar(bar) || repeated.has(m)) return;
    let k = m;
    while (k >= 0 && !last.has(k)) k--;
    if (k < 0 || (k < m && ends[k])) return;
    if (!bars.has(last.get(k)!)) bars.set(last.get(k)!, bar);
  });
  return bars;
}

/** The score definition at each measure of the uploaded file `file` (readMeasures). */
export function definitionStates(
  file: string,
  measures: MeasureInfo[] = readMeasures(file),
): DefinitionState[] {
  const movements = movementStarts(file, measures);
  let def = parseScoreDef(file);
  return measures.map((measure, m) => {
    if (m === 0) return { def, change: {}, kept: [] };
    const state = applyDefinitions(def, measure.leading);
    // A later movement's opening definition stands on its own.
    const opening =
      movements.has(m) &&
      measure.leading.find(
        (text) => text.startsWith("<scoreDef") && text.includes("<staffDef"),
      );
    if (opening) state.def = parseScoreDef(opening);
    def = state.def;
    return state;
  });
}
