// Joining the encoding of a segment into the shared score. A score is divided
// into larger segments (mei-segments.ts) with one encoding task each (locator
// `segment-<xml:id>`); every volunteer edits a copy of the whole score, but an
// accepted PR must contribute only its segment's notation, leaving the others
// as they stand in the base file. Pure functions: MEI text in, MEI text out.
// No DOM, filesystem or network access.
//
// The join keeps the base file verbatim outside the content of the segment's
// element and takes the fork's content there wholesale (spliceSegment): the
// segment's measures, page breaks and markers of a change of key or meter must
// be the base's, and so must what the setup tasks own (measure numbers,
// pickups, repeat barlines, endings, signs, score definitions). The result is
// checked afterwards (assertSpliceIntegrity), so a fork that smuggles in a page
// break or a duplicate measure is rejected rather than merged. A setup task's
// file, built from the score's model, contributes the content of several
// segments and the opening score definitions of movements in one step
// (spliceSegments).

import {
  elementsNamed,
  tagAttribute,
  tagsIn,
  type TagAt,
  xmlEscape,
  xmlUnescape,
} from "./mei-xml.ts";
import {
  divisionContents,
  scoreSegments,
  segmentName,
  segmentTitle,
  type DivisionContent,
  type ScoreSegment,
} from "./mei-segments.ts";
import {
  BUILT_SIGN_ID,
  DEF_CHANGE_PREFIX,
  SIGN_TEXT,
  type MeasureSign,
} from "./mei-facsimile.ts";

/**
 * A page splice failed on a precondition of the base score: the page's
 * `<pb>`, or the next page's, is missing from it, a measure of the page
 * stands outside the page's span in it, or the part of it outside the page
 * already breaks an integrity check (assertSpliceIntegrity).
 */
export class BaseScoreError extends Error {}

/** The page breaks and measures of a score that a splice checks. */
interface ScoreMarks {
  /** Per surface a `<pb>` names ("surface-N" from facs="#surface-N"), where
      its `<pb>` tags stand, in document order. */
  breaks: Map<string, number[]>;
  /** How many `<pb>` tags name no surface, or cannot be read. */
  unplaced: number;
  /** The measures; `id` is undefined without an xml:id, null where the tag
      cannot be read. */
  measures: { start: number; id: string | null | undefined }[];
}

/** The page breaks and measures of `mei`, outside comments. */
function scoreMarks(mei: string): ScoreMarks {
  const marks: ScoreMarks = { breaks: new Map(), unplaced: 0, measures: [] };
  for (const { name, kind, start, attributes } of tagsIn(mei)) {
    if (kind === "end") continue;
    if (name === "measure") {
      const id = attributes && attributes.get("xml:id");
      marks.measures.push({ start, id });
    } else if (name === "pb") {
      const facs = attributes?.get("facs") ?? "";
      if (!facs.startsWith("#")) marks.unplaced++;
      else {
        const starts = marks.breaks.get(facs.slice(1));
        if (starts) starts.push(start);
        else marks.breaks.set(facs.slice(1), [start]);
      }
    }
  }
  return marks;
}

/**
 * How a splice names what it joins in its messages: `title`, the
 * names of the segments, and `other`, the score their content is taken
 * from ("the submission", "the rebuilt score").
 */
interface SegmentWords {
  title: string;
  other: string;
}

/** `text` with its first letter in upper case. */
const capital = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1);

/** "page N" for the surface `surface-N`, else a page with the surface's xml:id. */
const pageName = (surface: string): string => {
  const n = /^surface-(\d+)$/.exec(surface)?.[1];
  return n ? `page ${n}` : `a page (${surface})`;
};

/**
 * Assert the structural invariants a splice must keep: the result carries
 * exactly the base's `<pb>` markers (one per surface, none smuggled in or
 * lost), and no measure xml:id appears twice document-wide. `forkPart` is the
 * range of the result taken from the fork. Throws a descriptive Error on the
 * first violation, a BaseScoreError when every tag involved lies outside
 * `forkPart`, i.e. the violation is in the base score already; the checks are
 * what turn a fork that would silently corrupt the score into a loud
 * rejection. The messages name what is joined by `words`.
 */
