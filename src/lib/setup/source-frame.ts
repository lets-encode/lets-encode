// The score definition editor's source side: the first measure's page, framed
// on the measure and the names in front of its system, and the line-up of the
// source's first system with the preview's staves.

import type { MeasureBox, PageModel } from "../mei-facsimile.ts";
import { pageSystems } from "../omr-layout.ts";

/** Room left around the fitted frame, in CSS pixels. */
const MARGIN = 6;

/** The room a fitted frame takes in a pane of the given size, in CSS pixels
    from the pane's top left. */
export const fitRoom = (width: number, height: number) => ({
  left: MARGIN,
  top: MARGIN,
  width: Math.max(0, width - 2 * MARGIN),
  height: Math.max(0, height - 2 * MARGIN),
});

/** CSS pixels per image pixel at which `frame`, with `beside` image pixels of
    the page's start beside it, fits a pane of the given size. */
export function fittedScale(
  frame: Pick<MeasureBox, "ulx" | "uly" | "lrx" | "lry">,
  width: number,
  height: number,
  beside = 0,
): number {
  const room = fitRoom(width, height);
  return Math.min(
    room.width / Math.max(1, frame.lrx - frame.ulx + beside),
    room.height / Math.max(1, frame.lry - frame.uly),
  );
}

/** How far the pinned start of a system reaches into its first measure, as a
    share of the page's width. */
const PIN_INTO = 0.06;

/** The first measure is the first zone of the first page with zones. */
export function firstMeasureOf(pages: PageModel[] | undefined) {
  const i = pages?.findIndex((p) => p.zones.length > 0) ?? -1;
  return pages && i >= 0 ? measureFrameOf(pages, { page: i, zone: 0 }) : null;
}

/**
 * The measure of zone `at.zone` on page `at.page`. Its staves (`anchor`) run
 * from the first staff of its system to the last where the layout has staff
 * boxes (an OMR-prepared piece), else over the measure's zone. The frame
 * takes in the page from its left edge to the measure's end and the staves
 * with room above and below: 0.6 of a staff box's height, or a tenth of the
 * zone's. With `pinned`, a later measure of its system is framed alone, and
 * `pin` is the start of the system that stays beside it: from the page's left
 * edge to a little way into the system's first measure, which takes in the
 * names of the staves and their clefs.
 */
export function measureFrameOf(
  pages: PageModel[],
  at: { page: number; zone: number },
  pinned = false,
) {
  const i = at.page;
  const pg = pages[i];
  const box = pg.zones[at.zone].box;
  // The measure's system: a page's systems start at its first zone and at
  // every zone with a page or system break (pageSystems).
  const systemNo = pg.zones
    .slice(1, at.zone + 1)
    .filter((z) => z.pb || z.sb).length;
  const system = pg.staves?.length
    ? pageSystems(pg).systems[systemNo]
    : undefined;
  const staffBoxes = system?.length ? system : null;
  const anchor = staffBoxes
    ? { uly: staffBoxes[0].uly, lry: staffBoxes[staffBoxes.length - 1].lry }
    : { uly: box.uly, lry: box.lry };
  const pad = staffBoxes
    ? (0.6 * staffBoxes.reduce((sum, b) => sum + b.lry - b.uly, 0)) /
      staffBoxes.length
    : 0.1 * (box.lry - box.uly);
  const frame = {
    ulx: 0,
    uly: Math.max(0, anchor.uly - pad),
    lrx: Math.min(pg.width, box.lrx + pad / 2),
    lry: Math.min(pg.height, anchor.lry + pad),
  };
  let first = at.zone;
  while (first > 0 && !pg.zones[first].pb && !pg.zones[first].sb) first--;
  const start = pg.zones[first].box;
  const pin =
    pinned && first !== at.zone
      ? {
          keep: start.ulx,
          lrx: Math.min(start.lrx, start.ulx + PIN_INTO * pg.width),
        }
      : null;
  return {
    page: i,
    box,
    staves: staffBoxes,
    anchor,
    frame: pin
      ? { ...frame, ulx: Math.max(pin.lrx, box.ulx - pad / 4) }
      : frame,
    pin,
  };
}

export type FirstMeasure = ReturnType<typeof measureFrameOf>;

// Like for like: the source's first system is scaled and placed so its
// staves line up with the preview's. With as many staves on both sides
// the first and last staves meet; otherwise the staff spacing is matched,
// from the first staff down.
export type StaffSpan = {
  top: number;
  lastTop: number;
  bottom: number;
  count: number;
};

/** The source's staves as image heights and the preview heights they
    meet, `top` being the preview's first staff. */
export function staffMatch(p: StaffSpan, fm: FirstMeasure) {
  const boxes = fm.staves;
  if (!boxes || boxes.length === p.count || boxes.length < 2 || p.count < 2)
    return { ...fm.anchor, top: p.top, bottom: p.bottom };
  const scale =
    (p.lastTop - p.top) /
    (p.count - 1) /
    ((boxes[boxes.length - 1].uly - boxes[0].uly) / (boxes.length - 1));
  return {
    ...fm.anchor,
    top: p.top,
    bottom: p.top + (fm.anchor.lry - fm.anchor.uly) * scale,
  };
}
