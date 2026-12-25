import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildFacsimileMei,
  initialFacsimileModel,
  type FacsimilePage,
} from "../mei-facsimile.ts";
import {
  firstElementOfSegment,
  pagesToShow,
  segmentPagesLabel,
  segmentPlace,
  segmentPlaces,
  segmentSize,
} from "../segment-places.ts";

// Three pages of four measures in one row. Movement 1 has two sections: the
// second starts at the third measure of page 1 and ends with the third
// measure of page 2. Movement 2 starts at the last measure of page 2.
const box = (i: number) => ({
  ulx: 100 * i,
  uly: 10,
  lrx: 100 * i + 90,
  lry: 90,
});
const pages: FacsimilePage[] = [1, 2, 3].map((p) => ({
  image: `img/0${p}.jpg`,
  width: 500,
  height: 200,
  measures: [box(0), box(1), box(2), box(3)],
}));
const model = initialFacsimileModel(pages);
model.pages[0].zones[2].division = "section";
model.pages[1].zones[3].division = "mdiv";
const mei = buildFacsimileMei(
  { ...model, headXml: "<meiHead/>" },
  { withBreaks: true },
);

test("segmentPlaces: the pages and measures of each segment, one starting and ending in the middle of a page, and of a divided movement", () => {
  const { "mdiv-1": movement, ...segments } = segmentPlaces(mei);
  assert.equal(movement.measures, 7);
  assert.deepEqual(
    movement.pages.map((p) => [p.page, p.measures.length]),
    [
      [1, 4],
      [2, 3],
    ],
  );
  assert.deepEqual(segments, {
    "section-1-1": {
      measures: 2,
      pages: [
        {
          page: 1,
          measures: ["measure-1", "measure-2"],
          box: { ulx: 0, uly: 10, lrx: 190, lry: 90 },
        },
      ],
    },
    "section-1-2": {
      measures: 5,
      pages: [
        {
          page: 1,
          measures: ["measure-3", "measure-4"],
          box: { ulx: 200, uly: 10, lrx: 390, lry: 90 },
        },
        {
          page: 2,
          measures: ["measure-5", "measure-6", "measure-7"],
          box: { ulx: 0, uly: 10, lrx: 290, lry: 90 },
        },
      ],
    },
    "mdiv-2": {
      measures: 5,
      pages: [
        {
          page: 2,
          measures: ["measure-8"],
          box: { ulx: 300, uly: 10, lrx: 390, lry: 90 },
        },
        {
          page: 3,
          measures: ["measure-9", "measure-10", "measure-11", "measure-12"],
          box: { ulx: 0, uly: 10, lrx: 390, lry: 90 },
        },
      ],
    },
  });
});

test("segmentPlace: one segment; null for an unknown one", () => {
  assert.deepEqual(
    segmentPlace(mei, "mdiv-2")?.pages.map((p) => p.page),
    [2, 3],
  );
  assert.equal(segmentPlace(mei, "mdiv-9"), null);
  assert.deepEqual(segmentPlaces("<mei/>"), {});
});

test("segmentPlaces: padded zones give the padded box", () => {
  const padded = buildFacsimileMei(
    { ...model, headXml: "<meiHead/>" },
    { withBreaks: true, padZones: true },
  );
  const first = segmentPlace(padded, "section-1-1")!.pages[0].box!;
  assert.ok(first.ulx <= 0 && first.uly < 10 && first.lry > 90);
});

test("firstElementOfSegment: the first note, else the first measure; null for an unknown segment", () => {
  assert.equal(firstElementOfSegment(mei, "section-1-2"), "measure-3");
  const withNote = mei.replace(
    /(<measure xml:id="measure-4"[\s\S]*?<layer[^>]*>)/,
    '$1<note xml:id="n1" pname="c" oct="4" dur="4"/>',
  );
  assert.equal(firstElementOfSegment(withNote, "section-1-2"), "n1");
  assert.equal(firstElementOfSegment(withNote, "section-1-1"), "measure-1");
  assert.equal(firstElementOfSegment(mei, "mdiv-9"), null);
});

test("segmentPagesLabel and segmentSize: one page or a range", () => {
  const one = segmentPlace(mei, "section-1-1")!;
  const two = segmentPlace(mei, "section-1-2")!;
  assert.equal(segmentPagesLabel(one), "p. 1");
  assert.equal(segmentPagesLabel(two), "p. 1–2");
  assert.equal(segmentSize(one), "2 measures · page 1");
  assert.equal(segmentSize(two), "5 measures · pages 1–2");
  assert.equal(segmentSize({ measures: 1, pages: [] }), "1 measure");
  assert.equal(segmentPagesLabel({ measures: 1, pages: [] }), "");
});

test("pagesToShow: the segment's pages, or all, less those shown", () => {
  const two = segmentPlace(mei, "section-1-2")!;
  assert.deepEqual(pagesToShow(two, 3, [0]), [1]);
  assert.deepEqual(pagesToShow(two, 3, [0, 1]), []);
  // A page the viewer does not have cannot be waited for.
  assert.deepEqual(pagesToShow(two, 1, []), [0]);
  assert.deepEqual(pagesToShow(null, 3, [1]), [0, 2]);
  assert.deepEqual(pagesToShow({ measures: 2, pages: [] }, 2, []), [0, 1]);
});