function assertSpliceIntegrity(
  base: ScoreMarks,
  spliced: ScoreMarks,
  forkPart: { from: number; to: number },
  words: SegmentWords,
): void {
  const fault = (...offsets: number[]) =>
    offsets.every((at) => at < forkPart.from || at >= forkPart.to)
      ? BaseScoreError
      : Error;
  // The score the checks read, as the messages name it.
  const score =
    forkPart.to > forkPart.from
      ? `the score with ${words.title} taken from ${words.other}`
      : "the score";
  for (const [surface, starts] of spliced.breaks) {
    if (!base.breaks.has(surface)) {
      throw new Error(
        `${capital(words.other)} adds a page break to ${words.title} for ${pageName(surface)}, which is not a page of the score.`,
      );
    }
    if (starts.length > 1) {
      throw new (fault(...starts))(
        `${capital(score)} holds ${starts.length} page breaks for ${pageName(surface)}.`,
      );
    }
  }
  for (const surface of base.breaks.keys()) {
    if (!spliced.breaks.has(surface)) {
      throw new Error(
        `The page break for ${pageName(surface)} is missing from ${score}.`,
      );
    }
  }

  if (spliced.unplaced > base.unplaced) {
    throw new Error(
      `${capital(words.other)} adds a page break to ${words.title} that names no page.`,
    );
  }

  const measureIds = new Map<string, number>();
  for (const { start, id } of spliced.measures) {
    if (id === null) {
      throw new (fault(start))(`A measure of ${score} cannot be read.`);
    }
    if (id === undefined) continue;
    const first = measureIds.get(id);
    if (first !== undefined) {
      throw new (fault(first, start))(
        `Two measures of ${score} have the same identifier (${id}).`,
      );
    }
    measureIds.set(id, start);
  }
}

/**
 * The offsets of the notation of the larger segment `segmentId`
 * (mei-segments.ts) in `mei`: the content of the element ScoreSegment.content
 * names. Null when the score's segments cannot be read or it has no such
 * segment.
 */
export function segmentSpan(
  mei: string,
  segmentId: string,
): { from: number; to: number } | null {
  const read = scoreSegments(mei);
  if (!read.ok) return null;
  const content = read.segments.find((s) => s.id === segmentId)?.content;
  if (content === undefined) return null;
  const found = divisionContents(mei).get(content);
  return found?.length === 1 ? { from: found[0].from, to: found[0].to } : null;
}

/**
 * A measure, a page break or a marker of a change of key or meter (a
 * `<scoreDef>` whose xml:id starts with DEF_CHANGE_PREFIX) of a segment, as
 * the checks compare them.
 */
interface SegmentMark {
  kind: "measure" | "pb" | "scoreDef";
  /** A measure's or marker's xml:id; "" for a page break or a measure without one. */
  id: string;
  /** The `@facs` as written; "" without one. */
  facs: string;
  /** A marker's whole element, as compared (markerElement); "" where it is not. */
  element: string;
  /** A measure's `@n`, unescaped; "" where it is not a measure or has none. */
  n: string;
}

/** The marks as their places are compared: without the measures' numbers, and
    with `changes` without the markers of a change of key or meter. */
const placed = (marks: SegmentMark[], changes = false): string =>
  JSON.stringify(
    marks.flatMap(({ n: _n, ...mark }) =>
      changes && mark.kind === "scoreDef" ? [] : [mark],
    ),
  );

/** The segments as they are compared; with `changes` without the markers of a
    change of key or meter among their definitions. */
const divided = (segments: ScoreSegment[], changes = false): string =>
  JSON.stringify(
    segments.map((segment) => ({
      ...segment,
      definitions: segment.definitions.filter(
        (id) => !changes || !id.startsWith(DEF_CHANGE_PREFIX),
      ),
    })),
  );

