// The Musibot layout model's output (a COCO document, `layout.json`) turned
// into the boxes the zone editor works with: `systemMeasure` boxes, or the
// columns of `staffMeasure` boxes, become the measure boxes, `staff` and
// `grandstaff` boxes the staff and grand-staff boxes. Pure functions, no DOM.

import {
  readingOrderRows,
  type MeasureBox,
  type PageModel,
  type StaffBox,
  type ZoneModel,
} from "./mei-facsimile.ts";
import type { OmrPipeline } from "./omr-client.ts";
import { centreInRegions } from "./box-geometry.ts";

/** The parts of a COCO layout document that are read. */
export interface CocoLayout {
  categories?: { id: number; name: string }[];
  images?: { width: number; height: number }[];
  annotations?: {
    category_id: number;
    bbox: [number, number, number, number];
    /** The model's confidence, 0 to 1. */
    score?: number;
  }[];
}

/**
 * The layout model's raw output for a piece, committed as `layout.json` next
 * to the score. The corrected boxes are in `layout-corrected.json`; this file
 * keeps what the model returned, per page, so it can be read again without
 * another model run.
 */
export interface LayoutRecord {
  model: OmrPipeline;
  /** The day the record was written (YYYY-MM-DD); absent in records written without it. */
  detected?: string;
  /** Always false: the boxes in this file are not corrected. */
  corrected: false;
  note: string;
  /** One entry per page, `image` as the score's graphic target. */
  pages: { image: string; layout: CocoLayout }[];
}

const LAYOUT_RECORD_NOTE =
  "Raw output of the layout model, not corrected. The corrected boxes are in layout-corrected.json.";

/** The record for the pages' raw layouts, as `layout.json` is written. */
export function layoutRecord(
  model: OmrPipeline,
  pages: { image: string; layout: CocoLayout }[],
): LayoutRecord {
  return {
    model,
    detected: new Date().toISOString().slice(0, 10),
    corrected: false,
    note: LAYOUT_RECORD_NOTE,
    pages,
  };
}

/** The layout model that found a piece's boxes, and the day its record was written ('' when not known). */
export interface LayoutSource {
  model: OmrPipeline;
  detected: string;
}

/** The source of a layout record (`layout.json`) or of a corrected layout that names one; null when the text names none. */
export function layoutSource(json: string | null): LayoutSource | null {
  if (!json) return null;
  const layout = JSON.parse(json) as Partial<LayoutRecord & CorrectedLayout>;
  const model = layout.model ?? layout.layoutModel;
  return model?.name && model.version
    ? {
        model: { name: model.name, version: model.version },
        detected: layout.detected ?? "",
      }
    : null;
}

/** One player of an instrument with several (Flauto I, Posaune 2). */
export interface LayoutPart {
  /** As printed: "I", "2", "Vc.". */
  name: string;
}

/**
 * An instrument named in the staff naming of an 'omr-instruments' piece, with
 * its score staves in score order. An instrument of several players has
 * parts, and each of its staves carries some of them (a bracket: Flauto I and
 * II on two staves, or on one). A grand-staff instrument (a brace: piano,
 * harp) has staves that always appear together and no parts.
 */
export interface LayoutInstrument {
  /** Opaque id, written as the xml:id of the instrument's staffGrp. */
  id: string;
  /** Full name, printed at the first system (<label>). */
  name: string;
  /** Short name, printed at every later system (<labelAbbr>); '' for none. */
  abbr: string;
  grand: boolean;
  parts: LayoutPart[];
  /**
   * Each score staff's staffDef xml:id and the indices of the parts it
   * carries, in `parts` order; [] for an instrument without parts.
   */
  staves: { id: string; parts: number[] }[];
  /**
   * The page (1-based) on which the instrument was added after the first
   * system's instruments were confirmed; absent for those.
   */
  added?: number;
}

/** A group of instruments shown together (woodwinds, strings), in score order. */
export interface LayoutGroup {
  /** Written as the group's staffGrp xml:id. */
  id: string;
  /** Ids of the first and last instrument the group spans. */
  first: string;
  last: string;
  /** The printed symbol, MEI staffGrp @symbol: 'bracket' or 'brace'. */
  symbol: string;
  label: string;
  barThru: boolean;
}

/** A piece's named instruments in score order, and their groups. */
export interface LayoutInstruments {
  instruments: LayoutInstrument[];
  groups: LayoutGroup[];
  /** The first system's instruments are confirmed: the other systems choose from them. */
  fixed: boolean;
}

