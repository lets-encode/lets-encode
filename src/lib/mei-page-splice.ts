// Joining per-page encoding into the shared score. A facsimile campaign splits
// encoding into one task per page (locator `surface-N`); every volunteer edits
// a copy of the whole `sources/score.mei`, but a page task's accepted PR must
// contribute only that page's notation, leaving the other pages as they stand
// in the base file. Pure functions: MEI text in, MEI text out. No DOM,
// filesystem or network access.
//
// A page's extent is delimited by the `<pb/>` markers written at stage C
// (mei-facsimile.ts): the page's `<pb facs="#surface-N"/>` opens it and the
// next page's `<pb/>` (or the close of the score's last `<section>`, on the
// last page) closes it. The join keeps the base file verbatim outside that span and takes
// the fork's span content wholesale, so everything the volunteer wrote inside
// their page — measures, a mid-piece <scoreDef>, added or removed measures —
// lands in the base. The base's own `<pb/>` markers stay authoritative: which
// surface follows the page comes from the base's page order, both spans are
// delimited by the same facs-matched `<pb>` elements, and the result is
// checked afterwards (assertSpliceIntegrity) so a fork that smuggles in a
// page break or a duplicate measure is rejected rather than merged.
//
// A score divided into larger segments (mei-segments.ts) has one task per
// segment (locator `segment-<xml:id>`). Its accepted PR contributes the
// content of the segment's element in the same way (spliceSegment): the
// segment's measures, page breaks and markers of a change of key or meter
// must be the base's, and so must what the setup tasks own (measure numbers,
// pickups, repeat barlines, endings, signs, score definitions). A setup
// task's file, built from the score's model, contributes the content of
// several segments and the opening score definitions of movements in one
// step (spliceSegments).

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
  type ScoreSegment,
} from "./mei-segments.ts";
import {
  BUILT_SIGN_ID,
  CHECKED_STAFF_FIELDS,
  DEF_CHANGE_PREFIX,
  parseScoreDef,
  replaceOpeningScoreDef,
  SIGN_TEXT,
  type MeasureSign,
  type ScoreDefModel,
  type StaffModel,
} from "./mei-facsimile.ts";

/**
 * A page splice failed on a precondition of the base score: the page's
 * `<pb>`, or the next page's, is missing from it, a measure of the page
 * stands outside the page's span in it, or the part of it outside the page
 * already breaks an integrity check (assertSpliceIntegrity).
 */
export class BaseScoreError extends Error {}

/**
 * The `<pb>` tags of `xml` from offset `from`, outside comments, with the
 * surface each names ("surface-N" from facs="#surface-N"), or null when it
 * names none or its attributes cannot be read.
 */
function* pageBreaks(
  xml: string,
  from = 0,
): Generator<{ start: number; end: number; surface: string | null }> {
  for (const tag of tagsIn(xml, from)) {
    if (tag.name !== "pb" || tag.kind === "end") continue;
    const facs = tag.attributes?.get("facs") ?? "";
    yield {
      start: tag.start,
      end: tag.end,
      surface: facs.startsWith("#") ? facs.slice(1) : null,
    };
  }
}

/** The first `<pb>` for `surfaceId` at or after `from`. */
function pbTagAt(
  xml: string,
  surfaceId: string,
  from = 0,
): { start: number; end: number } | null {
  for (const pb of pageBreaks(xml, from))
    if (pb.surface === surfaceId) return pb;
  return null;
}

/**
 * The page's span with its offsets: from `surfaceId`'s `<pb>` to
 * `nextSurfaceId`'s, or — for the last page (`nextSurfaceId` null) — to the
 * close of the score's last `<section>`. Ending at the next surface's own marker
 * rather than at just any `<pb>` keeps a stray page break inside the span,
 * where the integrity checks see it, instead of silently truncating there.
 * A missing `<pb>` throws `Fault`.
 */