/** A measure by its number, or by its xml:id when it has none. */
const measureName = (measure: { id: string; n: string }): string =>
  measure.n
    ? `measure ${measure.n}`
    : `a measure without a number${measure.id ? ` (${measure.id})` : ""}`;

/**
 * The element `xml` (a start tag through its end tag, or an empty-element
 * tag) as a marker is compared: each tag with its name and its attributes
 * other than xml:id, sorted by name, values unescaped, an empty-element tag
 * as a start tag and an end tag, and the text between tags with the
 * whitespace at its ends removed. Two elements that differ only in their
 * xml:ids, the order of attributes, the quotes around values and the
 * whitespace between tags compare equal. Null when a tag's attributes cannot
 * be read.
 */
function markerElement(xml: string): string | null {
  let out = "";
  let last = 0;
  for (const tag of tagsIn(xml)) {
    out += xmlEscape(xmlUnescape(xml.slice(last, tag.start).trim()));
    last = tag.end;
    if (tag.attributes === null) return null;
    const attributes = [...tag.attributes]
      .filter(([name]) => name !== "xml:id")
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, value]) => ` ${name}="${xmlEscape(xmlUnescape(value))}"`)
      .join("");
    if (tag.kind !== "end") out += `<${tag.name}${attributes}>`;
    if (tag.kind !== "start") out += `</${tag.name}>`;
  }
  return out;
}

/**
 * The element of `xml` that starts with `tag`: through the first end tag of
 * its name after it, which holds for an element that holds no element of
 * its own name; to the end of `xml` without one.
 */
function elementText(xml: string, tag: TagAt): string {
  if (tag.kind === "empty") return xml.slice(tag.start, tag.end);
  const close = `</${tag.name}>`;
  const at = xml.indexOf(close, tag.end);
  return xml.slice(tag.start, at < 0 ? xml.length : at + close.length);
}

/**
 * The measures, page breaks and markers in `span` of `mei`, in order; a
 * marker's whole element is given as markerElement compares it where
 * `markerElements`. A measure or marker that cannot be read throws `Fault`
 * with a message that names the segment `title` and the score `side`.
 */
function segmentMarks(
  mei: string,
  span: { from: number; to: number },
  title: string,
  side: string,
  Fault: new (message: string) => Error,
  markerElements: boolean,
): SegmentMark[] {
  const marks: SegmentMark[] = [];
  const xml = mei.slice(span.from, span.to);
  for (const tag of tagsIn(xml)) {
    if (tag.kind === "end") continue;
    if (tag.name === "scoreDef") {
      // A marker is told by its xml:id, read in the start tag as written.
      const id = /\bxml:id\s*=\s*["']([^"']*)["']/.exec(
        xml.slice(tag.start, tag.end),
      )?.[1];
      if (!id?.startsWith(DEF_CHANGE_PREFIX)) continue;
      // A <scoreDef> holds no <scoreDef>: the element ends at the next end tag.
      const closeAt =
        tag.kind === "empty" ? tag.end : xml.indexOf("</scoreDef>", tag.end);
      const end =
        tag.kind === "empty" ? tag.end : closeAt + "</scoreDef>".length;
      const element =
        tag.attributes === null || closeAt < 0
          ? null
          : markerElements
            ? markerElement(xml.slice(tag.start, end))
            : "";
      if (element === null)
        throw new Fault(
          `A change of key or time signature in ${title} cannot be read in ${side} (${id}).`,
        );
      marks.push({ kind: "scoreDef", id, facs: "", element, n: "" });
      continue;
    }
    if (tag.name !== "measure" && tag.name !== "pb") continue;
    if (tag.name === "measure" && tag.attributes === null)
      throw new Fault(`A measure of ${title} cannot be read in ${side}.`);
    marks.push({
      kind: tag.name,
      id: tag.name === "measure" ? (tag.attributes?.get("xml:id") ?? "") : "",
      facs: tag.attributes?.get("facs") ?? "",
      element: "",
      n:
        tag.name === "measure"
          ? xmlUnescape(tag.attributes?.get("n") ?? "")
          : "",
    });
  }
  return marks;
}