/**
 * The corrected boxes of a piece prepared by OMR, committed as
 * `layout-corrected.json` next to the score by the layout correction. The
 * measure boxes are the score's measure zones in order, without the margin
 * the score writes around them; the staff and grand-staff boxes are not in
 * the score. Once the instruments are named it also holds them, and each staff
 * box names the score staff it shows.
 */
export interface CorrectedLayout {
  note: string;
  /** The layout model the boxes were detected by, as `layout.json` names it. */
  layoutModel?: OmrPipeline;
  /** The day `layout.json` was written (YYYY-MM-DD). */
  detected?: string;
  instruments?: LayoutInstrument[];
  groups?: LayoutGroup[];
  /** LayoutInstruments.fixed. */
  instrumentsFixed?: boolean;
  /** One entry per page in surface order, `image` as the score's graphic target. */
  pages: {
    image: string;
    measures: MeasureBox[];
    staves: StaffBox[];
    grandstaves: MeasureBox[];
    /** How many of the measures each system has; some files do not state it. */
    systems?: number[];
  }[];
}

export const CORRECTED_LAYOUT_NOTE =
  "Corrected layout boxes, in the page image's pixel space. The measure zones in score.mei are the measure boxes grown by a margin. systems gives per page how many of the measures each system has.";

const roundedBox = (box: MeasureBox): MeasureBox => ({
  ulx: Math.round(box.ulx),
  uly: Math.round(box.uly),
  lrx: Math.round(box.lrx),
  lry: Math.round(box.lry),
});

const roundedStaff = (box: StaffBox): StaffBox => ({
  ...roundedBox(box),
  ...(box.staff ? { staff: box.staff } : {}),
  ...(box.byPlace ? { byPlace: true } : {}),
});

/**
 * The pages' corrected boxes, as `layout-corrected.json` is written, with the
 * named instruments where there are any and the layout model
 * that detected them where it is known.
 */
export function correctedLayoutJson(
  pages: PageModel[],
  named?: LayoutInstruments,
  source?: LayoutSource | null,
): string {
  const layout: CorrectedLayout = {
    note: CORRECTED_LAYOUT_NOTE,
    ...(source
      ? {
          layoutModel: source.model,
          ...(source.detected ? { detected: source.detected } : {}),
        }
      : {}),
    ...(named
      ? {
          instruments: named.instruments,
          groups: named.groups,
          instrumentsFixed: named.fixed,
        }
      : {}),
    pages: pages.map((pg) => ({
      image: pg.image,
      measures: pg.zones.map((zone) => roundedBox(zone.box)),
      staves: (pg.staves ?? []).map(roundedStaff),
      grandstaves: (pg.grandstaves ?? []).map(roundedBox),
      systems: pageSystems(pg).measures.map((boxes) => boxes.length),
    })),
  };
  return JSON.stringify(layout, null, "\t") + "\n";
}

/**
 * The named instruments of a corrected layout; null when it names none. A
 * field the file lacks takes its empty value.
 */
export function layoutInstruments(json: string): LayoutInstruments | null {
  const layout = JSON.parse(json) as CorrectedLayout;
  if (!layout.instruments) return null;
  return {
    instruments: layout.instruments.map((i) => ({
      ...i,
      abbr: i.abbr ?? "",
      grand: i.grand ?? false,
      parts: i.parts ?? [],
      staves: i.staves.map((s) => ({ id: s.id, parts: s.parts ?? [] })),
    })),
    groups: layout.groups ?? [],
    fixed: layout.instrumentsFixed ?? false,
  };
}

/**
 * The score's pages with the corrected layout (`layout-corrected.json`, null
 * when the file does not exist) in place: each measure zone takes its tight
 * box, each page its staff and grand-staff boxes. Without the file, pages
 * without measure zones are returned as they are. Throws when the file is
 * missing for a score with measure zones, or does not match its pages and
 * zones.
 */
export function withCorrectedLayout(
  pages: PageModel[],
  json: string | null,
): PageModel[] {
  if (json == null) {
    if (pages.some((pg) => pg.zones.length))
      throw new Error(
        "The score has measure zones but no layout-corrected.json.",
      );
    return pages;
  }
  const layout = JSON.parse(json) as CorrectedLayout;
  if (layout.pages.length !== pages.length)
    throw new Error(
      `layout-corrected.json has ${layout.pages.length} pages, the score ${pages.length}.`,
    );
  return pages.map((pg, i) => {
    const entry = layout.pages[i];
    if (entry.measures.length !== pg.zones.length)
      throw new Error(
        `Page ${i + 1}: layout-corrected.json has ${entry.measures.length} measure boxes, the score ${pg.zones.length} measure zones.`,
      );
    return {
      ...pg,
      zones: pg.zones.map((zone, k) => ({ ...zone, box: entry.measures[k] })),
      staves: entry.staves,
      grandstaves: entry.grandstaves,
    };
  });
}