function pageSpanAt(
  xml: string,
  surfaceId: string,
  nextSurfaceId: string | null,
  Fault: new (message: string) => Error = Error,
): { from: number; to: number } {
  const pb = pbTagAt(xml, surfaceId);
  if (!pb) throw new Fault(`No page break found for ${surfaceId}.`);
  const from = pb.end;
  if (nextSurfaceId === null) return { from, to: lastSectionClose(xml, from) };
  const next = pbTagAt(xml, nextSurfaceId, from);
  if (!next) throw new Fault(`No page break found for ${nextSurfaceId}.`);
  return { from, to: next.start };
}

// The last page's span runs to the close of the score's last <section>: a
// movement that starts on the page, and a section nested in it, belong to the
// page, while the closing section/score markup after it stays outside.
function lastSectionClose(xml: string, from: number): number {
  let close = -1;
  for (const tag of tagsIn(xml, from))
    if (tag.name === "section" && tag.kind === "end") close = tag.start;
  return close < 0 ? xml.length : close;
}

/**
 * The measures of `mei` whose zone lies on surface `surfaceId` but which stand
 * outside `span`, by xml:id or, without one, by zone.
 */
function pageMeasuresOutside(
  mei: string,
  surfaceId: string,
  span: { from: number; to: number },
): string[] {
  const surface = [...elementsNamed(mei, "surface")].find(
    (el) => /\bxml:id="([^"]*)"/.exec(el.tag)?.[1] === surfaceId,
  );
  if (!surface) return [];
  const zones = new Set(
    [...surface.inner.matchAll(/<zone\b[^>]*?\bxml:id="([^"]*)"/g)].map(
      (m) => m[1],
    ),
  );
  const outside: string[] = [];
  for (const tag of tagsIn(mei)) {
    if (tag.name !== "measure" || tag.kind === "end") continue;
    const zone = (tag.attributes?.get("facs") ?? "").replace(/^#/, "");
    if (zones.has(zone) && (tag.start < span.from || tag.start >= span.to))
      outside.push(tag.attributes?.get("xml:id") ?? zone);
  }
  return outside;
}

/** Every `<pb>` facs target ("surface-N") in `xml`, in document order. */
function pbSurfaces(xml: string): string[] {
  return [...pageBreaks(xml)].flatMap((pb) =>
    pb.surface === null ? [] : [pb.surface],
  );
}

/** How many `<pb>` tags of `xml` name no surface. */
function unplacedPageBreaks(xml: string): number {
  return [...pageBreaks(xml)].filter((pb) => pb.surface === null).length;
}

/**
 * How a segment splice names what it joins in its messages: `title`, the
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
 * Assert the structural invariants a page splice must keep: the result carries
 * exactly the base's `<pb>` markers (one per surface, none smuggled in or
 * lost), and no measure xml:id appears twice document-wide. `forkPart` is the
 * range of the result taken from the fork. Throws a descriptive Error on the
 * first violation, a BaseScoreError when every tag involved lies outside
 * `forkPart`, i.e. the violation is in the base score already; the checks are
 * what turn a fork that would silently corrupt the score into a loud
 * rejection. With `words` (a segment splice) the messages name the segments
 * and pages instead of `locator` and the surfaces.
 */