/**
 * Whether a `<scoreDef>` gives nothing but which staves are shown from there
 * on (`<staffDef>` @visible) and their names (`<label>`, `<labelAbbr>`), as a
 * transcription draft writes it at a system that prints other staves than
 * the one before. It sets no key, meter, clef or staff.
 */
function showsStaves(element: string): boolean {
  const allowed: Record<string, string[]> = {
    scoreDef: [],
    staffGrp: [],
    staffDef: ["n", "visible"],
    label: [],
    labelAbbr: [],
  };
  let staves = 0;
  for (const tag of tagsIn(element)) {
    if (tag.kind === "end") continue;
    const names = Object.hasOwn(allowed, tag.name) ? allowed[tag.name] : null;
    if (!names || !tag.attributes) return false;
    for (const name of tag.attributes.keys())
      if (name !== "xml:id" && !names.includes(name)) return false;
    if (tag.name === "staffDef") {
      if (!tag.attributes.has("visible")) return false;
      staves++;
    }
  }
  return staves > 0;
}

/** The repeat barlines of `@left` and `@right`. */
const isRepeatBar = (value: string): boolean => value.startsWith("rpt");

/** The double and final barlines the repeats and endings set. */
const BARLINE_NAME: Record<string, string> = { dbl: "double", end: "final" };

/**
 * What of a segment's content `xml` the encoding may not change: each
 * measure's repeat barlines (`@left`, `@right`) and whether it is a pickup
 * (`@metcon`), each `<ending>` with its attributes but its xml:id and its
 * measures' xml:ids, each sign the score builder wrote (BUILT_SIGN_ID) by
 * its xml:id with its measure and its element as markerElement compares it,
 * and each `<scoreDef>` that is no marker of a change of key or meter and
 * gives more than which staves a system shows and their names (showsStaves).
 */
function encodingOwned(xml: string): {
  measures: { left: string; right: string; pickup: boolean }[];
  endings: string[];
  signs: Map<string, { measure: { id: string; n: string }; element: string }>;
  scoreDefs: string[];
} {
  const measures: { left: string; right: string; pickup: boolean }[] = [];
  const endings: { attributes: string; measures: string[] }[] = [];
  const open: { attributes: string; measures: string[] }[] = [];
  const signs = new Map<
    string,
    { measure: { id: string; n: string }; element: string }
  >();
  const scoreDefs: string[] = [];
  let measure = { id: "", n: "" };
  for (const tag of tagsIn(xml)) {
    const attribute = (name: string) =>
      xmlUnescape(tag.attributes?.get(name) ?? "");
    if (tag.name === "ending") {
      if (tag.kind === "end") open.pop();
      else {
        const ending = {
          attributes: markerElement(xml.slice(tag.start, tag.end)) ?? "",
          measures: [],
        };
        endings.push(ending);
        if (tag.kind === "start") open.push(ending);
      }
      continue;
    }
    if (tag.kind === "end") continue;
    if (tag.name === "measure") {
      measure = { id: attribute("xml:id"), n: attribute("n") };
      for (const ending of open) ending.measures.push(measure.id);
      measures.push({
        left: attribute("left"),
        right: attribute("right"),
        pickup: attribute("metcon") === "false",
      });
    } else if (
      (tag.name === "repeatMark" || tag.name === "dir") &&
      BUILT_SIGN_ID.test(attribute("xml:id"))
    ) {
      signs.set(attribute("xml:id"), {
        measure,
        element: markerElement(elementText(xml, tag)) ?? "",
      });
    } else if (
      tag.name === "scoreDef" &&
      !attribute("xml:id").startsWith(DEF_CHANGE_PREFIX)
    ) {
      const element = elementText(xml, tag);
      if (!showsStaves(element)) scoreDefs.push(markerElement(element) ?? "");
    }
  }
  return {
    measures,
    endings: endings.map((e) => `${e.attributes} ${e.measures.join(" ")}`),
    signs,
    scoreDefs,
  };
}

