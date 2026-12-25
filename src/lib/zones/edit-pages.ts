// The measure correction's working copy of the pages: each page's measure
// zones, staff boxes and grand-staff boxes as the editor holds them, built
// from a loaded task and turned back into page models for the draft and the
// submission.

import {
  labelOverrides,
  type Barline,
  type DefChangeModel,
  type Division,
  type MeasureSign,
} from "../mei-facsimile.ts";
import type { MeasureBox, PageModel } from "../mei-facsimile.ts";
import { centreInRegions } from "../box-geometry.ts";
import type { CorrectorInput } from "./host.ts";
import { numbering, rowStarts } from "./measures.ts";

// Editor-side zone: the box, the label override (null = automatic), the
// computed label, the break flags and the pickup flag. The page break is
// derived from position (each page's first measure), not stored per-zone.
// `sb` follows the reading-order rows (a row's first box starts a system)
// unless `sbOverride` holds a value set by hand.
export type EditZone = {
  // The xml:ids of the measure and its zone (ZoneModel); absent on a box
  // added in the editor.
  id?: string;
  zoneId?: string;
  box: MeasureBox;
  override: string | null;
  label: string;
  sb: boolean;
  sbOverride: boolean | null;
  pickup: boolean;
  // The division the measure starts, its names and the mark of a change of key
  // or time signature (ZoneModel).
  division?: Division;
  mdivName?: string;
  firstSection?: boolean;
  sectionName?: string;
  defChange?: boolean;
  // In the score definition, the change of key or time signature at the measure
  // with the values entered; replaced as a whole, as the editor's history
  // shares it.
  change?: DefChangeModel;
  // The barlines, the ending and the navigation signs (ZoneModel).
  rptStart?: boolean;
  rptEnd?: boolean;
  rptBoth?: boolean;
  barline?: Barline;
  ending?: string;
  signs?: MeasureSign[];
};
// A staff or grand-staff box of an OMR-prepared piece. A staff box of an
// 'omr-instruments' piece carries the score staff (staffDef xml:id) the
// instruments step named for it, and whether by its place only (StaffBox).
export type EditStaff = { box: MeasureBox; staff?: string; byPlace?: boolean };
export type EditPage = {
  image: string;
  width: number;
  height: number;
  url: string;
  // The background facsimile failed to load (empty download URL, or the
  // browser refused the request — e.g. a CSP img-src that omits the raw host).
  failed: boolean;
  zones: EditZone[];
  staves: EditStaff[];
  grandstaves: EditStaff[];
  // The piece's regions on the page; empty when it covers the whole page.
  regions: MeasureBox[];
  // The uploaded encoding's measure boxes were taken over in this session.
  encodingTaken?: boolean;
};
/** A new measure with the box `box`: nothing set by hand, its number and
    system start still to be read from its place (resort). */
export const boxZone = (box: MeasureBox): EditZone => ({
  box,
  override: null,
  label: "",
  sb: false,
  sbOverride: null,
  pickup: false,
});
// The box layers. A measure-correction task edits measures with their
// numbers and breaks; a staff layout edits the staff boxes first, then the
// grand-staff boxes, one layer at a time.
export type Layer = "measures" | "staves" | "grandstaves";

/** The layer each layout step edits, steps 1 to 3. */
export const STEP_LAYERS: Layer[] = ["staves", "grandstaves", "measures"];
/** The layout steps' names, steps 1 to 4. */
export const STEP_NAMES = [
  "staff boxes",
  "grand staves",
  "measures",
  "instruments",
];

/** A page's boxes in a layer, for the geometry code shared by all. */
export const layerItems = (
  pg: EditPage,
  layer: Layer,
): { box: MeasureBox }[] =>
  layer === "staves"
    ? pg.staves
    : layer === "grandstaves"
      ? pg.grandstaves
      : pg.zones;

/**
 * The working copy of a loaded task's pages. Boxes outside the piece's
 * regions on a page are kept: the tasks after a correction are matched with
 * the score's measures by position, and a correction is not submitted with
 * them (outsideRegions).
 */
export function editPagesFrom(
  d: Pick<CorrectorInput, "model" | "regions" | "imageUrls">,
): EditPage[] {
  const pages: EditPage[] = d.model.pages.map((pg, i) => {
    return {
      image: pg.image,
      width: pg.width,
      height: pg.height,
      url: d.imageUrls[i],
      failed: !d.imageUrls[i],
      zones: pg.zones.map((z) => ({
        id: z.id,
        zoneId: z.zoneId,
        box: { ...z.box },
        override: null,
        label: z.label,
        sb: z.sb,
        sbOverride: null,
        pickup: z.pickup ?? false,
        division: z.division,
        mdivName: z.mdivName,
        firstSection: z.firstSection,
        sectionName: z.sectionName,
        defChange: z.defChange,
        rptStart: z.rptStart,
        rptEnd: z.rptEnd,
        rptBoth: z.rptBoth,
        barline: z.barline,
        ending: z.ending,
        signs: z.signs ? [...z.signs] : undefined,
      })),
      staves: (pg.staves ?? []).map(({ staff, byPlace, ...box }) => ({
        box,
        ...(staff ? { staff } : {}),
        ...(byPlace ? { byPlace } : {}),
      })),
      grandstaves: (pg.grandstaves ?? []).map((box) => ({ box: { ...box } })),
      regions: d.regions[i] ?? [],
    };
  });
  // A label that differs from what automatic numbering would produce is
  // an override (e.g. 10a/10b) — keep it through renumbering
  // (labelOverrides).
  const measures = numbering(pages);
  const overrides = labelOverrides(
    measures,
    measures.map((m) => m.zone.label),
  );
  measures.forEach((m, i) => (m.zone.override = overrides[i]));
  // Likewise a system beginning that differs from what the rows give.
  pages.forEach((pg, p) => {
    const starts = rowStarts(pages, p);
    for (const zone of pg.zones) {
      if (zone.sb !== starts.has(zone.box)) zone.sbOverride = zone.sb;
    }
  });
  return pages;
}