function assertSpliceIntegrity(
  baseMei: string,
  splicedMei: string,
  locator: string,
  forkPart: { from: number; to: number },
  words?: SegmentWords,
): void {
  const fault = (...offsets: number[]) =>
    offsets.every((at) => at < forkPart.from || at >= forkPart.to)
      ? BaseScoreError
      : Error;
  // The score the checks read, as the segment messages name it.
  const score = !words
    ? ""
    : forkPart.to > forkPart.from
      ? `the score with ${words.title} taken from ${words.other}`
      : "the score";
  const baseSurfaces = new Set(pbSurfaces(baseMei));
  const breaks = new Map<string, number[]>();
  for (const pb of pageBreaks(splicedMei)) {
    if (pb.surface === null) continue;
    breaks.set(pb.surface, [...(breaks.get(pb.surface) ?? []), pb.start]);
  }
  for (const [surface, starts] of breaks) {
    if (!baseSurfaces.has(surface)) {
      throw new Error(
        words
          ? `${capital(words.other)} adds a page break to ${words.title} for ${pageName(surface)}, which is not a page of the score.`
          : `Splicing ${locator} introduced a page break for ${surface} the base score does not have.`,
      );
    }
    if (starts.length > 1) {
      throw new (fault(...starts))(
        words
          ? `${capital(score)} holds ${starts.length} page breaks for ${pageName(surface)}.`
          : `${starts.length} page breaks for ${surface} after splicing ${locator}.`,
      );
    }
  }
  for (const surface of baseSurfaces) {
    if (!breaks.has(surface)) {
      throw new Error(
        words
          ? `The page break for ${pageName(surface)} is missing from ${score}.`
          : `The page break for ${surface} is missing after splicing ${locator}.`,
      );
    }
  }

  if (unplacedPageBreaks(splicedMei) > unplacedPageBreaks(baseMei)) {
    throw new Error(
      words
        ? `${capital(words.other)} adds a page break to ${words.title} that names no page.`
        : `Splicing ${locator} introduced a page break that names no surface.`,
    );
  }

  const measureIds = new Map<string, number>();
  for (const tag of tagsIn(splicedMei)) {
    if (tag.name !== "measure" || tag.kind === "end") continue;
    if (tag.attributes === null) {
      throw new (fault(tag.start))(
        words
          ? `A measure of ${score} cannot be read.`
          : `A measure's attributes cannot be read after splicing ${locator}.`,
      );
    }
    const id = tag.attributes.get("xml:id");
    if (id === undefined) continue;
    const first = measureIds.get(id);
    if (first !== undefined) {
      throw new (fault(first, tag.start))(
        words
          ? `Two measures of ${score} have the same identifier (${id}).`
          : `Duplicate measure xml:id "${id}" after splicing ${locator}.`,
      );
    }
    measureIds.set(id, tag.start);
  }
}

/**
 * The offsets of `locator`'s page (`surface-N`) in `mei`: from just after its
 * `<pb>` to the next page's, or to the close of the enclosing element on the
 * last page. Null if the page has no `<pb>`.
 */
export function pageSpan(
  mei: string,
  locator: string,
): { from: number; to: number } | null {
  const surfaces = pbSurfaces(mei);
  const at = surfaces.indexOf(locator);
  if (at === -1) return null;
  return pageSpanAt(mei, locator, surfaces[at + 1] ?? null);
}

/**
 * The xml:id of the element to select when opening `locator`'s page
 * (`surface-N`): its first note, or its first measure if it has no note with an
 * xml:id. Null if the page has no `<pb>` or neither element.
 */
export function firstElementOfPage(
  mei: string,
  locator: string,
): string | null {
  const span = pageSpan(mei, locator);
  if (!span) return null;
  const { from, to } = span;
  const tags = [...tagsIn(mei.slice(from, to))];
  for (const name of ["note", "measure"]) {
    const id = tags
      .find(
        (tag) =>
          tag.name === name &&
          tag.kind !== "end" &&
          tag.attributes?.has("xml:id"),
      )
      ?.attributes?.get("xml:id");
    if (id !== undefined) return id;
  }
  return null;
}

/**
 * Splice the fork's encoding of one page into the base score. `locator` is the
 * page's `surface-N` id; the base's span for that page is replaced by the
 * fork's span content wholesale, and everything outside it is preserved from
 * the base, so per-page tasks cannot touch each other's pages. Throws if either side is missing the page break or
 * the result fails the integrity checks (assertSpliceIntegrity); a failure on
 * the base score is a BaseScoreError.
 */