/** A sign's name as the score shows it. */
const signName = (element: string): string => {
  if (element.startsWith("<dir")) return SIGN_TEXT.toCoda;
  const func = /\bfunc="([^"]*)"/.exec(element)?.[1] ?? "";
  return SIGN_TEXT[func as MeasureSign] || func;
};

/**
 * The content of segment `segment` (of the base's segments) in the base
 * and in `otherMei`, whose divisions are `contents`, with their marks (segmentMarks), after the checks that
 * the other score holds the segment's element under the same name, and the
 * base's measures (same xml:ids in the same order with the same `@facs`)
 * and markers (same xml:ids at the same measures, with the same element as
 * markerElement compares it where `strict`). With `strict` (an encoding),
 * also what encodingOwned reads must be the base's, but for a change of
 * `@left` or `@right` that involves no repeat barline and, at `@right`, takes
 * the place of no double or final one. With `changes` the other score may set
 * other markers, and none is compared. The messages name
 * the segment by its label or name and the other score as `other`. A fault
 * of the base is a BaseScoreError.
 */
function segmentParts(
  baseMei: string,
  otherMei: string,
  contents: Record<"base" | "other", Map<string, DivisionContent[]>>,
  segment: ScoreSegment,
  other: string,
  strict: boolean,
  changes = false,
): {
  base: { from: number; to: number };
  fork: { from: number; to: number };
  baseMarks: SegmentMark[];
  forkMarks: SegmentMark[];
} {
  const title = segmentTitle(segment);
  const contentOf = (
    divisions: Map<string, DivisionContent[]>,
    side: string,
    Fault: new (message: string) => Error,
  ) => {
    const found = divisions.get(segment.content) ?? [];
    if (found.length !== 1)
      throw new Fault(
        found.length
          ? `${capital(side)} holds ${title} more than once (${segment.content}).`
          : `${title} is missing from ${side} (${segment.content}).`,
      );
    return found[0];
  };
  const base = contentOf(contents.base, "the score", BaseScoreError);
  const fork = contentOf(contents.other, other, Error);
  const kind = (name: string) => (name === "mdiv" ? "movement" : name);
  if (fork.name !== base.name)
    throw new Error(
      `${title} is a ${kind(base.name)} in the score and a ${kind(fork.name)} in ${other}.`,
    );

  const baseMarks = segmentMarks(
    baseMei,
    base,
    title,
    "the score",
    BaseScoreError,
    strict,
  );
  const forkMarks = segmentMarks(otherMei, fork, title, other, Error, strict);
  const measuresOf = (marks: SegmentMark[]) =>
    marks.filter((mark) => mark.kind === "measure");
  const baseMeasures = measuresOf(baseMarks);
  const forkMeasures = measuresOf(forkMarks);
  // Measures are compared by xml:id.
  const unnamed = baseMeasures.find((m) => !m.id);
  if (unnamed)
    throw new BaseScoreError(
      `${capital(measureName(unnamed))} of ${title} has no identifier (xml:id) in the score.`,
    );
  const dropped = baseMeasures.find(
    (m) => !forkMeasures.some((f) => f.id === m.id),
  );
  if (dropped)
    throw new Error(
      `${capital(measureName(dropped))} of ${title} is missing from ${other}.`,
    );
  const added = forkMeasures.find(
    (f) => !baseMeasures.some((m) => m.id === f.id),
  );
  if (added)
    throw new Error(
      `${capital(other)} adds a measure to ${title}${added.n ? `, numbered ${added.n}` : added.id ? ` (${added.id})` : ""}.`,
    );
  if (forkMeasures.length !== baseMeasures.length)
    throw new Error(
      `${title} holds ${baseMeasures.length} measures in the score and ${forkMeasures.length} in ${other}.`,
    );
  const moved = baseMeasures.find((m, i) => forkMeasures[i].id !== m.id);
  if (moved)
    throw new Error(
      `The measures of ${title} stand in another order in ${other}, from ${measureName(moved)} on.`,
    );
  const relinked = baseMeasures.find((m, i) => forkMeasures[i].facs !== m.facs);
  if (relinked)
    throw new Error(
      `${capital(measureName(relinked))} of ${title} is linked to another measure box in ${other}.`,
    );

  // Each marker with the number of measures before it.
  const markersOf = (marks: SegmentMark[]) => {
    let measures = 0;
    return marks.flatMap((mark) => {
      if (mark.kind === "measure") measures++;
      return mark.kind === "scoreDef" ? [{ ...mark, measures }] : [];
    });
  };
  const baseMarkers = changes ? [] : markersOf(baseMarks);
  const forkMarkers = changes ? [] : markersOf(forkMarks);
  // A marker stands before the measure it changes.
  const at = (marker: { id: string; measures: number }) => {
    const measure = baseMeasures[marker.measures];
    return measure ? `at ${measureName(measure)}` : `at the end (${marker.id})`;
  };
  for (const marker of baseMarkers) {
    const found = forkMarkers.find((f) => f.id === marker.id);
    if (!found)
      throw new Error(
        `The change of key or time signature ${at(marker)} of ${title} is missing from ${other}.`,
      );
    if (found.measures !== marker.measures)
      throw new Error(
        `The change of key or time signature ${at(marker)} of ${title} stands at another measure in ${other}.`,
      );
    if (found.element !== marker.element)
      throw new Error(
        `The key or time signature ${at(marker)} of ${title} was changed. It is set in "Score definition".`,
      );
  }
  const extra = forkMarkers.find(
    (f) => !baseMarkers.some((m) => m.id === f.id),
  );
  if (extra)
    throw new Error(
      `A change of key or time signature was added to ${title}. Changes are set in "Score definition".`,
    );

  if (strict) {
    const owned = (mei: string, span: { from: number; to: number }) =>
      encodingOwned(mei.slice(span.from, span.to));
    const was = owned(baseMei, base);
    const is = owned(otherMei, fork);
    baseMeasures.forEach((measure, i) => {
      const [before, after] = [was.measures[i], is.measures[i]];
      const name = measureName(measure);
      if (forkMeasures[i].n !== measure.n)
        throw new Error(
          `The number of ${name} in ${title} was changed. Measure numbers are set in "Measure correction".`,
        );
      if (after.pickup !== before.pickup)
        throw new Error(
          `${capital(name)} in ${title} ${after.pickup ? "was made" : "is no longer"} a pickup. Pickups are set in "Measure correction".`,
        );
      const repeats = (a: string, b: string) =>
        a !== b && (isRepeatBar(a) || isRepeatBar(b));
      if (
        repeats(before.left, after.left) ||
        repeats(before.right, after.right)
      )
        throw new Error(
          `The repeat barlines of ${name} in ${title} were changed. Repeats are set in "Repeats and endings".`,
        );
      const barline = BARLINE_NAME[before.right];
      if (barline && after.right !== before.right)
        throw new Error(
          `The ${barline} barline of ${name} in ${title} was ${["", "single"].includes(after.right) ? "removed" : "changed"}. It is set in "Repeats and endings".`,
        );
    });
    if (JSON.stringify(is.endings) !== JSON.stringify(was.endings))
      throw new Error(
        `The endings of ${title} were changed. Endings are set in "Repeats and endings".`,
      );
    for (const [id, sign] of was.signs)
      if (
        is.signs.get(id)?.element !== sign.element ||
        is.signs.get(id)?.measure.id !== sign.measure.id
      )
        throw new Error(
          `The sign ${signName(sign.element)} of ${measureName(sign.measure)} in ${title} was ${is.signs.has(id) ? "changed" : "removed"}. Signs are set in "Repeats and endings".`,
        );
    if (JSON.stringify(is.scoreDefs) !== JSON.stringify(was.scoreDefs))
      throw new Error(
        `A score definition in ${title} was added, removed or changed. Keys, time signatures and staves are set in "Score definition".`,
      );
  }
  return { base, fork, baseMarks, forkMarks };
}

