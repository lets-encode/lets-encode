// Dividing a measure of an uploaded encoding at a beat, and merging two
// neighbouring ones, for the case that one measure on the pages is two in the
// encoding or the reverse. The changed text is the working copy the alignment
// reads; the uploaded file itself stays as it is, and the edits are kept as a
// list to be applied again (applyMeasureEdits).
//
// Elements keep their xml:ids. Where two become one (the measures, staves and
// layers of a merge), the first one's id stays and references to the other are
// pointed to it; a beam left with a single note is removed. Measure numbers
// are not changed: the second part of a divided measure has none, a merged
// measure has the first one's.
//
// Pure functions: MEI text in, MEI text or the reason of a refusal out.

import { readMeasures, type MeasureInfo } from "./encoding-align.ts";
import { definitionStates } from "./encoding-structure.ts";
import { measureLength, timeUnit } from "./mei-facsimile.ts";
import {
  children,
  escapeRegex,
  tagAttribute,
  tagsIn,
  withAttr,
  xmlEscape,
  type Child,
} from "./mei-xml.ts";

/**
 * A change to a measure of the uploaded file, by xml:id: `merge` joins the
 * measure `second` to `first` directly before it; `divide` cuts the measure
 * `id` at `beat` (counted from 1 in units of the score's meter), the part
 * from there on becoming the measure `newId`.
 */
export type MeasureEdit =
  | { kind: "merge"; first: string; second: string }
  | { kind: "divide"; id: string; beat: number; newId: string };

/** The changed MEI text, or why the change cannot be made, as sentences for the volunteer. */
export type MeasureEditResult = { mei: string } | { refused: string };

/** Why an edit cannot be made; caught at the module's entry points. */
class Refusal extends Error {}

/** Two times closer than this, in whole notes, are the same. */
const SAME = 1e-6;

/** Signs that stand for the notes or rests of other places or measures. */
const STANDS_FOR_OTHERS = new Set([
  "mRpt",
  "mRpt2",
  "multiRpt",
  "multiRest",
  "beatRpt",
  "halfmRpt",
]);
const WHOLE_MEASURE = new Set(["mRest", "mSpace"]);
const LONG: Record<string, number> = { breve: 2, long: 4, maxima: 8 };

/** The content between an element's start and end tag. */
const contentOf = ({ tag, text }: Child): string =>
  tag.endsWith("/>") ? "" : text.slice(tag.length, text.lastIndexOf("</"));

/** `child` with `content` in place of its own. */
const withContent = ({ name, tag }: Child, content: string): string =>
  content
    ? `${tag.replace(/\s*\/?>$/, ">")}${content}</${name}>`
    : `${tag.replace(/\s*\/?>$/, "")}/>`;

const without = (tag: string, name: string): string =>
  tag.replace(new RegExp(`\\s${escapeRegex(name)}="[^"]*"`), "");

/** The element without its xml:id, for a second one beside it. */
const copyOf = (child: Child): Child => ({
  ...child,
  tag: without(child.tag, "xml:id"),
});

const joined = (list: Child[]): string => list.map((c) => c.text).join("");

