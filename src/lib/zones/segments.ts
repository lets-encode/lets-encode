// The larger segments of the edit pages, as the segmentation's outline
// lists them: per movement its sections, per segment its measures, pages
// and systems, and the largest. A movement without sections is one segment;
// in a movement with sections each section is one, the measures from the
// movement's start to its first section mark being its first section. This
// is the rule scoreSegments (mei-segments.ts) reads the built file by, and
// the ids are the ones buildFacsimileMei writes. Also the segmentation of
// one set of pages put on another, the measures of one segment of a built
// file, and the check of a segment's endings.

import type {
  Division,
  FacsimileModel,
  PageModel,
  ParsedFacsimile,
} from "../mei-facsimile.ts";
import { segmentName, segmentRanges } from "../mei-segments.ts";
import { editPagesFrom, toPageModels, type EditPage } from "./edit-pages.ts";
import { dropStale, renumber, sbActive, startsMovement } from "./measures.ts";

/** A measure's place: its page and its index on the page. */
export type MeasureAt = { p: number; z: number };

/** What a run of measures covers. */
interface Extent {
  /** The first measure; a segment's name is stored on it. */
  first: MeasureAt;
  measures: number;
  /** The first and last page it touches, 0-based. */
  pages: [number, number];
  systems: number;
}

/** One larger segment. */
export interface Segment extends Extent {
  /** The xml:id of its `<mdiv>` or `<section>` in the built file. */
  id: string;
  /** "mdiv" for a movement without sections, else "section". */
  level: Division;
  /** The movement it is or lies in, from 1. */
  movement: number;
  /** Its number within the movement, from 1; 0 for a movement without sections. */
  section: number;
  /** Its name as set; '' for none. */
  name: string;
  /** Its name, or "Movement K" or "Section J" without one. */
  label: string;
  /** A score definition starts in it: with its movement, or where the key
      or time signature changes. */
  definition: boolean;
}

/** A movement with its segments: itself alone, or its sections. */
export interface Movement extends Extent {
  n: number;
  name: string;
  /** Its name, or "Movement K" without one. */
  label: string;
  /** Whether it is divided into sections. */
  divided: boolean;
  segments: Segment[];
}

export interface Outline {
  movements: Movement[];
  /** Every segment in reading order. */
  segments: Segment[];
  /** The segment with the most measures, the first of equals; null without measures. */
  largest: Segment | null;
  /** Per page and measure, the index of its segment in `segments`. */
  segmentOf: number[][];
}

/** The movements and segments of the pages. */
export function outline(pages: EditPage[]): Outline {
  const movements: Movement[] = [];
  const segments: Segment[] = [];
  const segmentOf = pages.map((pg) => pg.zones.map(() => -1));
  const extent = (p: number, z: number): Extent => ({
    first: { p, z },
    measures: 0,
    pages: [p, p],
    systems: 1,
  });
  const add = (e: Extent, p: number, z: number) => {
    if (e.measures > 0 && sbActive(pages, p, z)) e.systems++;
    e.measures++;
    e.pages[1] = p;
  };
  pages.forEach((pg, p) =>
    pg.zones.forEach((zone, z) => {
      let mv = movements.at(-1);
      if (!mv || startsMovement(pages, p, z)) {
        const n = movements.length + 1;
        const name = zone.mdivName ?? "";
        mv = {
          ...extent(p, z),
          n,
          name,
          label: name || `Movement ${n}`,
          divided: false,
          segments: [],
        };
        movements.push(mv);
      }
      if (!mv.segments.length || zone.division === "section") {
        const section = mv.segments.length + 1;
        const name = zone.sectionName ?? "";
        const segment: Segment = {
          ...extent(p, z),
          id: `section-${mv.n}-${section}`,
          level: "section",
          movement: mv.n,
          section,
          name,
          label: name || `Section ${section}`,
          definition: section === 1,
        };
        mv.segments.push(segment);
        segments.push(segment);
      }
      add(mv, p, z);
      add(mv.segments.at(-1)!, p, z);
      if (zone.defChange) mv.segments.at(-1)!.definition = true;
      segmentOf[p][z] = segments.length - 1;
    }),
  );
  // A movement with one segment is not divided: the segment is the movement.
  for (const mv of movements) {
    mv.divided = mv.segments.length > 1;
    if (mv.divided) continue;
    Object.assign(mv.segments[0], {
      id: `mdiv-${mv.n}`,
      level: "mdiv",
      section: 0,
      name: mv.name,
      label: mv.label,
    });
  }
  const largest = segments.reduce<Segment | null>(
    (best, s) => (!best || s.measures > best.measures ? s : best),
    null,
  );
  return { movements, segments, largest, segmentOf };
}

/** The measures that start a movement or a section, in reading order. */
export function divisionStarts(pages: EditPage[]): MeasureAt[] {
  return pages.flatMap((pg, p) =>
    pg.zones.flatMap((zone, z) =>
      startsMovement(pages, p, z) || zone.division === "section"
        ? [{ p, z }]
        : [],
    ),
  );
}

/**
 * The division start before (-1) or after (1) a measure; null when there is
 * none. Without a measure, `from` is the page in view: the search starts
 * before its first measure.
 */