/**
 * Splice the fork's encoding of one larger segment into the base score.
 * `segmentId` is the segment's xml:id (mei-segments.ts); the base's content
 * of the element that holds the segment's notation (ScoreSegment.content) is
 * replaced by the fork's content of the element with the same xml:id, and
 * everything outside it is kept from the base: a change the fork makes
 * outside its segment does not reach the result, and the element's own tag
 * stays the base's.
 *
 * Throws when the fork lacks that element or has it under another name;
 * when the segment's measures are not the base's (same xml:ids in the same
 * order with the same `@facs`); when its markers of a change of key or
 * meter are not the base's (same xml:ids at the same measures with the same
 * attributes and content, compared as markerElement compares them); when it
 * changes what other tasks own (segmentParts with `strict`: measure numbers,
 * pickups, repeat barlines, a double or final barline at the end of a
 * measure, endings, the signs the builder wrote, a score
 * definition); when the result fails the page break and measure id checks
 * (assertSpliceIntegrity); when a page break of the segment stands at
 * another measure; or when the result divides into other segments than the
 * base. A fault of the base score is a BaseScoreError: it fails the page
 * break and measure id checks itself, its segments cannot be read, it has
 * no segment `segmentId`, the element that holds the segment's notation
 * stands in it twice, or a measure of the segment has no xml:id.
 */