/** How long an element of a layer lasts, in whole notes; 0 for clefs and grace notes. */
function lengthOf(child: Child): number {
  const { name, tag } = child;
  if (STANDS_FOR_OTHERS.has(name))
    throw new Refusal("there is a repeat sign or a rest over several measures");
  if (tagAttribute(tag, "grace") !== null || name === "graceGrp") return 0;
  const inner = () => children(contentOf(child));
  // A tuplet lasts as long as its content, whatever its own @dur.
  const dur = name === "tuplet" ? null : tagAttribute(tag, "dur");
  if (dur !== null) {
    const base = LONG[dur] ?? 1 / Number(dur);
    const dots = Number(
      tagAttribute(tag, "dots") ??
        inner().filter((c) => c.name === "dot").length,
    );
    // A note of a tuplet can state the ratio itself.
    const [num, numbase] = ["num", "numbase"].map((n) => tagAttribute(tag, n));
    const ratio = num && numbase ? Number(numbase) / Number(num) : 1;
    if (Number.isFinite(base)) return base * (2 - 2 ** -dots) * ratio;
  }
  if (["note", "rest", "space"].includes(name) || dur !== null)
    throw new Refusal("there is a note or rest without a readable duration");
  const lengths = inner().map(lengthOf);
  const sum = lengths.reduce((a, b) => a + b, 0);
  // Alternatives, and the notes of a chord, sound at the same time.
  if (["chord", "choice", "app", "subst"].includes(name))
    return Math.max(0, ...lengths);
  // Each of the two notes of a tremolo is written with the length of both.
  if (name === "fTrem") return sum / 2;
  if (name === "tuplet")
    return (
      (sum * Number(tagAttribute(tag, "numbase") ?? 2)) /
      Number(tagAttribute(tag, "num") ?? 3)
    );
  return sum;
}

/** `length` (in whole notes) as the values of @dur and @dots of as few rests as it takes. */
function values(length: number): { dur: string; dots: number }[] {
  const out: { dur: string; dots: number }[] = [];
  let rest = length;
  for (let base = 2; base >= 1 / 256; base /= 2)
    for (const dots of [1, 0])
      while (rest > base * (2 - 2 ** -dots) - SAME) {
        out.push({ dur: base === 2 ? "breve" : String(1 / base), dots });
        rest -= base * (2 - 2 ** -dots);
      }
  if (rest > SAME)
    throw new Refusal("a rest would get a length that cannot be written");
  return out;
}

/** Rests or spaces of `length`; the first keeps the attributes of `from`. */
function restsOf(name: "rest" | "space", length: number, from = ""): Child[] {
  return values(length).map(({ dur, dots }, i) => {
    let tag = i || !from ? `<${name}/>` : from.replace(/^<\w+/, `<${name}`);
    for (const attribute of ["dur", "dots", "dur.ppq", "num", "numbase"])
      tag = without(tag, attribute);
    tag = withAttr(tag, "dur", dur);
    if (dots) tag = withAttr(tag, "dots", String(dots));
    return { name, tag, text: tag };
  });
}

/** What a volunteer reads for an element that cannot be cut. */
const CROSSING: Record<string, string> = {
  note: "a note",
  chord: "a chord",
  tuplet: "a tuplet",
  bTrem: "a tremolo",
  fTrem: "a tremolo",
};

/** Whether a part of a beam still holds two notes or chords; one alone stands without a beam. */
function beamed(part: Child[]): boolean {
  const sounding = part.filter(
    (c) => !["rest", "space"].includes(c.name) && lengthOf(c) > 0,
  );
  return (
    sounding.length > 1 ||
    (sounding.length === 1 && !["note", "chord"].includes(sounding[0].name))
  );
}

/** The elements of a layer or beam before and from `point`, in whole notes. */
function cut(items: Child[], point: number): [Child[], Child[]] {
  const before: Child[] = [];
  const after: Child[] = [];
  let at = 0;
  for (const item of items) {
    const { name, tag } = item;
    const length = lengthOf(item);
    const end = at + length;
    const atPoint = Math.abs(at - point) < SAME;
    if (length === 0 && atPoint) {
      // A clef stands before the barline, a grace note with its note after it.
      const stays = !after.length && !/\sgrace="|<graceGrp/.test(item.text);
      (stays ? before : after).push(item);
    } else if (end < point + SAME) before.push(item);
    else if (at > point - SAME) after.push(item);
    else if (name === "beam") {
      const parts = cut(children(contentOf(item)), point - at);
      const wrap = (beam: Child, part: Child[]): Child[] =>
        beamed(part)
          ? [{ ...beam, text: withContent(beam, joined(part)) }]
          : part;
      before.push(...wrap(item, parts[0]));
      after.push(...wrap(copyOf(item), parts[1]));
    } else if (name === "rest" || name === "space") {
      const inner = contentOf(item);
      const [first, ...more] = restsOf(name, point - at, tag);
      before.push({ ...first, text: withContent(first, inner) }, ...more);
      after.push(...restsOf(name, end - point));
    } else
      throw new Refusal(
        `${CROSSING[name] ?? "a note or a rest"} goes across it`,
      );
    at = end;
  }
  return [before, after];
}

