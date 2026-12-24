// The larger segments of a score: the parts of a piece that each become one
// encoding task. Pure functions: MEI text in, plain objects out. No DOM,
// filesystem or network access.
//
// The rule, per `<mdiv>` that holds no further `<mdiv>`, in document order:
//
//   1. The sections of an `<mdiv>` are the `<section>` elements in it that
//      lie in no other `<section>` and hold a measure.
//   2. A `<section>` that is the only one at its level and holds every
//      measure of the `<mdiv>` does not divide it: the sections of the
//      `<mdiv>` are then looked for inside that section, by this same step.
//      buildFacsimileMei writes every `<mdiv>` with one such `<section>`.
//   3. An `<mdiv>` left without sections is one segment, named by the
//      `<mdiv>`'s xml:id.
//   4. Otherwise each section is one segment, named by its own xml:id, and
//      every measure of the `<mdiv>` must lie in one of them: a measure
//      beside the sections is an error, not a segment.
//
// Sections nested in a segment belong to it. An `<mdiv>` without a measure
// is no segment. The content of `<parts>` is not read. A measure in no
// `<mdiv>`, or in an `<mdiv>` beside the `<mdiv>` elements it holds, is an
// error.
//
// The score definitions that start in a segment are, for the first segment
// of an `<mdiv>`, its opening `<scoreDef>` (the first `<scoreDef>` in the
// `<mdiv>` before any measure whose xml:id does not start with
// "scoredef-change-"), and the `<scoreDef>` elements in the segment whose
// xml:id does.

import { tagsIn, xmlUnescape } from "./mei-xml.ts";

/**
 * A segment's name from its xml:id as the score builder writes it: `mdiv-K`
 * is "Movement K", `section-K-J` "Movement K · Section J"; any other id as
 * it is.
 */
export function segmentName(id: string): string {
  const mdiv = /^mdiv-(\d+)$/.exec(id);
  if (mdiv) return `Movement ${mdiv[1]}`;
  const section = /^section-(\d+)-(\d+)$/.exec(id);
  if (section) return `Movement ${section[1]} · Section ${section[2]}`;
  return id;
}

/** A segment as messages name it: by its label, else by segmentName, with the
    label of its movement in place of the movement's number. */
export const segmentTitle = (segment: {
  id: string;
  label: string;
  movement: string;
}): string =>
  segment.label ||
  (segment.movement
    ? segmentName(segment.id).replace(/^Movement \d+/, () => segment.movement)
    : segmentName(segment.id));

/** One larger segment of a score. */
export interface ScoreSegment {
  /** The xml:id of the segment's `<mdiv>` or `<section>`. */
  id: string;
  kind: "mdiv" | "section";
  /** The xml:id of the `<mdiv>` the segment is or lies in; "" without one. */
  mdiv: string;
  /** The element's `@label`; "" without one. */
  label: string;
  /** The `@label` of the `<mdiv>` a section lies in; "" without one, and for
      an `<mdiv>`. */
  movement: string;
  /** The element's `@n`; "" without one. */
  n: string;
  /** How many measures the segment holds. */
  measures: number;
  /**
   * The xml:ids of the surfaces the segment's measures lie on, in the order
   * the measures reach them: a measure's surface is that of the zone its
   * `@facs` names, or without one that of the last `<pb facs>` before it.
   */
  surfaces: string[];
  /**
   * The xml:id of the element whose content is the segment's notation: the
   * segment's own `<section>`, or for an `<mdiv>` the innermost `<section>`
   * that holds all its measures (rule 2), or the `<mdiv>` itself when it has
   * no `<section>`.
   */
  content: string;
  /**
   * The xml:ids of the score definitions that start in the segment, in
   * document order; "" for an opening `<scoreDef>` without one.
   */
  definitions: string[];
}

/** The xml:id prefix of a `<scoreDef>` that marks a change of key or meter. */
const DEF_CHANGE_PREFIX = "scoredef-change-";

export type SegmentsResult =
  | { ok: true; segments: ScoreSegment[] }
  | {
      ok: false;
      reason:
        | "not_well_formed"
        | "measures_outside_mdiv"
        | "measures_outside_sections"
        | "segment_without_id"
        | "duplicate_segment_id";
      message: string;
    };

/** An `<mdiv>` or `<section>` with the range of measures it holds. */
interface Division {
  name: "mdiv" | "section";
  id: string;
  label: string;
  n: string;
  /** Indexes into the score's measures: from, and up to but excluding, to. */
  from: number;
  to: number;
  children: Division[];
  /** An `<mdiv>`'s opening `<scoreDef>` xml:id; null without one. */
  opening: string | null;
  /** The xml:ids of the change markers the element holds. */
  markers: string[];
}