export function spliceSegment(
  baseMei: string,
  forkMei: string,
  segmentId: string,
): string {
  const before = scoreSegments(baseMei);
  if (!before.ok) throw new BaseScoreError(before.message);
  const segment = before.segments.find((s) => s.id === segmentId);
  const words = {
    title: segment ? segmentTitle(segment) : segmentName(segmentId),
    other: "the submission",
  };
  // With nothing taken from a fork, every violation is the base's.
  const marks = scoreMarks(baseMei);
  assertSpliceIntegrity(marks, marks, { from: 0, to: 0 }, words);
  if (!segment)
    throw new BaseScoreError(`The score has no ${segmentName(segmentId)}.`);
  const { base, fork, baseMarks, forkMarks } = segmentParts(
    baseMei,
    forkMei,
    { base: divisionContents(baseMei), other: divisionContents(forkMei) },
    segment,
    words.other,
    true,
  );
  const spliced =
    baseMei.slice(0, base.from) +
    forkMei.slice(fork.from, fork.to) +
    baseMei.slice(base.to);
  assertSpliceIntegrity(
    marks,
    scoreMarks(spliced),
    { from: base.from, to: base.from + fork.to - fork.from },
    words,
  );
  if (placed(forkMarks) !== placed(baseMarks))
    throw new Error(
      `A page break in ${words.title} stands at another measure in the submission.`,
    );
  const after = scoreSegments(spliced);
  if (!after.ok)
    throw new Error(
      `The submission changes the sections of ${words.title}: ${after.message}`,
    );
  if (JSON.stringify(after.segments) !== JSON.stringify(before.segments))
    throw new Error(
      "The submission changes the movements or sections of the score.",
    );
  return spliced;
}

/**
 * The base score with the content of the larger segments `segmentIds` taken
 * from `builtMei` (a file built from the score's model), and the opening
 * `<scoreDef>` of each `<mdiv>` of `openingMdivs` (by xml:id;
 * ScoreSegment.definitions[0] of its first segment); everything else stays
 * the base's, the header included. Each segment is checked as by
 * spliceSegment, except that its measures' content, its markers' attributes
 * and content, and what encodingOwned reads may differ; with `changes`, for a
 * score definition, also where its markers stand. The messages call
 * `builtMei` the rebuilt score. Throws on a difference those checks find,
 * when `builtMei` opens such an `<mdiv>` with another or no `<scoreDef>`, or
 * when the result divides into other segments than the base. A fault of the
 * base score is a BaseScoreError: as for spliceSegment, and when it has no
 * segment of `segmentIds`, no `<mdiv>` of `openingMdivs` with a segment, or
 * no opening `<scoreDef>` with an xml:id in one.
 */
