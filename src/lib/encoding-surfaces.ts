// The measure boxes an uploaded encoding holds in its facsimile, and the pages
// of the campaign they belong to. The boxes are those of its measures only;
// zones of staves, systems or notes are left out.
//
// Pure functions: MEI text and plain data in, plain data out.

import type { MeasureBox } from "./mei-facsimile.ts";
import { elementsNamed, startTags, tagAttribute } from "./mei-xml.ts";

/** A surface of the encoding's facsimile that holds measure boxes. */
export interface EncodingSurface {
  /** Its place among all surfaces of the encoding, from 0. */
  index: number;
  /** The address of its image as written; '' for none. */
  target: string;
  /** The size its boxes are measured against; 0 when the encoding gives none. */
  width: number;
  height: number;
  boxes: MeasureBox[];
}

/** A page of the piece, as far as a surface is matched with it. */
export interface SurfacePage {
  /** The address of the IIIF image it was fetched from; absent or null for none. */
  iiif?: string | null;
  /** Whether the measure detector finds measures on it. */
  hasMeasures: boolean;
}

const numberIn = (tag: string, name: string): number =>
  parseFloat(tagAttribute(tag, name) ?? "");

/** The box a surface or zone tag gives; null when it is incomplete or empty. */
function boxOf(tag: string): MeasureBox | null {
  const [ulx, uly, lrx, lry] = ["ulx", "uly", "lrx", "lry"].map((name) =>
    numberIn(tag, name),
  );
  return lrx > ulx && lry > uly ? { ulx, uly, lrx, lry } : null;
}

/**
 * The surfaces of an encoding that hold measure boxes, in order; none for an
 * encoding without boxes. A measure box is a zone a `<measure>` points to with
 * @facs, or one of the type "measure".
 */
export function encodingSurfaces(mei: string): EncodingSurface[] {
  const linked = new Set(
    [...startTags(mei, "measure")].flatMap(({ tag }) =>
      (tagAttribute(tag, "facs") ?? "").split(/\s+/),
    ),
  );
  return [...elementsNamed(mei, "surface", true)].flatMap((surface, index) => {
    const space = boxOf(surface.tag);
    const boxes = [...startTags(surface.inner, "zone")].flatMap(({ tag }) => {
      const box = boxOf(tag);
      return box &&
        (tagAttribute(tag, "type") === "measure" ||
          linked.has(`#${tagAttribute(tag, "xml:id")}`))
        ? [box]
        : [];
    });
    if (!boxes.length) return [];
    const graphic = [...startTags(surface.inner, "graphic")][0]?.tag ?? "";
    const [left, top] = [space?.ulx ?? 0, space?.uly ?? 0];
    return [
      {
        index,
        target: tagAttribute(graphic, "target") ?? "",
        width: space ? space.lrx - left : numberIn(graphic, "width") || 0,
        height: space ? space.lry - top : numberIn(graphic, "height") || 0,
        boxes: boxes.map((box) => ({
          ulx: box.ulx - left,
          uly: box.uly - top,
          lrx: box.lrx - left,
          lry: box.lry - top,
        })),
      },
    ];
  });
}

/**
 * A IIIF image address without what differs between requests for the same
 * image: the protocol, and the size, rotation and format of a request for the
 * whole image. "" for anything but a web address.
 */
const imageAddress = (url: string): string =>
  /^https?:\/\//i.test(url)
    ? url
        .replace(/^https?:\/\//i, "")
        .replace(/\/info\.json$|\/full\/[^/]+\/[^/]+\/[^/]+\.\w+$/, "")
        .replace(/\/$/, "")
    : "";

/**
 * Per surface, the index of the page it shows, or null where that is not
 * known. Where any surface has the IIIF address of a page, the addresses alone
 * decide (`byAddress`). Otherwise the surfaces go in order to the pages with
 * measures, if there are as many of them. `first`, the page a person named for
 * the first surface, replaces both: the surfaces go in order to it and the pages
 * with measures after it.
 */
export function matchSurfaces(
  surfaces: EncodingSurface[],
  pages: SurfacePage[],
  first?: number,
): { pages: (number | null)[]; byAddress: boolean } {
  const withMeasures = pages.flatMap((page, i) =>
    page.hasMeasures ? [i] : [],
  );
  if (first !== undefined) {
    const order = [first, ...withMeasures.filter((i) => i > first)];
    return {
      pages: surfaces.map((_, s) => order[s] ?? null),
      byAddress: false,
    };
  }
  const byAddress = new Map<string, number>();
  pages.forEach(({ iiif }, i) => {
    const address = imageAddress(iiif ?? "");
    if (address && !byAddress.has(address)) byAddress.set(address, i);
  });
  const matched = surfaces.map(
    ({ target }) => byAddress.get(imageAddress(target)) ?? null,
  );
  if (matched.some((page) => page !== null))
    return { pages: matched, byAddress: true };
  return {
    pages:
      surfaces.length === withMeasures.length
        ? withMeasures
        : surfaces.map(() => null),
    byAddress: false,
  };
}

/**
 * A surface's boxes in the pixels of the page it shows. A surface that gives no
 * size is taken to have the page's.
 */
export function boxesOnPage(
  { width, height, boxes }: EncodingSurface,
  page: { width: number; height: number },
): MeasureBox[] {
  const sx = width ? page.width / width : 1;
  const sy = height ? page.height / height : 1;
  return boxes.map((box) => ({
    ulx: Math.round(box.ulx * sx),
    uly: Math.round(box.uly * sy),
    lrx: Math.round(box.lrx * sx),
    lry: Math.round(box.lry * sy),
  }));
}
