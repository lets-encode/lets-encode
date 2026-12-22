// The measure boxes an uploaded encoding holds (encoding-surfaces.ts) on the
// edit pages: a preview the person can take over in place of a page's own.
//
// Pure functions: plain data in and out.

import {
  boxesOnPage,
  matchSurfaces,
  type EncodingSurface,
  type SurfacePage,
} from "../encoding-surfaces.ts";
import type { MeasureBox } from "../mei-facsimile.ts";
import { boxZone, clonePages, type EditPage } from "./edit-pages.ts";
import { dropStale, resort } from "./measures.ts";

/** The encoding's surfaces with measure boxes, and what each page is matched by. */
export interface EncodingBoxes {
  surfaces: EncodingSurface[];
  pages: SurfacePage[];
}

/** Where the encoding's boxes stand on the piece's pages. */
export interface PlacedBoxes {
  /** Per page, the encoding's boxes on it in the page's pixels. */
  boxes: MeasureBox[][];
  /** The page the first surface shows, 0-based; null when it is not known. */
  first: number | null;
  /** How many surfaces show no page of the piece. */
  unplaced: number;
  /** The surfaces were matched by the IIIF addresses of their images. */
  byAddress: boolean;
}

/** The encoding's boxes on `pages`; `first` is the page a person named for the
    first surface. */
export function placeBoxes(
  { surfaces, pages: matched }: EncodingBoxes,
  pages: { width: number; height: number }[],
  first?: number,
): PlacedBoxes {
  const { pages: at, byAddress } = matchSurfaces(surfaces, matched, first);
  return {
    boxes: pages.map((page, p) =>
      surfaces.flatMap((surface, s) =>
        at[s] === p ? boxesOnPage(surface, page) : [],
      ),
    ),
    first: at[0] ?? null,
    unplaced: at.filter((p) => p === null).length,
    byAddress,
  };
}

const keyOf = ({ ulx, uly, lrx, lry }: MeasureBox) =>
  [ulx, uly, lrx, lry].map(Math.round).join();

/** The pages whose boxes are neither taken over nor the encoding's already. */
export const openPages = (pages: EditPage[], boxes: MeasureBox[][]): number[] =>
  boxes.flatMap((list, p) => {
    const page = pages[p];
    if (!list.length || !page || page.encodingTaken) return [];
    const own = page.zones.map((zone) => keyOf(zone.box)).sort();
    return own.join(" ") === list.map(keyOf).sort().join(" ") ? [] : [p];
  });

/**
 * A copy of `pages` with the encoding's boxes in place of the measures of the
 * pages `list`: their numbers and system starts follow the reading order, and
 * marks set on them go with the boxes they were on.
 */
export function withEncodingBoxes(
  pages: EditPage[],
  boxes: MeasureBox[][],
  list: number[],
): EditPage[] {
  const next = clonePages(pages);
  for (const p of list) {
    next[p].zones = boxes[p].map((box) => boxZone({ ...box }));
    next[p].encodingTaken = true;
  }
  for (const p of list) resort(next, p);
  dropStale(next);
  return next;
}
