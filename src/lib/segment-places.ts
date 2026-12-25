// Where the larger segments of a score (mei-segments.ts) lie: the pages
// their measures are on, those measures, and the element mei-friend selects
// when a segment's encoding task opens. Pure functions: MEI text in, plain
// values out. No DOM, filesystem or network access.

import { boundingBox } from "./box-geometry.ts";
import { segmentSpan } from "./mei-page-splice.ts";
import { scoreSegments } from "./mei-segments.ts";
import { tagsIn, xmlUnescape } from "./mei-xml.ts";
import type { MeasureBox } from "./mei-facsimile.ts";

/** One page a segment's measures lie on. */
export interface SegmentPage {
  /**
   * The page's number in the piece, 1-based: the position of its
   * `<surface>` among the surfaces that hold a `<graphic>`, as the score
   * viewer counts its facsimile pages.
   */
  page: number;
  /** The xml:ids of the segment's measures on the page, in score order. */
  measures: string[];
  /** The box around those measures' zones; null when none has a zone. */
  box: MeasureBox | null;
}

/** Where one larger segment lies. */
export interface SegmentPlace {
  /** How many measures the segment holds. */
  measures: number;
  /** The pages its measures lie on, in page order. */
  pages: SegmentPage[];
}

interface MeasureAt {
  id: string;
  /** Offset of the measure's start tag. */
  at: number;
  /** The xml:id of the surface the measure lies on; "" when not known. */
  surface: string;
  box: MeasureBox | null;
}

/**
 * The measures of `mei` with their surfaces and zone boxes, the page number
 * of each surface that holds a `<graphic>`, and the content offsets of each
 * `<mdiv>` and `<section>` by xml:id (null for an xml:id that two share). A
 * measure lies on the surface of the zone its `@facs` names, or without one
 * on that of the last `<pb facs>` before it.
 */