/**
 * `pages` with the systems of the corrected layout in place of the score's system
 * breaks, which an encoding may have changed: those the staves were transcribed
 * by. A page whose systems the file does not give keeps the score's.
 */
export function withLayoutSystems(
  pages: PageModel[],
  json: string | null,
): PageModel[] {
  const layout = json === null ? null : (JSON.parse(json) as CorrectedLayout);
  return pages.map((pg, i) => {
    const systems = layout?.pages[i]?.systems;
    if (!systems) return pg;
    let next = 0;
    const starts = new Set(systems.map((count) => (next += count) - count));
    return {
      ...pg,
      zones: pg.zones.map((zone, k) => ({
        ...zone,
        sb: k > 0 && starts.has(k),
      })),
    };
  });
}

/**
 * The pages with the staff and grand-staff boxes the layout model found
 * (`layout.json`, null when the file does not exist), those whose centre lies
 * in the piece's `regions` of the page, where no page has any yet: what the
 * staff layout task starts from after the measure correction.
 */
export function withDetectedStaves(
  pages: PageModel[],
  json: string | null,
  regions: MeasureBox[][],
): PageModel[] {
  if (!json || pages.some((pg) => pg.staves?.length || pg.grandstaves?.length))
    return pages;
  const { pages: detected } = JSON.parse(json) as LayoutRecord;
  const down = (a: MeasureBox, b: MeasureBox) => a.uly - b.uly || a.ulx - b.ulx;
  return pages.map((pg, i) => {
    const found = detected.find((entry) => entry.image === pg.image);
    if (!found) return pg;
    const boxes = layoutBoxes(found.layout, pg);
    const own = (list: MeasureBox[]) =>
      list.filter((box) => centreInRegions(box, regions[i] ?? [])).sort(down);
    return {
      ...pg,
      staves: own(boxes.staves),
      grandstaves: own(boxes.grandstaves),
    };
  });
}

/** The boxes of one page, in the page image's pixel space, unsorted. */
export interface PageLayout {
  measures: MeasureBox[];
  staves: MeasureBox[];
  grandstaves: MeasureBox[];
}

/**
 * Parameters for the layout model. The model downscales the page to its
 * `image_size` (default 640) on the long edge before detecting. The default is
 * kept: at 1280 the staff boxes of a page fragment into overlapping halves
 * with low confidence and the measure count doubles.
 */
export const LAYOUT_PARAMETERS: Record<string, unknown> = {};

/** The width two boxes share, whatever their height; negative when they are apart. */
const sharedWidth = (a: MeasureBox, b: MeasureBox): number =>
  Math.min(a.lrx, b.lrx) - Math.max(a.ulx, b.ulx);

/** Whether two boxes of one system cannot both be measures: they share more than half of the narrower one's width. */
const compete = (a: MeasureBox, b: MeasureBox): boolean =>
  sharedWidth(a, b) > Math.min(a.lrx - a.ulx, b.lrx - b.ulx) / 2;

