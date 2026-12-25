// The larger segments of the edit pages, as the segmentation's outline
// lists them: per movement its sections, per segment its measures, pages
// and systems, and the largest. A movement without sections is one segment;
// in a movement with sections each section is one, the measures from the
// movement's start to its first section mark being its first section. This
// is the rule scoreSegments (mei-segments.ts) reads the built file by, and
// the ids are the ones buildFacsimileMei writes. Also the segmentation of
// one set of pages put on another, the measures of one segment of a built
// file, and the check of a segment's endings.

import type { Division, PageModel, ParsedFacsimile } from "../mei-facsimile.ts";
import { segmentTitle, type SegmentRange } from "../mei-segments.ts";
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
  /** Its movement's score definition starts in it. */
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
  /** The section that starts with it, by its name or "Section 1": the first of
      several, or its only one, which is no segment of its own; null for none. */
  opening: string | null;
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
          opening: null,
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
      segmentOf[p][z] = segments.length - 1;
    }),
  );
  // A movement with one segment is not divided: the segment is the movement.
  for (const mv of movements) {
    mv.divided = mv.segments.length > 1;
    const { p, z } = mv.first;
    if (mv.divided || pages[p].zones[z].firstSection)
      mv.opening = mv.segments[0].label;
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

/** "3 segments, 9 more tasks"; without `tasks`, "3 segments". */
export const taskCount = (segments: number, tasks: number | null) =>
  tasks === null
    ? count(segments, "segment")
    : `${count(segments, "segment")}, ${count(tasks, "more task")}`;

/** A section by its label in a sentence. */
const sectionTitle = (label: string) =>
  /^Section \d+$/.test(label) ? `s${label.slice(1)}` : `the section "${label}"`;

/**
 * The division measure p, z starts, as its label on the page and its title
 * name it; null when it starts none. A movement start at which a section
 * starts too also gives that one's name or number (`section`).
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
    const section = mv.opening ?? undefined;
    const title = mv.name
      ? `Starts movement ${mv.n} "${mv.name}"`
      : `Starts movement ${mv.n}`;
    return {
      movement: true,
      label: mv.name ? `Movement ${mv.n} · ${mv.name}` : `Movement ${mv.n}`,
      title: section ? `${title} and ${sectionTitle(section)}` : title,
      ...(section ? { section } : {}),
    };
  }
  if (s.first.p === p && s.first.z === z)
    return {
      movement: false,
      label: s.label,
      title: `Starts ${sectionTitle(s.label)}`,
    };
  return null;
}

/**
 * The campaign's pages `base` with the segmentation of `submitted` (what
 * each measure starts and the names), matched by position and numbered anew;
 * everything else stays as in `base`. A message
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
      const { division, mdivName, firstSection, sectionName } =
        submitted[p].zones[z];
      Object.assign(zone, { division, mdivName, firstSection, sectionName });
    }),
  );
  dropStale(pages);
  renumber(pages);
  return toPageModels(pages, false);
}

/**
 * One segment of a score as a step of a task covers it: its measures by their
 * ordinals over the zones of all pages (from, and up to but excluding, to) and
 * the first and last page they lie on, 0-based.
 */
export interface SegmentScope {
  id: string;
  /** Its name as the file gives it, else that of its id. */
  label: string;
  from: number;
  to: number;
  pages: [number, number];
}

/** `segments` with their names and pages, where `pages` are the score's. */
export function segmentScopes(
  segments: Pick<SegmentRange, "id" | "label" | "movement" | "from" | "to">[],
  pages: PageModel[],
): SegmentScope[] {
  const pageOf = (i: number) => {
    let n = 0;
    return pages.findIndex((pg) => (n += pg.zones.length) > i);
  };
  return segments.map((s) => ({
    id: s.id,
    label: segmentTitle(s),
    from: s.from,
    to: s.to,
    pages: [pageOf(s.from), pageOf(s.to - 1)],
  }));
}

/** A segment's measures and pages: "measures 45–98 · pages 5–8". `pages` are
    the score's. */
export function scopeText(
  s: SegmentScope,
  pages: { zones: { label: string; override?: string | null }[] }[],
): string {
  const zones = pages.flatMap((pg) => pg.zones).slice(s.from, s.to);
  const names = [zones[0], zones[zones.length - 1]].map(
    (zone) => zone?.override ?? zone?.label ?? "",
  );
  const range = (one: string, a: string, b: string) =>
    a === b ? `${one} ${a}` : `${one}s ${a}–${b}`;
  return `${range("measure", names[0], names[1])} · ${range("page", `${s.pages[0] + 1}`, `${s.pages[1] + 1}`)}`;
}

/**
 * The segment of `scopes` a comment anchored at page `page` and measure
 * `measure` (as typed) is about: that of the first measure of this number on
 * the page, or of the page's first measure without one; null when the page
 * has no measure of these segments.
 */
export function segmentAt(
  scopes: SegmentScope[],
  pages: { zones: { label: string; override?: string | null }[] }[],
  anchor: { page: string; measure_start: string },
): SegmentScope | null {
  const p = Number(anchor.page) - 1;
  const zones = pages[p]?.zones;
  if (!zones?.length) return null;
  const first = pages.slice(0, p).reduce((n, pg) => n + pg.zones.length, 0);
  const z = zones.findIndex(
    (zone) => (zone.override ?? zone.label) === anchor.measure_start.trim(),
  );
  const at = first + Math.max(z, 0);
  return scopes.find((s) => at >= s.from && at < s.to) ?? null;
}

/**
 * Why the endings of a segment's measures, in order, cannot be submitted:
 * an ending 2 or 3 without the ending before it earlier in the segment, with
 * the index of its measure. Null when there is none.
 */
export function endingProblem(
  measures: { label: string; ending?: string }[],
): { index: number; text: string } | null {
  const seen = new Set<string>();
  for (const [index, m] of measures.entries()) {
    const n = Number(m.ending);
    if ((n === 2 || n === 3) && !seen.has(String(n - 1)))
      return {
        index,
        text: `Ending ${n} at measure ${m.label} has no ending ${n - 1} before it.`,
      };
    if (m.ending) seen.add(m.ending);
  }
  return null;
}