function readScore(mei: string) {
  const zones = new Map<string, { surface: string; box: MeasureBox }>();
  const pageOf = new Map<string, number>();
  const contents = new Map<string, { from: number; to: number } | null>();
  const open: { id: string; from: number }[] = [];
  const read: { id: string; at: number; zone: string; page: string }[] = [];
  let surface = "";
  let page = "";
  for (const tag of tagsIn(mei)) {
    const attribute = (name: string) =>
      xmlUnescape(tag.attributes?.get(name) ?? "");
    if (tag.name === "mdiv" || tag.name === "section") {
      if (tag.kind === "start")
        open.push({ id: attribute("xml:id"), from: tag.end });
      else if (tag.kind === "end") {
        const closed = open.pop();
        if (closed?.id)
          contents.set(
            closed.id,
            contents.has(closed.id)
              ? null
              : { from: closed.from, to: tag.start },
          );
      }
    } else if (tag.name === "surface") {
      surface = tag.kind === "start" ? attribute("xml:id") : "";
    } else if (tag.kind === "end") {
      continue;
    } else if (tag.name === "graphic") {
      if (surface && !pageOf.has(surface)) pageOf.set(surface, pageOf.size + 1);
    } else if (tag.name === "zone") {
      const box = ["ulx", "uly", "lrx", "lry"].map((name) =>
        Number(attribute(name)),
      );
      if (surface && box.every((n) => Number.isFinite(n)))
        zones.set(attribute("xml:id"), {
          surface,
          box: { ulx: box[0], uly: box[1], lrx: box[2], lry: box[3] },
        });
    } else if (tag.name === "pb") {
      const facs = attribute("facs");
      if (facs.startsWith("#")) page = facs.slice(1);
    } else if (tag.name === "measure") {
      read.push({
        id: attribute("xml:id"),
        at: tag.start,
        zone: attribute("facs").replace(/^#/, ""),
        page,
      });
    }
  }
  const measures: MeasureAt[] = read.map(({ id, at, zone, page }) => {
    const found = zones.get(zone);
    return {
      id,
      at,
      surface: found?.surface ?? page,
      box: found?.box ?? null,
    };
  });
  return { measures, pageOf, contents };
}

/**
 * Where each larger segment of `mei` lies, by its xml:id, and each movement
 * divided into several. Empty when the score's segments cannot be read. A segment whose notation element cannot
 * be found once is left out; a measure whose surface is not a page counts
 * among the measures but lies on no page.
 */
export function segmentPlaces(mei: string): Record<string, SegmentPlace> {
  const segments = scoreSegments(mei);
  if (!segments.ok) return {};
  const { measures, pageOf, contents } = readScore(mei);
  const places: Record<string, SegmentPlace> = {};
  const sections = segments.segments.filter((s) => s.kind === "section");
  const divided = [...new Set(sections.map((s) => s.mdiv))].map((id) => ({
    id,
    content: id,
    measures: sections
      .filter((s) => s.mdiv === id)
      .reduce((n, s) => n + s.measures, 0),
  }));
  for (const segment of [...segments.segments, ...divided]) {
    const span = contents.get(segment.content);
    if (!span) continue;
    const pages = new Map<number, MeasureAt[]>();
    for (const measure of measures) {
      if (measure.at < span.from || measure.at >= span.to) continue;
      const page = pageOf.get(measure.surface);
      if (page === undefined) continue;
      const on = pages.get(page);
      if (on) on.push(measure);
      else pages.set(page, [measure]);
    }
    places[segment.id] = {
      measures: segment.measures,
      pages: [...pages]
        .sort(([a], [b]) => a - b)
        .map(([page, on]) => {
          const boxes = on.flatMap((m) => m.box ?? []);
          return {
            page,
            measures: on.map((m) => m.id),
            box: boxes.length ? boundingBox(boxes) : null,
          };
        }),
    };
  }
  return places;
}

/** Where the larger segment `segmentId` of `mei` lies; null when unknown. */
export const segmentPlace = (
  mei: string,
  segmentId: string,
): SegmentPlace | null => segmentPlaces(mei)[segmentId] ?? null;

/**
 * The xml:id of the element to select when opening the encoding task of the
 * larger segment `segmentId`: its first note, or its first measure if it has
 * no note with an xml:id. Null when the segment is unknown or has neither.
 */
export function firstElementOfSegment(
  mei: string,
  segmentId: string,
): string | null {
  const span = segmentSpan(mei, segmentId);
  if (!span) return null;
  const tags = [...tagsIn(mei.slice(span.from, span.to))];
  for (const name of ["note", "measure"]) {
    const id = tags
      .find(
        (tag) =>
          tag.name === name &&
          tag.kind !== "end" &&
          tag.attributes?.has("xml:id"),
      )
      ?.attributes?.get("xml:id");
    if (id !== undefined) return xmlUnescape(id);
  }
  return null;
}

/**
 * The pages (0-based) a review still has to show: those of the segment, or all
 * `total` pages without one, less those `shown`. A page the viewer does not
 * have is left out.
 */
export function pagesToShow(
  place: SegmentPlace | null,
  total: number,
  shown: number[],
): number[] {
  const pages = place?.pages.length
    ? place.pages.map((p) => p.page - 1)
    : Array.from({ length: total }, (_, p) => p);
  return pages.filter((p) => p < total && !shown.includes(p));
}

/** The pages of a place as a range: "3" or "3–5"; "" without pages. */
const pageRange = (place: SegmentPlace): string => {
  const first = place.pages[0]?.page;
  const last = place.pages.at(-1)?.page;
  if (first === undefined || last === undefined) return "";
  return first === last ? String(first) : `${first}–${last}`;
};

/** A segment's pages as a scope label: "p. 3" or "p. 3–5"; "" without pages. */
export function segmentPagesLabel(place: SegmentPlace): string {
  const range = pageRange(place);
  return range && `p. ${range}`;
}

/** A segment task's size: "35 measures · pages 3–5", "1 measure · page 3". */
export function segmentSize(place: SegmentPlace): string {
  const measures = `${place.measures} ${place.measures === 1 ? "measure" : "measures"}`;
  const range = pageRange(place);
  if (!range) return measures;
  return `${measures} · ${place.pages.length === 1 ? "page" : "pages"} ${range}`;
}