export function spliceSegments(
  baseMei: string,
  builtMei: string,
  segmentIds: string[],
  openingMdivs: string[] = [],
  changes = false,
): string {
  const before = scoreSegments(baseMei);
  if (!before.ok) throw new BaseScoreError(before.message);
  const ids = [...new Set(segmentIds)];
  const words = {
    title: ids
      .map((id) => {
        const segment = before.segments.find((s) => s.id === id);
        return segment ? segmentTitle(segment) : segmentName(id);
      })
      .join(", "),
    other: "the rebuilt score",
  };
  const marks = scoreMarks(baseMei);
  assertSpliceIntegrity(marks, marks, { from: 0, to: 0 }, words);
  const contents = {
    base: divisionContents(baseMei),
    other: divisionContents(builtMei),
  };
  const parts = ids.map((segmentId) => {
    const segment = before.segments.find((s) => s.id === segmentId);
    if (!segment)
      throw new BaseScoreError(`The score has no ${segmentName(segmentId)}.`);
    return {
      segment,
      ...segmentParts(
        baseMei,
        builtMei,
        contents,
        segment,
        words.other,
        false,
        changes,
      ),
    };
  });
  const replacements = parts.map(({ base, fork }) => ({
    base,
    text: builtMei.slice(fork.from, fork.to),
  }));
  const built = scoreSegments(builtMei);
  for (const mdiv of new Set(openingMdivs)) {
    const movement = segmentName(mdiv);
    const openingOf = (segments: ScoreSegment[]) => {
      const id = segments.find((s) => s.mdiv === mdiv)?.definitions[0];
      return id?.startsWith(DEF_CHANGE_PREFIX) ? undefined : id;
    };
    if (!before.segments.some((s) => s.mdiv === mdiv))
      throw new BaseScoreError(`The score has no ${movement}.`);
    const id = openingOf(before.segments);
    if (!id)
      throw new BaseScoreError(
        `${movement} of the score does not open with a score definition with an identifier (xml:id).`,
      );
    if (!built.ok || openingOf(built.segments) !== id)
      throw new Error(
        `${movement} of the rebuilt score does not open with the score definition of the score (${id}).`,
      );
    const elementOf = (
      mei: string,
      side: string,
      Fault: new (message: string) => Error,
    ) => {
      const found = [...elementsNamed(mei, "scoreDef", true)].filter(
        (el) => tagAttribute(el.tag, "xml:id") === id,
      );
      if (found.length !== 1)
        throw new Fault(
          found.length
            ? `${capital(side)} holds the opening score definition of ${movement} more than once (${id}).`
            : `The opening score definition of ${movement} is missing from ${side} (${id}).`,
        );
      return found[0];
    };
    const base = elementOf(baseMei, "the score", BaseScoreError);
    const fork = elementOf(builtMei, words.other, Error);
    // An opening inside a segment's content comes with that content.
    if (!parts.some((p) => p.base.from <= base.start && base.end <= p.base.to))
      replacements.push({
        base: { from: base.start, to: base.end },
        text: builtMei.slice(fork.start, fork.end),
      });
  }
  replacements.sort((a, b) => a.base.from - b.base.from);
  let spliced = "";
  let last = 0;
  for (const { base, text } of replacements) {
    spliced += baseMei.slice(last, base.from) + text;
    last = base.to;
  }
  spliced += baseMei.slice(last);
  // The base passed the checks on its own, so a violation is the fork's.
  assertSpliceIntegrity(
    marks,
    scoreMarks(spliced),
    { from: 0, to: spliced.length },
    words,
  );
  for (const { segment, baseMarks, forkMarks } of parts)
    if (placed(forkMarks, changes) !== placed(baseMarks, changes))
      throw new Error(
        `A page break in ${segmentTitle(segment)} stands at another measure in the rebuilt score.`,
      );
  const after = scoreSegments(spliced);
  if (!after.ok)
    throw new Error(
      `The rebuilt score changes the sections of ${words.title}: ${after.message}`,
    );
  if (divided(after.segments, changes) !== divided(before.segments, changes))
    throw new Error(
      "The rebuilt score changes the movements or sections of the score.",
    );
  return spliced;
}