const median = (values: number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** Whether two boxes have about the same horizontal extent: they share more than half of the width they span together. */
const sameColumn = (a: MeasureBox, b: MeasureBox): boolean =>
  sharedWidth(a, b) > (Math.max(a.lrx, b.lrx) - Math.min(a.ulx, b.ulx)) / 2;

/**
 * The measures of one system from its boxes per measure and staff: boxes of
 * about the same horizontal extent are one measure, as wide as their median
 * and as high as the system. The extent found on the most staves is taken
 * first; one that competes with a measure already taken is left out.
 */
function measureColumns(staffMeasures: MeasureBox[]): MeasureBox[] {
  const uly = Math.min(...staffMeasures.map((b) => b.uly));
  const lry = Math.max(...staffMeasures.map((b) => b.lry));
  const measures: MeasureBox[] = [];
  let rest = staffMeasures;
  while (rest.length) {
    const column = rest
      .map((box) => rest.filter((other) => sameColumn(box, other)))
      .reduce((most, next) => (next.length > most.length ? next : most));
    const measure = {
      ulx: median(column.map((b) => b.ulx)),
      uly,
      lrx: median(column.map((b) => b.lrx)),
      lry,
    };
    if (!measures.some((m) => compete(m, measure))) measures.push(measure);
    rest = rest.filter((box) => !column.includes(box));
  }
  return measures;
}

/**
 * One box per measure. In systems of many staves the model returns a measure
 * as several `systemMeasure` boxes, each over part of the staves; such a
 * system's measures come from its `staffMeasure` boxes instead.
 */
function measureBoxes(
  systemMeasures: MeasureBox[],
  staffMeasures: MeasureBox[],
): MeasureBox[] {
  return readingOrderRows(systemMeasures).flatMap((row) => {
    if (!row.some((a, i) => row.slice(i + 1).some((b) => compete(a, b))))
      return row;
    const top = Math.min(...row.map((b) => b.uly));
    const bottom = Math.max(...row.map((b) => b.lry));
    const own = staffMeasures.filter((b) => {
      const centre = (b.uly + b.lry) / 2;
      return centre >= top && centre <= bottom;
    });
    return own.length ? measureColumns(own) : row;
  });
}

/** Whether two staff boxes lie on the same staff: they share more than half of the lower one's height and of the narrower one's width. */
export const sameStaff = (a: MeasureBox, b: MeasureBox): boolean =>
  compete(a, b) &&
  Math.min(a.lry, b.lry) - Math.max(a.uly, b.uly) >
    Math.min(a.lry - a.uly, b.lry - b.uly) / 2;

/** One box per staff: of boxes on the same staff the one with the highest confidence (`scores`, by box). */
function staffBoxes(
  boxes: MeasureBox[],
  scores: Map<MeasureBox, number>,
): MeasureBox[] {
  const kept: MeasureBox[] = [];
  for (const box of [...boxes].sort(
    (a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0),
  ))
    if (!kept.some((other) => sameStaff(other, box))) kept.push(box);
  return boxes.filter((box) => kept.includes(box));
}

/**
 * The measure, staff and grand-staff boxes of a layout, scaled to `page`'s pixel size when
 * the document declares another image size, clamped to the page, rounded to
 * whole pixels. Boxes with no area after clamping are dropped, and of several
 * boxes on one staff all but one.
 */
export function layoutBoxes(
  layout: CocoLayout,
  page: { width: number; height: number },
): PageLayout {
  const names = new Map((layout.categories ?? []).map((c) => [c.id, c.name]));
  const declared = layout.images?.[0];
  const sx = declared?.width ? page.width / declared.width : 1;
  const sy = declared?.height ? page.height / declared.height : 1;
  const found: Record<string, MeasureBox[]> = {
    systemMeasure: [],
    staffMeasure: [],
    staff: [],
    grandstaff: [],
  };
  const scores = new Map<MeasureBox, number>();
  for (const a of layout.annotations ?? []) {
    const target = found[names.get(a.category_id) ?? ""];
    if (!target || !Array.isArray(a.bbox) || a.bbox.length !== 4) continue;
    const [x, y, w, h] = a.bbox;
    const box = {
      ulx: Math.max(0, Math.round(x * sx)),
      uly: Math.max(0, Math.round(y * sy)),
      lrx: Math.min(page.width, Math.round((x + w) * sx)),
      lry: Math.min(page.height, Math.round((y + h) * sy)),
    };
    if (box.lrx <= box.ulx || box.lry <= box.uly) continue;
    target.push(box);
    scores.set(box, a.score ?? 0);
  }
  return {
    measures: measureBoxes(found.systemMeasure, found.staffMeasure),
    staves: staffBoxes(found.staff, scores),
    grandstaves: found.grandstaff,
  };
}

/**
 * The margin around a staff box when it is cropped for the staff model, as a
 * fraction of the staff's height on every side: the framing the model's
 * training crops had.
 */
export const STAFF_CROP_MARGIN = 0.9;

/** The crop rectangle for each staff box: the box grown by the margin, clamped to the page. */
export function staffCrops(
  staves: MeasureBox[],
  page: { width: number; height: number },
): MeasureBox[] {
  return staves.map((box) => {
    const pad = Math.round((box.lry - box.uly) * STAFF_CROP_MARGIN);
    return {
      ulx: Math.max(0, box.ulx - pad),
      uly: Math.max(0, box.uly - pad),
      lrx: Math.min(page.width, box.lrx + pad),
      lry: Math.min(page.height, box.lry + pad),
    };
  });
}

type SystemZone = Pick<ZoneModel, "box" | "sb"> & { pb?: boolean };

/**
 * A page's systems as its layout correction defines them: the measure zones in
 * order, a new system at each zone that starts a page or a system (`pb`/`sb`),
 * each system with the staff boxes that overlap its measures' vertical extent
 * most, top to bottom. A staff box that overlaps none, as beside measure boxes
 * drawn too low or too short, belongs to the nearest system no further away
 * than its own height, where the next one is at least twice as far. A system
 * may hold fewer staves than another, or none. `measures` are each system's
 * measure boxes. `unplaced` counts the staff boxes on no system.
 */
export function pageSystems<B extends MeasureBox>(page: {
  zones: SystemZone[];
  staves?: B[];
}): {
  systems: B[][];
  measures: MeasureBox[][];
  unplaced: number;
} {
  const rows: { uly: number; lry: number }[] = [];
  const measures: MeasureBox[][] = [];
  for (const [i, zone] of page.zones.entries()) {
    const row = rows[rows.length - 1];
    if (i === 0 || zone.pb || zone.sb) {
      rows.push({ uly: zone.box.uly, lry: zone.box.lry });
      measures.push([zone.box]);
    } else {
      measures[measures.length - 1].push(zone.box);
      row.uly = Math.min(row.uly, zone.box.uly);
      row.lry = Math.max(row.lry, zone.box.lry);
    }
  }
  const systems: B[][] = rows.map(() => []);
  let unplaced = 0;
  for (const staff of page.staves ?? []) {
    // Per system the overlap; negative, the distance to it.
    const near = rows
      .map((row, r) => ({
        r,
        overlap: Math.min(staff.lry, row.lry) - Math.max(staff.uly, row.uly),
      }))
      .sort((a, b) => b.overlap - a.overlap);
    const [best, next] = near;
    const beside = () =>
      -best.overlap <= staff.lry - staff.uly &&
      (!next || next.overlap <= 2 * best.overlap);
    if (best && (best.overlap > 0 || beside())) systems[best.r].push(staff);
    else unplaced++;
  }
  for (const system of systems)
    system.sort((a, b) => a.uly - b.uly || a.ulx - b.ulx);
  return { systems, measures, unplaced };
}

/**
 * The measures of its system (`measures`, left to right) a staff box covers:
 * the index of the first, and of the one after the last. A measure of which it
 * covers a quarter of the width or less is not among them; a box beside all of
 * them covers the first.
 */
export function measuresCovered(
  staff: MeasureBox,
  measures: MeasureBox[],
): { from: number; to: number } {
  const covered = measures.map(
    (box) => sharedWidth(staff, box) > (box.lrx - box.ulx) / 4,
  );
  const from = Math.max(0, covered.indexOf(true));
  return { from, to: Math.max(from, covered.lastIndexOf(true)) + 1 };
}

/** The staff boxes of a page that cover fewer measures than their system: each
    one's index among the page's staves, and the measures (indices on the page)
    it covers and its system has, each up to but excluding `to`. */
export function shortStaves(page: {
  zones: SystemZone[];
  staves?: MeasureBox[];
}): {
  staff: number;
  covers: { from: number; to: number };
  system: { from: number; to: number };
}[] {
  const { systems, measures } = pageSystems(page);
  let start = 0;
  return systems.flatMap((staves, s) => {
    const from = start;
    const to = (start += measures[s].length);
    return staves.flatMap((box) => {
      const own = measuresCovered(box, measures[s]);
      return own.to - own.from < to - from
        ? [
            {
              staff: page.staves!.indexOf(box),
              covers: { from: from + own.from, to: from + own.to },
              system: { from, to },
            },
          ]
        : [];
    });
  });
}

/**
 * The runs of a system's staves that its page's grand-staff boxes join, as
 * 1-based positions in the system (first and last staff): a staff belongs to
 * a grand-staff box that holds its vertical middle and overlaps it
 * horizontally. A box holding fewer than two of the staves joins none.
 */
export function grandStaffSpans(
  system: MeasureBox[],
  grandstaves: MeasureBox[],
): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  for (const box of grandstaves) {
    const inside = system
      .map((staff, i) => ({ staff, i }))
      .filter(
        ({ staff }) =>
          (staff.uly + staff.lry) / 2 >= box.uly &&
          (staff.uly + staff.lry) / 2 <= box.lry &&
          staff.ulx < box.lrx &&
          box.ulx < staff.lrx,
      )
      .map(({ i }) => i);
    if (inside.length >= 2)
      spans.push({ start: inside[0] + 1, end: inside[inside.length - 1] + 1 });
  }
  return spans.sort((a, b) => a.start - b.start);
}