export function splicePage(
  baseMei: string,
  forkMei: string,
  locator: string,
): string {
  // Which surface follows the page is the base's to say.
  const surfaces = pbSurfaces(baseMei);
  const at = surfaces.indexOf(locator);
  const nextSurface = at === -1 ? null : (surfaces[at + 1] ?? null);
  const base = pageSpanAt(baseMei, locator, nextSurface, BaseScoreError);
  const fork = pageSpanAt(forkMei, locator, nextSurface);
  // A measure drawn on the page outside its span would keep the base's
  // content, or lose the fork's.
  for (const [side, mei, span, Fault] of [
    ["base score", baseMei, base, BaseScoreError],
    ["submitted score", forkMei, fork, Error],
  ] as const) {
    const missed = pageMeasuresOutside(mei, locator, span);
    if (missed.length)
      throw new Fault(
        `Measure ${missed[0]} of ${locator} lies outside the page in the ${side}.`,
      );
  }
  const spliced =
    baseMei.slice(0, base.from) +
    forkMei.slice(fork.from, fork.to) +
    baseMei.slice(base.to);
  assertSpliceIntegrity(baseMei, spliced, locator, {
    from: base.from,
    to: base.from + fork.to - fork.from,
  });
  return spliced;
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
  const found = divisionContents(mei, content);
  return found.length === 1 ? { from: found[0].from, to: found[0].to } : null;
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

/** The marks as their places are compared: without the measures' numbers. */
const placed = (marks: SegmentMark[]): string =>
  JSON.stringify(marks.map(({ n: _n, ...mark }) => mark));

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
 * and in `otherMei`, with their marks (segmentMarks), after the checks that
 * the other score holds the segment's element under the same name, and the
 * base's measures (same xml:ids in the same order with the same `@facs`)
 * and markers (same xml:ids at the same measures, with the same element as
 * markerElement compares it where `strict`). With `strict` (an encoding),
 * also what encodingOwned reads must be the base's, but for a change of
 * `@left` or `@right` that involves no repeat barline. The messages name
 * the segment by its label or name and the other score as `other`. A fault
 * of the base is a BaseScoreError.
 */
function segmentParts(
  baseMei: string,
  otherMei: string,
  segment: ScoreSegment,
  other: string,
  strict: boolean,
): {
  base: { from: number; to: number };
  fork: { from: number; to: number };
  baseMarks: SegmentMark[];
  forkMarks: SegmentMark[];
} {
  const title = segmentTitle(segment);
  const contentOf = (
    mei: string,
    side: string,
    Fault: new (message: string) => Error,
  ) => {
    const found = divisionContents(mei, segment.content);
    if (found.length !== 1)
      throw new Fault(
        found.length
          ? `${capital(side)} holds ${title} more than once (${segment.content}).`
          : `${title} is missing from ${side} (${segment.content}).`,
      );
    return found[0];
  };
  const base = contentOf(baseMei, "the score", BaseScoreError);
  const fork = contentOf(otherMei, other, Error);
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
  const baseMarkers = markersOf(baseMarks);
  const forkMarkers = markersOf(forkMarks);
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
        `${capital(other)} changes the key or time signature ${at(marker)} of ${title}; it is set in the score definition task.`,
      );
  }
  const extra = forkMarkers.find(
    (f) => !baseMarkers.some((m) => m.id === f.id),
  );
  if (extra)
    throw new Error(
      `${capital(other)} adds a change of key or time signature to ${title}; changes are set in the segmentation.`,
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
          `${capital(other)} changes the number of ${name} in ${title}; measure numbers are set in the measure correction.`,
        );
      if (after.pickup !== before.pickup)
        throw new Error(
          `${capital(other)} changes whether ${name} in ${title} is a pickup; pickups are set in the measure correction.`,
        );
      const repeats = (a: string, b: string) =>
        a !== b && (isRepeatBar(a) || isRepeatBar(b));
      if (
        repeats(before.left, after.left) ||
        repeats(before.right, after.right)
      )
        throw new Error(
          `${capital(other)} changes the repeat barlines of ${name} in ${title}; repeats are set in the repeats and endings task.`,
        );
    });
    if (JSON.stringify(is.endings) !== JSON.stringify(was.endings))
      throw new Error(
        `${capital(other)} adds, removes or changes an ending in ${title}; endings are set in the repeats and endings task.`,
      );
    for (const [id, sign] of was.signs)
      if (
        is.signs.get(id)?.element !== sign.element ||
        is.signs.get(id)?.measure.id !== sign.measure.id
      )
        throw new Error(
          `${capital(other)} removes or changes the sign ${signName(sign.element)} of ${measureName(sign.measure)} in ${title}; signs are set in the repeats and endings task.`,
        );
    if (JSON.stringify(is.scoreDefs) !== JSON.stringify(was.scoreDefs))
      throw new Error(
        `${capital(other)} adds or changes a score definition in ${title}; keys, time signatures and staves are set in the score definition tasks.`,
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
 * pickups, repeat barlines, endings, the signs the builder wrote, a score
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
  assertSpliceIntegrity(baseMei, baseMei, "", { from: 0, to: 0 }, words);
  if (!segment)
    throw new BaseScoreError(`The score has no ${segmentName(segmentId)}.`);
  const { base, fork, baseMarks, forkMarks } = segmentParts(
    baseMei,
    forkMei,
    segment,
    words.other,
    true,
  );
  const spliced =
    baseMei.slice(0, base.from) +
    forkMei.slice(fork.from, fork.to) +
    baseMei.slice(base.to);
  assertSpliceIntegrity(
    baseMei,
    spliced,
    "",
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
 * and content, and what encodingOwned reads may differ. The messages call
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
  assertSpliceIntegrity(baseMei, baseMei, "", { from: 0, to: 0 }, words);
  const parts = ids.map((segmentId) => {
    const segment = before.segments.find((s) => s.id === segmentId);
    if (!segment)
      throw new BaseScoreError(`The score has no ${segmentName(segmentId)}.`);
    return {
      segment,
      ...segmentParts(baseMei, builtMei, segment, words.other, false),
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
    baseMei,
    spliced,
    "",
    { from: 0, to: spliced.length },
    words,
  );
  for (const { segment, baseMarks, forkMarks } of parts)
    if (placed(forkMarks) !== placed(baseMarks))
      throw new Error(
        `A page break in ${segmentTitle(segment)} stands at another measure in the rebuilt score.`,
      );
  const after = scoreSegments(spliced);
  if (!after.ok)
    throw new Error(
      `The rebuilt score changes the sections of ${words.title}: ${after.message}`,
    );
  if (JSON.stringify(after.segments) !== JSON.stringify(before.segments))
    throw new Error(
      "The rebuilt score changes the movements or sections of the score.",
    );
  return spliced;
}

/**
 * A staff without the fields a check of the opening score definition may
 * change: CHECKED_STAFF_FIELDS and its layers' transpositions.
 */
function unchecked(staff: StaffModel): Partial<StaffModel> {
  const rest: Partial<StaffModel> = { ...staff };
  for (const field of CHECKED_STAFF_FIELDS) delete rest[field];
  if (staff.layers)
    rest.layers = staff.layers.map(
      ({ transDiat: _d, transSemi: _s, ...layer }) => layer,
    );
  return rest;
}

/** A staff's layer transpositions, comparable as text. */
const layerTranspositions = (staff: StaffModel): string =>
  (staff.layers ?? [])
    .map((l) => `${l.transDiat ?? 0},${l.transSemi ?? 0}`)
    .join(" ");

/**
 * Why the fork's opening score definition may not replace the base's, or
 * null when it may: the two differ at most in the staves' clefs, own key
 * signatures and transpositions (CHECKED_STAFF_FIELDS), their layers'
 * transpositions, the key and the meter. Staves, their ids, names and
 * layers, and the groups stay.
 */
export function openingScoreDefChange(
  base: ScoreDefModel,
  fork: ScoreDefModel,
): string | null {
  if (fork.staves.length !== base.staves.length)
    return `the score has ${base.staves.length} staves, the submission ${fork.staves.length}`;
  const changed = base.staves.findIndex(
    (staff, i) =>
      JSON.stringify(unchecked(staff)) !==
      JSON.stringify(unchecked(fork.staves[i])),
  );
  if (changed >= 0)
    return `staff ${changed + 1} changes more than its clef, key signature or transposition`;
  if (JSON.stringify(base.groups) !== JSON.stringify(fork.groups))
    return "the staff groups change";
  return null;
}

/**
 * The base score with the fork's opening score definition, which may change
 * only what openingScoreDefChange allows; a movement's copy of it follows
 * (replaceOpeningScoreDef). Unchanged, the base is returned as it is. Throws
 * with the reason for any other change.
 */
export function spliceOpeningScoreDef(
  baseMei: string,
  forkMei: string,
): string {
  const base = parseScoreDef(baseMei);
  const fork = parseScoreDef(forkMei);
  const reason = openingScoreDefChange(base, fork);
  if (reason)
    throw new Error(
      `The score definition may change only in clefs, key signatures, meter and transpositions: ${reason}.`,
    );
  const same =
    base.keysig === fork.keysig &&
    base.meterCount === fork.meterCount &&
    base.meterUnit === fork.meterUnit &&
    base.meterSym === fork.meterSym &&
    base.staves.every(
      (staff, i) =>
        CHECKED_STAFF_FIELDS.every(
          (field) => staff[field] === fork.staves[i][field],
        ) && layerTranspositions(staff) === layerTranspositions(fork.staves[i]),
    );
  if (same) return baseMei;
  const replaced = replaceOpeningScoreDef(baseMei, {
    ...base,
    keysig: fork.keysig,
    meterCount: fork.meterCount,
    meterUnit: fork.meterUnit,
    meterSym: fork.meterSym,
    staves: base.staves.map((staff, i) => {
      const checked: Record<string, unknown> = { ...staff };
      for (const field of CHECKED_STAFF_FIELDS) {
        const value = fork.staves[i][field];
        if (value === undefined) delete checked[field];
        else checked[field] = value;
      }
      if (staff.layers)
        checked.layers = staff.layers.map(
          ({ transDiat: _d, transSemi: _s, ...layer }, k) => {
            const from = fork.staves[i].layers?.[k];
            return from?.transDiat || from?.transSemi
              ? {
                  ...layer,
                  transDiat: from.transDiat ?? 0,
                  transSemi: from.transSemi ?? 0,
                }
              : layer;
          },
        );
      return checked as unknown as StaffModel;
    }),
  });
  return withOpeningIds(replaced, baseMei);
}

/**
 * `mei` with the xml:ids of `from`'s opening `<scoreDef>` on the elements of
 * its own opening `<scoreDef>` that have none, paired in document order. The
 * model keeps only the staves' and groups' ids; the score definition, its
 * root group, labels, instrument and layer definitions get theirs here.
 * Unchanged where the two blocks do not hold the same elements in the same
 * order.
 */
function withOpeningIds(mei: string, from: string): string {
  const opening = (xml: string) => {
    const block = elementsNamed(xml, "scoreDef", true).next().value;
    if (!block) return null;
    const tags = [...tagsIn(xml.slice(block.start, block.end))].filter(
      (tag) => tag.kind !== "end",
    );
    return { start: block.start, end: block.end, tags };
  };
  const target = opening(mei);
  const source = opening(from);
  if (
    !target ||
    !source ||
    target.tags.length !== source.tags.length ||
    target.tags.some((tag, i) => tag.name !== source.tags[i].name)
  )
    return mei;
  let block = mei.slice(target.start, target.end);
  for (let i = target.tags.length - 1; i >= 0; i--) {
    const tag = target.tags[i];
    const id = source.tags[i].attributes?.get("xml:id");
    if (!id || tag.attributes?.has("xml:id")) continue;
    const at = tag.start + 1 + tag.name.length;
    block = `${block.slice(0, at)} xml:id="${id}"${block.slice(at)}`;
  }
  return mei.slice(0, target.start) + block + mei.slice(target.end);
}
