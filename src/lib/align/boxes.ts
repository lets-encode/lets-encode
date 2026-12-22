// The measure boxes as the encoding alignment corrects them: the corrected
// pages with the xml:ids their measures get, what changed against the
// reviewed measure correction, and the fixed links carried over to them.

import type { Pin } from "../encoding-align.ts";
import {
  buildFacsimileMei,
  measureIdsIn,
  parseFacsimileMei,
  type PageModel,
  type ZoneModel,
} from "../mei-facsimile.ts";

/** The boxes corrected in the alignment, for its review. */
export interface BoxChanges {
  /** The xml:ids of the measures whose box was added or changed. */
  changed: string[];
  /** The xml:ids of the measures whose box was removed. */
  removed: string[];
}

/** What of a measure the correction of boxes sets. */
const boxOf = ({ id, zoneId, box, label, pb, sb, pickup }: ZoneModel) => ({
  id,
  zoneId,
  box: { ulx: box.ulx, uly: box.uly, lrx: box.lrx, lry: box.lry },
  label,
  pb,
  sb,
  pickup: pickup ?? false,
});

/** The pages with nothing but their boxes, numbers, breaks and pickups. */
export const boxPages = (pages: PageModel[]): PageModel[] =>
  pages.map(({ image, width, height, zones }) => ({
    image,
    width,
    height,
    zones: zones.map(boxOf),
  }));

/**
 * The corrected `pages` of the score `current` as a rebuild gives them: a
 * measure keeps its xml:ids, a new one has got its own.
 */
export function numberedPages(
  current: string,
  pages: PageModel[],
): PageModel[] {
  const built = buildFacsimileMei(
    { headXml: "<meiHead></meiHead>", pages: boxPages(pages) },
    { withBreaks: true, taken: measureIdsIn(current) },
  );
  return boxPages(parseFacsimileMei(built).pages);
}

const zonesOf = (pages: PageModel[]) => pages.flatMap((page) => page.zones);

/** What `after` changes in the boxes of `before`: boxes, breaks and pickups. */
export function boxChanges(
  before: PageModel[],
  after: PageModel[],
): BoxChanges {
  const compared = (zone: ZoneModel) => {
    const { label: _, ...rest } = boxOf(zone);
    return JSON.stringify(rest);
  };
  const was = new Map(zonesOf(before).map((zone) => [zone.id, zone]));
  const is = new Set(zonesOf(after).map((zone) => zone.id));
  return {
    changed: zonesOf(after).flatMap((zone) => {
      const old = was.get(zone.id);
      return zone.id && (!old || compared(old) !== compared(zone))
        ? [zone.id]
        : [];
    }),
    removed: zonesOf(before).flatMap((zone) =>
      !zone.id || is.has(zone.id) ? [] : [zone.id],
    ),
  };
}

/** Two sets of changes, one after the other, as one. */
export const joinedChanges = (a: BoxChanges, b: BoxChanges): BoxChanges => ({
  changed: [...new Set([...a.changed, ...b.changed])],
  removed: [...new Set([...a.removed, ...b.removed])],
});

/** The fixed links on the measures `from` (xml:ids in score order), carried
    over to the measures `to`; those of a removed measure are dropped. */
export function movedPins(
  pins: Pin[],
  from: (string | undefined)[],
  to: (string | undefined)[],
): Pin[] {
  const at = new Map(to.map((id, i) => [id, i]));
  return pins.flatMap((pin) => {
    const box = at.get(from[pin.box]);
    return box === undefined ? [] : [{ ...pin, box }];
  });
}