interface MeasureAt {
  id: string;
  /** The measure's `@n`; "" without one. */
  n: string;
  surface: string;
}

/**
 * The outermost `<mdiv>` and `<section>` elements of `mei` with all they
 * hold, and its measures. `complete` is false when an `<mdiv>` or
 * `<section>` does not end.
 */
function divisions(mei: string): {
  roots: Division[];
  measures: MeasureAt[];
  complete: boolean;
} {
  const roots: Division[] = [];
  const open: Division[] = [];
  // Each measure with the zone it names and the page break before it; its
  // surface is settled once every zone is read.
  const read: { id: string; n: string; zone: string; page: string }[] = [];
  const surfaceOfZone = new Map<string, string>();
  let surface = "";
  let page = "";
  let parts = 0;
  for (const tag of tagsIn(mei)) {
    if (tag.name === "parts") {
      if (tag.kind === "start") parts++;
      else if (tag.kind === "end" && parts > 0) parts--;
      continue;
    }
    if (parts > 0) continue;
    const attribute = (name: string) =>
      xmlUnescape(tag.attributes?.get(name) ?? "");
    if (tag.name === "mdiv" || tag.name === "section") {
      if (tag.kind === "end") {
        const closed = open.pop();
        if (closed) closed.to = read.length;
        continue;
      }
      const division: Division = {
        name: tag.name,
        id: attribute("xml:id"),
        label: attribute("label"),
        n: attribute("n"),
        from: read.length,
        to: read.length,
        children: [],
        opening: null,
        markers: [],
      };
      (open.at(-1)?.children ?? roots).push(division);
      if (tag.kind === "start") open.push(division);
    } else if (tag.name === "surface") {
      surface = tag.kind === "start" ? attribute("xml:id") : "";
    } else if (tag.kind === "end") {
      continue;
    } else if (tag.name === "scoreDef") {
      const id = attribute("xml:id");
      if (id.startsWith(DEF_CHANGE_PREFIX)) {
        for (const division of open) division.markers.push(id);
        continue;
      }
      const mdiv = [...open].reverse().find((d) => d.name === "mdiv");
      if (mdiv && mdiv.opening === null && mdiv.from === read.length)
        mdiv.opening = id;
    } else if (tag.name === "zone") {
      if (surface) surfaceOfZone.set(attribute("xml:id"), surface);
    } else if (tag.name === "pb") {
      const facs = attribute("facs");
      if (facs.startsWith("#")) page = facs.slice(1);
    } else if (tag.name === "measure") {
      read.push({
        id: attribute("xml:id"),
        n: attribute("n"),
        zone: attribute("facs").replace(/^#/, ""),
        page,
      });
    }
  }
  return {
    roots,
    measures: read.map(({ id, n, zone, page }) => ({
      id,
      n,
      surface: surfaceOfZone.get(zone) ?? page,
    })),
    complete: open.length === 0,
  };
}

/** The `<mdiv>` elements under `divisions` that hold no further `<mdiv>`. */
function leafMdivs(all: Division[]): Division[] {
  return all.flatMap((division) => {
    const inner = leafMdivs(division.children);
    return inner.length || division.name !== "mdiv" ? inner : [division];
  });
}

/**
 * The larger segments of `mei` in document order, by the rule at the top of
 * this file. Not ok, with a reason and a message that names the place: when
 * an `<mdiv>` or `<section>` does not end; when a measure lies in no
 * `<mdiv>` without a further `<mdiv>`; when an `<mdiv>` with sections holds
 * a measure outside them; when a segment's element, or the element that
 * holds its notation, has no xml:id; or when two segments share one.
 */
export function scoreSegments(mei: string): SegmentsResult {
  const { roots, measures, complete } = divisions(mei);
  if (!complete)
    return {
      ok: false,
      reason: "not_well_formed",
      message: "A movement or section of the score does not end.",
    };
  // Measures by their numbers, by their xml:ids where they have none.
  const named = (from: number, to: number) => {
    const names = measures
      .slice(from, to)
      .map((m) => m.n || `without a number${m.id ? ` (${m.id})` : ""}`);
    return `${names.length === 1 ? "Measure" : "Measures"} ${names.join(", ")}`;
  };
  // A movement by its label, else by its xml:id (segmentName).
  const movementName = (mdiv: Division) =>
    mdiv.label || (mdiv.id ? segmentName(mdiv.id) : "a movement");
  const segments: ScoreSegment[] = [];
  const segment = (
    division: Division,
    mdiv: Division,
    content: Division,
  ): ScoreSegment => ({
    id: division.id,
    kind: division.name,
    mdiv: mdiv.id,
    label: division.label,
    movement: division === mdiv ? "" : mdiv.label,
    n: division.n,
    measures: division.to - division.from,
    surfaces: [
      ...new Set(
        measures
          .slice(division.from, division.to)
          .map((measure) => measure.surface)
          .filter(Boolean),
      ),
    ],
    content: content.id,
    definitions: [
      ...(division.from === mdiv.from && mdiv.opening !== null
        ? [mdiv.opening]
        : []),
      ...division.markers,
    ],
  });
  // The measures up to `read` lie in an <mdiv> read so far.
  let read = 0;
  for (const mdiv of [...leafMdivs(roots), null]) {
    const next = mdiv?.from ?? measures.length;
    if (next > read)
      return {
        ok: false,
        reason: "measures_outside_mdiv",
        message: `${named(read, next)} of the score ${next - read === 1 ? "lies" : "lie"} in no movement.`,
      };
    if (!mdiv) break;
    read = mdiv.to;
    if (mdiv.to === mdiv.from) continue;
    // Rule 2: step into a section that alone holds every measure.
    const sectionsOf = (division: Division) =>
      division.children.filter((d) => d.name === "section" && d.to > d.from);
    let within = mdiv;
    let sections = sectionsOf(within);
    while (
      sections.length === 1 &&
      sections[0].from === mdiv.from &&
      sections[0].to === mdiv.to
    ) {
      within = sections[0];
      sections = sectionsOf(within);
    }
    if (sections.length === 0) {
      segments.push(segment(mdiv, mdiv, within));
      continue;
    }
    let at = mdiv.from;
    for (const section of [...sections, null]) {
      const start = section?.from ?? mdiv.to;
      if (start > at)
        return {
          ok: false,
          reason: "measures_outside_sections",
          message: `${named(at, start)} of ${movementName(mdiv)} ${start - at === 1 ? "lies" : "lie"} outside its sections.`,
        };
      if (!section) break;
      at = section.to;
      segments.push(segment(section, mdiv, section));
    }
  }
  const seen = new Set<string>();
  for (const segment of segments) {
    const { id, kind, content } = segment;
    if (!id || !content)
      return {
        ok: false,
        reason: "segment_without_id",
        message: id
          ? `The section that holds the measures of ${segmentTitle(segment)} has no identifier (xml:id).`
          : `A ${kind === "mdiv" ? "movement" : "section"} of the score has no identifier (xml:id).`,
      };
    if (seen.has(id))
      return {
        ok: false,
        reason: "duplicate_segment_id",
        message: `Two movements or sections of the score have the same identifier (${id}).`,
      };
    seen.add(id);
  }
  return { ok: true, segments };
}

/** A segment with the ordinals of its measures among the score's: from, and up to but excluding, to. */
export type SegmentRange = ScoreSegment & { from: number; to: number };

/**
 * The segments of `mei` (scoreSegments) with the ordinals of their
 * measures, which follow from the order of the segments and their numbers
 * of measures. Not ok, with a message, when the score cannot be divided
 * into segments or its segments do not hold `total` measures.
 */
export function segmentRanges(
  mei: string,
  total: number,
): { ok: true; segments: SegmentRange[] } | { ok: false; message: string } {
  const read = scoreSegments(mei);
  if (!read.ok) return read;
  let at = 0;
  const segments = read.segments.map((segment) => ({
    ...segment,
    from: at,
    to: (at += segment.measures),
  }));
  if (at !== total)
    return {
      ok: false,
      message: `The segments of the score hold ${at} measures, its measure boxes ${total}.`,
    };
  return { ok: true, segments };
}

/** An `<mdiv>` or `<section>` by its name and its content, from just after its
    start tag to its end tag. */
export interface DivisionContent {
  name: string;
  from: number;
  to: number;
}

/**
 * The `<mdiv>` and `<section>` elements of `mei` by their xml:ids. A
 * well-formed score has one for each.
 */
export function divisionContents(mei: string): Map<string, DivisionContent[]> {
  const contents = new Map<string, DivisionContent[]>();
  const open: { name: string; id: string; from: number }[] = [];
  for (const tag of tagsIn(mei)) {
    if ((tag.name !== "mdiv" && tag.name !== "section") || tag.kind === "empty")
      continue;
    if (tag.kind === "start") {
      open.push({
        name: tag.name,
        id: xmlUnescape(tag.attributes?.get("xml:id") ?? ""),
        from: tag.end,
      });
      continue;
    }
    const closed = open.pop();
    if (!closed) continue;
    const content = { name: closed.name, from: closed.from, to: tag.start };
    const same = contents.get(closed.id);
    if (same) same.push(content);
    else contents.set(closed.id, [content]);
  }
  return contents;
}