const wholeMeasureAt = (items: Child[]): number =>
  items.findIndex((item) => WHOLE_MEASURE.has(item.name));

/** The two parts of a layer's content divided at `point`; a rest for the whole measure becomes two. */
function cutLayer(items: Child[], point: number): [Child[], Child[]] {
  const whole = wholeMeasureAt(items);
  if (whole < 0) return cut(items, point);
  const text = `<${items[whole].name}/>`;
  return [
    items.slice(0, whole + 1),
    [{ name: items[whole].name, tag: text, text }, ...items.slice(whole + 1)],
  ];
}

const numberOf = (child: Child, position: number): string =>
  tagAttribute(child.tag, "n") ?? String(position + 1);

/** One measure of the file, read for an edit. */
interface Measure {
  info: MeasureInfo;
  element: Child;
  staves: Child[];
  /** Everything but its staves: numbers and control events. */
  events: Child[];
  /** Its length in whole notes: its longest layer's, else the meter's. */
  length: number;
}

/** Runs `read`, adding the staff to the reason of a refusal. */
function onStaff<T>(staff: string, read: () => T): T {
  try {
    return read();
  } catch (e) {
    if (e instanceof Refusal)
      throw new Refusal(`${e.message} on staff ${staff}`);
    throw e;
  }
}

