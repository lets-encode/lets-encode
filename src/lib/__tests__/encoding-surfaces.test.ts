import { test } from "node:test";
import assert from "node:assert/strict";

import {
  boxesOnPage,
  encodingSurfaces,
  matchSurfaces,
  type EncodingSurface,
} from "../encoding-surfaces.ts";
import { parseFacsimileMei } from "../mei-facsimile.ts";
import { measure, skeleton, upload } from "./encoding-fixture.ts";

const facsimile = (surfaces: string, section = measure(1)) =>
  upload(section).replace("<body>", `<facsimile>${surfaces}</facsimile><body>`);

const surface = (index: number, target = ""): EncodingSurface => ({
  index,
  target,
  width: 1000,
  height: 1400,
  boxes: [{ ulx: 0, uly: 0, lrx: 10, lry: 10 }],
});
const service = "https://iiif.example.org/image/v2/b1/p";
const page = (hasMeasures: boolean, image?: number) => ({
  hasMeasures,
  iiif: image === undefined ? null : `${service}${image}`,
});
/** The pages matchSurfaces gives. */
const matched = (...given: Parameters<typeof matchSurfaces>) =>
  matchSurfaces(...given).pages;

test("encodingSurfaces reads the boxes of a score of the app", () => {
  const mei = skeleton([2, 1]);
  const [only, ...others] = encodingSurfaces(mei);
  assert.deepEqual(others, []);
  assert.equal(only.target, "img/01.jpg");
  assert.deepEqual([only.width, only.height], [2000, 2800]);
  assert.deepEqual(
    only.boxes,
    parseFacsimileMei(mei).pages[0].zones.map((zone) => zone.box),
  );
});

test("encodingSurfaces takes the zones of measures, not those of staves", () => {
  const box = `ulx="110" uly="20" lrx="210" lry="120"`;
  const surfaces = encodingSurfaces(
    facsimile(
      `<surface/>` +
        `<surface><graphic target="title.jpg"/></surface>` +
        `<surface ulx="10" uly="20" lrx="1010" lry="1420"><graphic target="p.jpg" width="500px" height="700px"/>` +
        `<zone xml:id="z1" ${box}/><zone xml:id="z2" ${box}/><zone type="measure" ${box}/>` +
        `<zone type="staff" ${box}/><zone type="measure" ulx="5" uly="5" lrx="5" lry="5"/></surface>`,
      measure(1, 1, ` facs="#z1 #z3"`),
    ),
  );
  const own = { ulx: 100, uly: 0, lrx: 200, lry: 100 };
  assert.deepEqual(surfaces, [
    { index: 2, target: "p.jpg", width: 1000, height: 1400, boxes: [own, own] },
  ]);
});

test("an encoding without boxes gives no surfaces", () => {
  assert.deepEqual(encodingSurfaces(upload(measure(1))), []);
  assert.deepEqual(
    encodingSurfaces(facsimile(`<surface><graphic target="1.jpg"/></surface>`)),
    [],
  );
  assert.deepEqual(matched([], [page(true)]), []);
});

test("matchSurfaces goes by the IIIF address where one fits", () => {
  const pages = [page(false, 1), page(true, 2), page(true, 3)];
  assert.deepEqual(
    matched(
      [
        surface(0, `${service}3/full/800,/0/default.jpg`),
        surface(1, `${service.replace("https", "http")}2/info.json`),
        surface(2, "other.jpg"),
      ],
      pages,
    ),
    [2, 1, null],
  );
  // The image's own URL, where its server has no image service.
  const plain = "https://ex.org/scan/7.jpg";
  assert.deepEqual(
    matchSurfaces(
      [surface(0, plain)],
      [page(true), { hasMeasures: false, iiif: plain }],
    ),
    { pages: [1], byAddress: true },
  );
});

test("matchSurfaces goes in order of the pages with measures, else leaves it open", () => {
  const surfaces = [surface(1, "a.jpg"), surface(2, "b.jpg")];
  const pages = [page(false), page(true), page(false), page(true)];
  assert.deepEqual(matched(surfaces, pages), [1, 3]);
  assert.deepEqual(matched(surfaces, [...pages, page(true)]), [null, null]);
});

test("matchSurfaces follows the first page a person names", () => {
  const surfaces = [surface(0), surface(1), surface(2)];
  const pages = [page(true), page(true), page(false), page(true)];
  assert.deepEqual(matched(surfaces, pages, 1), [1, 3, null]);
});

test("boxesOnPage scales to the page's image", () => {
  const boxes = [{ ulx: 100, uly: 140, lrx: 501, lry: 700 }];
  const size = { width: 2000, height: 2800 };
  assert.deepEqual(boxesOnPage({ ...surface(0), boxes }, size), [
    { ulx: 200, uly: 280, lrx: 1002, lry: 1400 },
  ]);
  assert.deepEqual(
    boxesOnPage({ ...surface(0), width: 0, height: 0, boxes }, size),
    boxes,
  );
});
