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

import { tagsIn, xmlUnescape } from "./mei-xml.ts";

/** One larger segment of a score. */
export interface ScoreSegment {
  /** The xml:id of the segment's `<mdiv>` or `<section>`. */
  id: string;
  kind: "mdiv" | "section";
  /** The xml:id of the `<mdiv>` the segment is or lies in; "" without one. */
  mdiv: string;
  /** The element's `@label`; "" without one. */
  label: string;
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
}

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
}

interface MeasureAt {
  id: string;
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
  const read: { id: string; zone: string; page: string }[] = [];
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
      };
      (open.at(-1)?.children ?? roots).push(division);
      if (tag.kind === "start") open.push(division);
    } else if (tag.name === "surface") {
      surface = tag.kind === "start" ? attribute("xml:id") : "";
    } else if (tag.kind === "end") {
      continue;
    } else if (tag.name === "zone") {
      if (surface) surfaceOfZone.set(attribute("xml:id"), surface);
    } else if (tag.name === "pb") {
      const facs = attribute("facs");
      if (facs.startsWith("#")) page = facs.slice(1);
    } else if (tag.name === "measure") {
      read.push({
        id: attribute("xml:id"),
        zone: attribute("facs").replace(/^#/, ""),
        page,
      });
    }
  }
  return {
    roots,
    measures: read.map(({ id, zone, page }) => ({
      id,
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
      message: "An <mdiv> or <section> of the score does not end.",
    };
  const named = (from: number, to: number) => {
    const ids = measures.slice(from, to).map((m) => m.id || "(no id)");
    return `${ids.length === 1 ? "Measure" : "Measures"} ${ids.join(", ")}`;
  };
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
  });
  // The measures up to `read` lie in an <mdiv> read so far.
  let read = 0;
  for (const mdiv of [...leafMdivs(roots), null]) {
    const next = mdiv?.from ?? measures.length;
    if (next > read)
      return {
        ok: false,
        reason: "measures_outside_mdiv",
        message: `${named(read, next)} of the score ${next - read === 1 ? "lies" : "lie"} in no <mdiv> of its own.`,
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
          message: `${named(at, start)} of <mdiv> ${mdiv.id || "(no id)"} ${start - at === 1 ? "lies" : "lie"} outside its sections.`,
        };
      if (!section) break;
      at = section.to;
      segments.push(segment(section, mdiv, section));
    }
  }
  const seen = new Set<string>();
  for (const { id, kind, content } of segments) {
    if (!id || !content)
      return {
        ok: false,
        reason: "segment_without_id",
        message: id
          ? `The <section> that holds the measures of <mdiv> ${id} has no xml:id.`
          : `A <${kind}> that is a segment has no xml:id.`,
      };
    if (seen.has(id))
      return {
        ok: false,
        reason: "duplicate_segment_id",
        message: `Two segments have the xml:id "${id}".`,
      };
    seen.add(id);
  }
  return { ok: true, segments };
}

/**
 * Each `<mdiv>` or `<section>` of `mei` with the xml:id `id`, one inside
 * another included: its name and its content, from just after its start tag
 * to its end tag. A well-formed score has at most one.
 */
export function divisionContents(
  mei: string,
  id: string,
): { name: string; from: number; to: number }[] {
  const contents: { name: string; from: number; to: number }[] = [];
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
    if (closed?.id === id)
      contents.push({ name: closed.name, from: closed.from, to: tag.start });
  }
  return contents.sort((a, b) => a.from - b.from);
}