function readMeasure(mei: string, info: MeasureInfo, meter: number): Measure {
  const [element] = children(mei.slice(info.start, info.end));
  const parts = children(contentOf(element));
  const staves = parts.filter((c) => c.name === "staff");
  const events = parts.filter((c) => c.name !== "staff");
  if (events.some((c) => /<(?:staff|layer)\b/.test(c.text)))
    throw new Refusal("there is an ossia or another version of a staff");
  if (/<tupletSpan\b|\stuplet="/.test(element.text))
    throw new Refusal("there is a tuplet that is not written around its notes");
  const lengths = staves.flatMap((staff, s) =>
    children(contentOf(staff)).map((layer) =>
      onStaff(numberOf(staff, s), () =>
        children(contentOf(layer))
          .filter((item) => !WHOLE_MEASURE.has(item.name))
          .reduce((sum, item) => sum + lengthOf(item), 0),
      ),
    ),
  );
  return {
    info,
    element,
    staves,
    events,
    length: Math.max(0, ...lengths) || meter,
  };
}

/** The meter at each measure. */
const meters = (mei: string, measures: MeasureInfo[]) =>
  definitionStates(mei, measures).map(({ def }) => ({
    length: measureLength(def),
    unit: timeUnit(def),
    unitOf: (n: number | null) =>
      timeUnit((n !== null && def.staves[n - 1]?.meter) || def),
    /** Whether its staves are equally long by their meters. */
    even: def.staves.every(
      ({ meter }) =>
        !meter || Math.abs(measureLength(meter) - measureLength(def)) < SAME,
    ),
  }));
type MeasureMeter = ReturnType<typeof meters>[number];

/** The meter of a measure that is edited, whose beats have to be the same
    times in every staff. */
function evenMeter(meter: MeasureMeter): MeasureMeter {
  if (!meter.even)
    throw new Refusal("its staves have time signatures of different lengths");
  return meter;
}

/** A place in time: the measure's index and the beat in it. */
type Place = [measure: number, beat: number];
/** Where a place of a staff whose beat is the note value `unit` goes. */
type Moved = (place: Place, unit: number) => Place;

const beatText = (beat: number): string => String(Number(beat.toFixed(5)));

/**
 * `text` (measure content that stood in the measure `from` and now stands in
 * `to`) with its @tstamp earlier by `by` whole notes and its @tstamp2, which
 * counts the measures to its end, following the places `moved` gives. Both
 * count beats of the staff they stand in (`within` for the whole text) or,
 * outside one, the first in @staff (`unitOf`).
 */
function retimed(
  text: string,
  from: number,
  to: number,
  by: number,
  moved: Moved,
  unitOf: MeasureMeter["unitOf"],
  within: number | null = null,
): string {
  if (!/\ststamp2?="/.test(text)) return text;
  let out = "";
  let last = 0;
  let inside = within;
  for (const { name, kind, start, end, attributes } of tagsIn(text)) {
    if (name === "staff" && kind !== "empty")
      inside = kind === "start" ? Number(attributes?.get("n")) : null;
    if (kind === "end") continue;
    const unit = unitOf(inside ?? staffOf(attributes));
    out +=
      text.slice(last, start) +
      text
        .slice(start, end)
        .replace(
          /(\ststamp(2?)=")(?:(\d+)m\s*\+\s*)?(\d*\.?\d+)(?=")/g,
          (
            all,
            name: string,
            end: string,
            bars: string | undefined,
            beat: string,
          ) => {
            if (!end)
              return by ? name + beatText(Number(beat) - by * unit) : all;
            const was: Place = [from + Number(bars ?? 0), Number(beat)];
            const is = moved(was, unit);
            return is[0] - to === was[0] - from && is[1] === was[1]
              ? all
              : `${name}${Math.max(0, is[0] - to)}m+${beatText(is[1])}`;
          },
        );
    last = end;
  }
  return out + text.slice(last);
}

/** The first staff a control event's @staff names; null for none. */
const staffOf = (attributes: Map<string, string> | null): number | null =>
  Number(attributes?.get("staff")?.trim().split(/\s+/)[0]) || null;

/**
 * The file with the measures `from` to `to` replaced by `text`, and the marks of
 * earlier measures that end in or after them following `moved`.
 */
function replaced(
  mei: string,
  measures: MeasureInfo[],
  from: number,
  to: number,
  text: string,
  moved: Moved,
  unitOf: MeasureMeter["unitOf"],
): string {
  let out = "";
  let last = 0;
  measures.slice(0, from).forEach((m, i) => {
    out +=
      mei.slice(last, m.start) +
      retimed(mei.slice(m.start, m.end), i, i, 0, moved, unitOf);
    last = m.end;
  });
  return (
    out +
    mei.slice(last, measures[from].start) +
    text +
    mei.slice(measures[to].end)
  );
}

/** Runs `edit`, a refusal put into a sentence by `sentence`. */
function refusing(
  sentence: (reason: string) => string,
  edit: () => MeasureEditResult,
): MeasureEditResult {
  try {
    return edit();
  } catch (e) {
    if (e instanceof Refusal) return { refused: sentence(e.message) };
    throw e;
  }
}

const notAt = (beat: number, reason: string): string =>
  `The measure cannot be split at beat ${beat}: ${reason}.`;

/**
 * The beats the file's measure `id` can be asked to be divided at, each with
 * the reason where it cannot (divideMeasure): every full beat inside it, and
 * the half beats it can be divided at.
 */
export function divisionPoints(
  mei: string,
  id: string,
): { beat: number; refused: string | null }[] {
  const measures = readMeasures(mei);
  const index = measures.findIndex((m) => m.id === id);
  if (index < 0) return [];
  const meter = meters(mei, measures)[index];
  let measure: Measure;
  try {
    measure = readMeasure(mei, measures[index], evenMeter(meter).length);
  } catch (e) {
    if (e instanceof Refusal)
      return [{ beat: 2, refused: notAt(2, e.message) }];
    throw e;
  }
  const out: { beat: number; refused: string | null }[] = [];
  const end = measure.length * meter.unit + 1;
  for (let beat = 1.5; beat < end - SAME; beat += 0.5) {
    try {
      cutStaves(measure, (beat - 1) / meter.unit);
      out.push({ beat, refused: null });
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      if (Number.isInteger(beat))
        out.push({ beat, refused: notAt(beat, e.message) });
    }
  }
  return out;
}

/** The staves of a measure before and from `point`, in whole notes. */
function cutStaves(measure: Measure, point: number): [string, string] {
  let first = "";
  let second = "";
  measure.staves.forEach((staff, s) => {
    const layers = children(contentOf(staff)).map((layer) => {
      const [before, after] = onStaff(numberOf(staff, s), () =>
        cutLayer(children(contentOf(layer)), point),
      );
      return { layer, before, after };
    });
    // A layer without content in one part is written there only when the
    // staff has no other.
    const some = layers.filter(({ before }) => before.length);
    const kept = some.length ? some : layers.slice(0, 1);
    const more = layers.filter(({ after }) => after.length);
    const next = more.length ? more : layers.slice(0, 1);
    const idle = layers.filter((l) => !kept.includes(l) && !next.includes(l));
    first += withContent(
      staff,
      [...kept, ...idle]
        .map(({ layer, before }) => withContent(layer, joined(before)))
        .join(""),
    );
    second += withContent(
      copyOf(staff),
      next
        .map((l) =>
          withContent(
            kept.includes(l) ? copyOf(l.layer) : l.layer,
            joined(l.after),
          ),
        )
        .join(""),
    );
  });
  return [first, second];
}

/**
 * The file with its measure `id` divided at `beat`; the part from there on is
 * the new measure `newId` directly after it. Beams and rests are cut in two.
 * It is refused where a note, chord, tuplet or tremolo goes across the beat.
 * A mark goes with the note it points to, else by its @tstamp.
 */
export function divideMeasure(
  mei: string,
  id: string,
  beat: number,
  newId: string,
): MeasureEditResult {
  return refusing(
    (reason) => notAt(beat, reason),
    () => {
      const measures = readMeasures(mei);
      const index = measures.findIndex((m) => m.id === id);
      if (index < 0) throw new Refusal("the encoding does not hold it");
      const meter = evenMeter(meters(mei, measures)[index]);
      const measure = readMeasure(mei, measures[index], meter.length);
      const { unitOf } = meter;
      const point = (beat - 1) / meter.unit;
      if (!(point > SAME && point < measure.length - SAME))
        throw new Refusal(
          `it lasts ${beatText(measure.length * meter.unit)} beats`,
        );
      const [first, second] = cutStaves(measure, point);
      const moved: Moved = ([m, b], unit) =>
        m < index || (m === index && b - 1 < point * unit - SAME)
          ? [m, b]
          : m === index
            ? [m + 1, b - point * unit]
            : [m + 1, b];
      const numbers = measure.events.filter((c) => c.name === "mNum");
      let firstEvents = "";
      let secondEvents = "";
      for (const event of measure.events) {
        if (event.name === "mNum") continue;
        const later = isLater(event.text, second, point, unitOf);
        const text = retimed(
          event.text,
          index,
          later ? index + 1 : index,
          later ? point : 0,
          moved,
          unitOf,
        );
        if (later) secondEvents += text;
        else firstEvents += text;
      }
      const { tag } = measure.element;
      const right = tagAttribute(tag, "right");
      const open = `<measure xml:id="${xmlEscape(newId)}"${right ? ` right="${xmlEscape(right)}"` : ""}>`;
      return {
        mei: replaced(
          mei,
          measures,
          index,
          index,
          without(tag, "right") +
            joined(numbers) +
            first +
            firstEvents +
            `</measure>${open}` +
            retimed(second, index, index + 1, point, moved, unitOf) +
            secondEvents +
            "</measure>",
          moved,
          unitOf,
        ),
      };
    },
  );
}

/** Whether a mark belongs to the later part of a measure, whose staves are
    `later` and which starts at `point`, in whole notes. */
function isLater(
  event: string,
  later: string,
  point: number,
  unitOf: MeasureMeter["unitOf"],
): boolean {
  for (const { attributes } of tagsIn(event)) {
    const id = (attributes?.get("startid") ?? attributes?.get("plist"))
      ?.trim()
      .split(/\s+/)[0]
      .slice(1);
    if (id) return later.includes(`xml:id="${id}"`);
    const tstamp = attributes?.get("tstamp");
    if (tstamp !== undefined)
      return Number(tstamp) - 1 > point * unitOf(staffOf(attributes)) - SAME;
  }
  return false;
}

/** Why what stands between two measures keeps them apart. */
const BETWEEN: Record<string, string> = {
  scoreDef: "the key, the meter or a clef changes between them",
  staffDef: "the key, the meter or a clef changes between them",
  ending: "an ending starts or ends between them",
  section: "a section starts or ends between them",
  mdiv: "a movement starts between them",
};

/**
 * The file with its measure `second` joined to `first`, the measure directly
 * before it: their layers are joined by number, a rest for the whole measure
 * beside notes becomes a rest of that length, and the marks of the second move
 * by the length of the first. It is refused where a repeat sign, a change of
 * key, meter or clef, or the edge of a section, ending or movement stands
 * between them. A system or page break between them is left out.
 */
export function mergeMeasures(
  mei: string,
  first: string,
  second: string,
): MeasureEditResult {
  return refusing(
    (reason) => `The two measures cannot be merged: ${reason}.`,
    () => {
      const measures = readMeasures(mei);
      const index = measures.findIndex((m) => m.id === first);
      if (index < 0 || measures[index + 1]?.id !== second)
        throw new Refusal("they do not follow each other in the encoding");
      const between = mei.slice(measures[index].end, measures[index + 1].start);
      for (const { name } of tagsIn(between))
        if (!["sb", "pb", "cb"].includes(name))
          throw new Refusal(BETWEEN[name] ?? "something stands between them");
      const meter = evenMeter(meters(mei, measures)[index]);
      const a = readMeasure(mei, measures[index], meter.length);
      const b = readMeasure(mei, measures[index + 1], meter.length);
      const barlines = [
        tagAttribute(a.element.tag, "right"),
        tagAttribute(b.element.tag, "left"),
      ];
      if (barlines.some((barline) => barline?.startsWith("rpt")))
        throw new Refusal("a repeat sign stands between them");

      // The ids that go, with the id each reference to them gets.
      const gone = new Map<string, string>();
      const becomes = (from?: Child, to?: Child) => {
        const [x, y] = [from, to].map(
          (c) => c && tagAttribute(c.tag, "xml:id"),
        );
        if (x && y) gone.set(x, y);
      };
      becomes(b.element, a.element);
      const { unitOf } = meter;
      const moved: Moved = ([m, at], unit) =>
        m <= index
          ? [m, at]
          : m === index + 1
            ? [index, at + a.length * unit]
            : [m - 1, at];
      /** Elements of the second measure at their time in the merged one. */
      const later = (text: string, staff: number | null = null) =>
        retimed(text, index + 1, index, -a.length, moved, unitOf, staff);

      const joinLayers = (staff: number, x?: Child, y?: Child): string => {
        becomes(y, x);
        const [ours, theirs] = [x, y].map((l) =>
          l ? children(contentOf(l)) : [],
        );
        const [i, j] = [wholeMeasureAt(ours), wholeMeasureAt(theirs)];
        if (i >= 0 && j >= 0 && ours[i].name === theirs[j].name) {
          becomes(theirs[j], ours[i]);
          return withContent(
            x!,
            joined([...ours, ...theirs.filter((_, k) => k !== j)]),
          );
        }
        /** The elements with a rest for the whole measure as one of its length. */
        const timed = (items: Child[], whole: number, length: number) =>
          items.flatMap((item, k) =>
            k === whole
              ? restsOf(
                  item.name === "mRest" ? "rest" : "space",
                  length,
                  item.tag,
                )
              : [item],
          );
        const start = timed(ours, i, a.length);
        const gap = a.length - start.reduce((sum, c) => sum + lengthOf(c), 0);
        const pad = theirs.length && gap > SAME ? restsOf("space", gap) : [];
        return withContent(
          (x ?? y)!,
          joined([...start, ...pad]) +
            later(joined(timed(theirs, j, b.length)), staff),
        );
      };
      /** The elements of both lists paired by number, the first list's order first. */
      const pairs = (xs: Child[], ys: Child[]) => {
        const numbers = [
          ...new Set([...xs.map(numberOf), ...ys.map(numberOf)]),
        ];
        return numbers.map((n) => ({
          n,
          x: xs.find((c, k) => numberOf(c, k) === n),
          y: ys.find((c, k) => numberOf(c, k) === n),
        }));
      };
      const staves = pairs(a.staves, b.staves).map(({ n, x, y }) => {
        becomes(y, x);
        const [ours, theirs] = [x, y].map((s) =>
          s ? children(contentOf(s)) : [],
        );
        return withContent(
          (x ?? y)!,
          onStaff(n, () =>
            pairs(ours, theirs)
              .map((layers) => joinLayers(Number(n), layers.x, layers.y))
              .join(""),
          ),
        );
      });

      let tag = without(without(a.element.tag, "right"), "metcon");
      const right = tagAttribute(b.element.tag, "right");
      if (right) tag = withAttr(tag, "right", right);
      const isNumber = (c: Child) => c.name === "mNum";
      const merged =
        joined(a.events.filter(isNumber)) +
        staves.join("") +
        a.events
          .filter((c) => !isNumber(c))
          .map((c) => retimed(c.text, index, index, 0, moved, unitOf))
          .join("") +
        b.events
          .filter((c) => !isNumber(c))
          .map((c) => later(c.text))
          .join("");
      let out = replaced(
        mei,
        measures,
        index,
        index + 1,
        withContent({ ...a.element, tag }, merged),
        moved,
        unitOf,
      );
      for (const [from, to] of gone)
        if (out.includes(`#${from}`))
          out = out.replace(
            new RegExp(`#${escapeRegex(from)}(?=["\\s])`, "g"),
            () => `#${to}`,
          );
      return { mei: out };
    },
  );
}

/**
 * The uploaded file (with an xml:id on every element) after `edits`, each made
 * on the result of those before it. An edit that cannot be made is left out and
 * named in `refused`: the measures after it then count otherwise than in a
 * placement made with it.
 */
export function applyMeasureEdits(
  upload: string,
  edits: MeasureEdit[],
): { mei: string; refused: { edit: MeasureEdit; reason: string }[] } {
  let mei = upload;
  const refused: { edit: MeasureEdit; reason: string }[] = [];
  for (const edit of edits) {
    const result =
      edit.kind === "merge"
        ? mergeMeasures(mei, edit.first, edit.second)
        : divideMeasure(mei, edit.id, edit.beat, edit.newId);
    if ("mei" in result) mei = result.mei;
    else refused.push({ edit, reason: result.refused });
  }
  return { mei, refused };
}

/** applyMeasureEdits' text; throws when an edit cannot be made. */
export function withMeasureEdits(upload: string, edits: MeasureEdit[]): string {
  const { mei, refused } = applyMeasureEdits(upload, edits);
  if (refused.length)
    throw new Error(
      `the uploaded encoding cannot be changed as recorded (${refused[0].reason})`,
    );
  return mei;
}

/** An xml:id for the second part of a divided file measure, unused by `edits`. */
export function dividedMeasureId(edits: MeasureEdit[]): string {
  const taken = new Set(edits.map((e) => e.kind === "divide" && e.newId));
  let k = 1;
  while (taken.has(`divided-measure-${k}`)) k++;
  return `divided-measure-${k}`;
}
