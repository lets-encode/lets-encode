// Where the labels above the measures' boxes stand in the score definition.

import assert from "node:assert/strict";
import { test } from "node:test";
import { labelsAbove } from "../zones/measure-label.ts";

const FS = 10;
const number = { w: 20, h: 15 };
const change = { w: 60, h: 15 };
const page = { ulx: 0, uly: 0, lrx: 1000 };
/** A measure, `w` wide, with a change or without. */
const at = (ulx: number, uly: number, w = 100, changed = true) => ({
  box: { ulx, uly, lrx: ulx + w, lry: uly + 200 },
  number,
  change: changed ? change : null,
});

test("the number stands above the box, and the change beside it", () => {
  assert.deepEqual(
    labelsAbove([at(100, 300), at(200, 300, 100, false)], FS, page),
    [
      { number: { x: 100, y: 282 }, change: { x: 123, y: 282 } },
      { number: { x: 200, y: 282 }, change: null },
    ],
  );
});

test("in a narrow measure the change stands above the number, clear of the next one's, and of the next change", () => {
  const [first, second] = labelsAbove(
    [at(100, 300, 40), at(140, 300, 40), at(180, 300, 40, false)],
    FS,
    page,
  );
  assert.deepEqual(first.change, { x: 100, y: 264 });
  assert.deepEqual(second.change, { x: 140, y: 249 });
});

test("the labels stay in the part of the page that is shown", () => {
  const area = { ulx: 50, uly: 280, lrx: 400 };
  const [{ number, change }] = labelsAbove([at(390, 285)], FS, area);
  assert.deepEqual(number, { x: 380, y: 280 });
  assert.deepEqual(change, { x: 340, y: 298 });
});

test("no label covers another, on a page of low systems and narrow measures too", () => {
  for (const top of [0, 8, 40])
    for (const height of [40, 60, 200])
      for (const width of [35, 70, 130]) {
        const measures = [0, 1, 2].flatMap((row) =>
          [0, 1, 2, 3].map((i) =>
            at(20 + i * width, top + row * height, width, (i + row) % 3 === 0),
          ),
        );
        const boxes = labelsAbove(measures, FS, page).flatMap((label) => [
          { ...label.number, ...number },
          ...(label.change ? [{ ...label.change, ...change }] : []),
        ]);
        boxes.forEach((a, i) =>
          boxes
            .slice(i + 1)
            .forEach((b) =>
              assert.ok(
                a.x + a.w <= b.x ||
                  b.x + b.w <= a.x ||
                  a.y + a.h <= b.y ||
                  b.y + b.h <= a.y,
                `${top} ${height} ${width}: ${JSON.stringify([a, b])}`,
              ),
            ),
        );
      }
});