export function stepDivision(
  pages: EditPage[],
  at: MeasureAt | null,
  from: number,
  dir: -1 | 1,
): MeasureAt | null {
  const order = (m: MeasureAt) => m.p * 1e6 + m.z;
  const here = at ? order(at) : order({ p: from, z: 0 }) - 0.5;
  const starts = divisionStarts(pages);
  return (
    (dir > 0
      ? starts.find((s) => order(s) > here)
      : starts.reverse().find((s) => order(s) < here)) ?? null
  );
}

/** "page 5" or "pages 5–8", from 0-based pages. */
export const pageRange = ([a, b]: [number, number]) =>
  a === b ? `page ${a + 1}` : `pages ${a + 1}–${b + 1}`;

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A segment's or movement's size as its tooltip states it. */
export const extentTitle = (e: Extent) =>
  `${count(e.measures, "measure")} in ${count(e.systems, "system")} on ${pageRange(e.pages)}. Click to go to its first measure.`;

/** "3 segments = 9 tasks"; without `tasks`, "3 segments". */
export const taskCount = (segments: number, tasks: number | null) =>
  tasks === null
    ? count(segments, "segment")
    : `${count(segments, "segment")} = ${count(tasks, "task")}`;

/**
 * The division measure p, z starts, as its label on the page and its title
 * name it; null when it starts none. A movement start whose first section
 * has a name also gives that name (`section`).
 */
export function divisionLabel(
  o: Outline,
  p: number,
  z: number,
): {
  movement: boolean;
  label: string;
  title: string;
  section?: string;
} | null {
  const s = o.segments[o.segmentOf[p]?.[z]];
  if (!s) return null;
  const mv = o.movements[s.movement - 1];
  if (mv.first.p === p && mv.first.z === z) {
    const section = mv.divided && s.name ? s.name : undefined;
    const title = mv.name
      ? `Starts movement ${mv.n} "${mv.name}"`
      : `Starts movement ${mv.n}`;
    return {
      movement: true,
      label: mv.name ? `Movement ${mv.n} · ${mv.name}` : `Movement ${mv.n}`,
      title: section ? `${title} and the section "${section}"` : title,
      ...(section ? { section } : {}),
    };
  }
  if (s.first.p === p && s.first.z === z)
    return {
      movement: false,
      label: s.label,
      title: s.name
        ? `Starts the section "${s.name}"`
        : `Starts section ${s.section}`,
    };
  return null;
}

/**
 * The campaign's pages `base` with the segmentation of `submitted` (what
 * each measure starts, the names, the score definition changes), matched by
 * position and numbered anew; everything else stays as in `base`. A message
 * when a page of `submitted` holds another number of measures.
 */
export function segmentedPages(
  base: ParsedFacsimile,
  submitted: PageModel[],
): PageModel[] | string {
  if (
    base.pages.length !== submitted.length ||
    base.pages.some((pg, i) => pg.zones.length !== submitted[i].zones.length)
  )
    return "The segmentation does not fit the piece: a page holds another number of measures than the campaign's score. Nothing was submitted.";
  const pages = editPagesFrom({
    model: base,
    regions: [],
    imageUrls: base.pages.map(() => ""),
  });
  pages.forEach((pg, p) =>
    pg.zones.forEach((zone, z) => {
      const { division, mdivName, sectionName, defChange } =
        submitted[p].zones[z];
      Object.assign(zone, { division, mdivName, sectionName, defChange });
    }),
  );
  dropStale(pages);
  renumber(pages);
  return toPageModels(pages, false);
}

/**
 * One segment of a score as a task limited to it covers it: its measures by
 * their ordinals over the zones of all pages (from, and up to but excluding,
 * to) and the first and last page they lie on, 0-based.
 */
export interface SegmentScope {
  id: string;
  /** Its name as the file gives it; '' for none. */
  label: string;
  from: number;
  to: number;
  pages: [number, number];
}

/**
 * The segment `id` of the score `mei`, whose parse is `model`, with its
 * measures as segmentRanges finds them. A message when the score cannot be
 * divided into segments, its segments hold another number of measures than
 * its pages, or it has no segment `id`.
 */
export function segmentScope(
  mei: string,
  model: FacsimileModel,
  id: string,
): SegmentScope | string {
  const read = segmentRanges(
    mei,
    model.pages.reduce((n, pg) => n + pg.zones.length, 0),
  );
  if (!read.ok) return read.message;
  const found = read.segments.find((s) => s.id === id);
  if (!found) return `The score has no ${segmentName(id)}.`;
  const pageOf = (i: number) => {
    let n = 0;
    return model.pages.findIndex((pg) => (n += pg.zones.length) > i);
  };
  return {
    id,
    label: found.label,
    from: found.from,
    to: found.to,
    pages: [pageOf(found.from), pageOf(found.to - 1)],
  };
}

/**
 * Why the endings of a segment's measures, in order, cannot be submitted:
 * an ending 2 or 3 without the ending before it earlier in the segment.
 * Null when there is none.
 */
export function endingProblem(
  measures: { label: string; ending?: string }[],
): string | null {
  const seen = new Set<string>();
  for (const m of measures) {
    const n = Number(m.ending);
    if ((n === 2 || n === 3) && !seen.has(String(n - 1)))
      return `Ending ${n} at measure ${m.label} has no ending ${n - 1} before it.`;
    if (m.ending) seen.add(m.ending);
  }
  return null;
}