/** The pages with a box, in a layer, whose centre lies outside the piece's regions. */
export const outsideRegions = (pages: EditPage[], layer: Layer): number[] =>
  pages.flatMap((pg, p) =>
    layerItems(pg, layer).some(({ box }) => !centreInRegions(box, pg.regions))
      ? [p]
      : [],
  );

// The editor's history holds full copies of the pages.
export function clonePages(src: EditPage[]): EditPage[] {
  return src.map((pg) => ({
    ...pg,
    zones: pg.zones.map((z) => ({ ...z, box: { ...z.box } })),
    staves: pg.staves.map((s) => ({ ...s, box: { ...s.box } })),
    grandstaves: pg.grandstaves.map((g) => ({ box: { ...g.box } })),
  }));
}

/** The pages as page models; with `omr`, with their staff and grand-staff boxes. */
export function toPageModels(pages: EditPage[], omr: boolean): PageModel[] {
  return pages.map((pg) => ({
    image: pg.image,
    width: pg.width,
    height: pg.height,
    // The page break sits on each page's first measure; a page break implies
    // the system break, so its explicit sb flag is not carried.
    zones: pg.zones.map((z, i) => ({
      id: z.id,
      zoneId: z.zoneId,
      box: { ...z.box },
      label: z.label,
      pb: i === 0,
      sb: z.sb,
      pickup: z.pickup,
      division: z.division,
      mdivName: z.mdivName || undefined,
      firstSection: z.firstSection || undefined,
      sectionName: z.sectionName || undefined,
      defChange: z.defChange || undefined,
      rptStart: z.rptStart || undefined,
      rptEnd: z.rptEnd || undefined,
      rptBoth: z.rptBoth || undefined,
      barline: z.barline,
      ending: z.ending || undefined,
      signs: z.signs?.length ? [...z.signs] : undefined,
    })),
    ...(omr
      ? {
          staves: pg.staves.map(({ box, staff, byPlace }) => ({
            ...box,
            ...(staff ? { staff } : {}),
            ...(byPlace ? { byPlace } : {}),
          })),
          grandstaves: pg.grandstaves.map((g) => ({ ...g.box })),
        }
      : {}),
  }));
}

/** The share of the smaller box from which on two measure boxes overlap by
    mistake, as two boxes on one measure do. The measure detector's boxes reach
    into their neighbours by up to 0.42 of the smaller one (512 overlaps on 44
    pages). */
const OVERLAP_SHARE = 0.5;
const areaOf = (b: MeasureBox) => (b.lrx - b.ulx) * (b.lry - b.uly);

/** Where two of a page's boxes on one layer overlap; two measure boxes by at
    least OVERLAP_SHARE of the smaller one. */
export function overlaps(pg: EditPage, layer: Layer): MeasureBox[] {
  const boxes = (
    layer === "measures"
      ? pg.zones
      : layer === "grandstaves"
        ? pg.grandstaves
        : pg.staves
  ).map((b) => b.box);
  const least = layer === "measures" ? OVERLAP_SHARE : 0;
  const out: MeasureBox[] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const ulx = Math.max(a.ulx, b.ulx);
      const uly = Math.max(a.uly, b.uly);
      const lrx = Math.min(a.lrx, b.lrx);
      const lry = Math.min(a.lry, b.lry);
      if (lrx <= ulx || lry <= uly) continue;
      const shared = { ulx, uly, lrx, lry };
      if (areaOf(shared) >= least * Math.min(areaOf(a), areaOf(b)))
        out.push(shared);
    }
  }
  return out;
}

// The free space above and below box z of a staff or grand-staff layer, in
// page pixels, up to the nearest box of its layer beside it; Infinity where
// there is none. Its handles reach no further, so they never cover a
// neighbouring box.
export function staffRoom(list: { box: MeasureBox }[], z: number) {
  const b = list[z].box;
  let top = Infinity;
  let bottom = Infinity;
  list.forEach(({ box: o }, i) => {
    if (i === z || o.lrx <= b.ulx || o.ulx >= b.lrx) return;
    if (o.lry <= b.uly) top = Math.min(top, b.uly - o.lry);
    else if (o.uly >= b.lry) bottom = Math.min(bottom, o.uly - b.lry);
  });
  return { top, bottom };
}

/** What one box of a layer is called. */
export const boxNameOf = (layer: Layer) =>
  layer === "staves"
    ? "staff"
    : layer === "grandstaves"
      ? "grand staff"
      : "measure";
/** What several boxes of a layer are called. */
export const boxNamesOf = (layer: Layer) =>
  layer === "staves"
    ? "staves"
    : layer === "grandstaves"
      ? "grand staves"
      : "measures";

/** A box's name in the side panel and in its handles' labels. */
export const itemName = (
  pages: EditPage[],
  layer: Layer,
  p: number,
  z: number,
) =>
  layer === "measures"
    ? `Measure ${pages[p].zones[z].label}`
    : `${layer === "grandstaves" ? "Grand staff" : "Staff"} ${z + 1}`;
