import { test } from "node:test";
import assert from "node:assert/strict";

import { encodingSurfaces } from "../encoding-surfaces.ts";
import { parseFacsimileMei } from "../mei-facsimile.ts";
import {
  openPages,
  placeBoxes,
  withEncodingBoxes,
  type EncodingBoxes,
} from "../zones/encoding-boxes.ts";
import { editPagesFrom, toPageModels } from "../zones/edit-pages.ts";
import { skeleton } from "./encoding-fixture.ts";

/** Edit pages, one per layout skeleton. */
const pagesOf = (...scores: string[]) => {
  const pages = scores.flatMap((mei) => parseFacsimileMei(mei).pages);
  return editPagesFrom({
    model: { ...parseFacsimileMei(scores[0]), pages },
    imageUrls: pages.map(() => "x"),
    regions: pages.map(() => []),
  });
};
/** What encodings, one per page, hold for pages with measures as `has` says. */
const held = (has: boolean[], ...scores: string[]): EncodingBoxes => ({
  surfaces: scores.flatMap(encodingSurfaces),
  pages: has.map((hasMeasures) => ({ hasMeasures })),
});
const counts = (boxes: unknown[][]) => boxes.map((list) => list.length);

test("placeBoxes puts the encoding's boxes on the pages they belong to", () => {
  const pages = pagesOf(skeleton([2]), skeleton([2]), skeleton([2]));
  const placed = placeBoxes(
    held([true, false, true], skeleton([3]), skeleton([1])),
    pages,
  );
  assert.deepEqual(counts(placed.boxes), [3, 0, 1]);
  assert.deepEqual([placed.first, placed.unplaced], [0, 0]);
  assert.equal(placed.byAddress, false);
});

test("placeBoxes leaves the pages open until a person names the first", () => {
  const pages = pagesOf(skeleton([2]), skeleton([2]));
  const encoding = held([true, true], ...[1, 2, 3].map((n) => skeleton([n])));
  const open = placeBoxes(encoding, pages);
  assert.deepEqual(counts(open.boxes), [0, 0]);
  assert.deepEqual([open.first, open.unplaced], [null, 3]);
  const named = placeBoxes(encoding, pages, 1);
  assert.deepEqual(counts(named.boxes), [0, 1]);
  assert.deepEqual([named.first, named.unplaced], [1, 2]);
});

test("openPages leaves out pages without boxes, with the same boxes and taken over", () => {
  const pages = pagesOf(skeleton([2]), skeleton([2]), skeleton([2]));
  const { boxes } = placeBoxes(
    held([true, true, false], skeleton([2]), skeleton([3])),
    pages,
  );
  assert.deepEqual(openPages(pages, boxes), [1]);
  const taken = withEncodingBoxes(pages, boxes, [1]);
  taken[1].zones[0].box.ulx += 20;
  assert.deepEqual(openPages(taken, boxes), []);
});

test("withEncodingBoxes replaces the measures of the pages given, numbered on", () => {
  const pages = pagesOf(
    skeleton([2], 1, { 0: { pickup: true } }),
    skeleton([2]),
  );
  for (const zone of pages[1].zones) zone.override = null;
  const { boxes } = placeBoxes(
    held([true, true], skeleton([1, 2]), skeleton([1])),
    pages,
  );
  const before = structuredClone(pages);
  const next = toPageModels(withEncodingBoxes(pages, boxes, [0]), false);
  assert.deepEqual(pages, before, "the pages given stay as they are");
  assert.deepEqual(
    next.map((page) => page.zones.map((z) => [z.label, z.pb, z.sb, z.id])),
    [
      [
        ["1", true, false, undefined],
        ["2", false, true, undefined],
        ["3", false, false, undefined],
      ],
      pages[1].zones.map((z, i) => [String(4 + i), i === 0, z.sb, z.id]),
    ],
  );
  assert.equal(next[0].zones[0].pickup, false);
  assert.deepEqual(
    next[0].zones.map((z) => z.box),
    boxes[0],
  );
});
