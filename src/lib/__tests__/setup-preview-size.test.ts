import { test } from "node:test";
import assert from "node:assert/strict";

import type { PageModel } from "../mei-facsimile.ts";
import {
  automaticSize,
  levelOffset,
  scalePerWidth,
  SHEET_PAD,
  type Rendering,
} from "../setup/preview-size.ts";
import { measureFrameOf } from "../setup/source-frame.ts";

const PITCH = 0.22;
/** `count` staves of a rendering, as fractions of its width. */
const rendering = (count: number): Rendering => ({
  top: 0.14,
  lastTop: 0.14 + PITCH * (count - 1),
  bottom: 0.14 + PITCH * (count - 1) + 0.09,
  count,
  staffHeight: 0.09,
  aspect: 0.35 + PITCH * (count - 1),
});
/** The first measure of a page 1000 pixels wide, 400 pixels of staves high. */
const frame = measureFrameOf(
  [
    {
      image: "a.png",
      width: 1000,
      height: 1500,
      zones: [{ box: { ulx: 100, uly: 200, lrx: 500, lry: 600 }, label: "1" }],
    } as unknown as PageModel,
  ],
  { page: 0, zone: 0 },
);
const source = { frame, pageWidth: 1000, width: 500, height: 600 };
const room = { width: 400, height: 580 };

test("the automatic size fits the source's frame, and both share a scale", () => {
  const r = rendering(5);
  const auto = automaticSize(r, room, source);
  assert.equal(auto.level, true);
  assert.ok(auto.scale * (frame.frame.lrx - frame.frame.ulx) <= 500);
  assert.ok(auto.width <= room.width);
  // The staves of both sides take the same height.
  assert.ok(
    Math.abs(auto.scale * 400 - (r.bottom - r.top) * auto.width) < 1e-6,
  );
  assert.equal(auto.scale, auto.width * scalePerWidth(r, frame));
});

test("a single staff beside a whole system is not lined up with it", () => {
  const auto = automaticSize(rendering(1), room, source);
  assert.equal(auto.level, false);
  assert.ok(auto.scale > 0.5, "the source keeps the size at which it fits");
});

test("a staff takes the least height asked for, up to the sheet's width", () => {
  const r = rendering(19);
  const plain = automaticSize(r, room, source);
  const tall = automaticSize(r, room, source, 44);
  assert.ok(plain.width * PITCH < 32);
  assert.equal(Math.round(tall.width * PITCH), 44);
  assert.equal(automaticSize(r, room, null, 500).width, room.width);
});

test("the first staff stands where the source has it, but stays in view", () => {
  const r = rendering(5);
  const at = (width: number, top: number) =>
    levelOffset(r, width, 500, top) + r.top * width + SHEET_PAD.top;
  // Shorter than the sheet, and higher than it.
  for (const width of [300, 2000]) {
    assert.equal(at(width, 120), 120);
    assert.ok(at(width, 5000) < 500);
    assert.ok(at(width, -5000) + (r.bottom - r.top) * width > 0);
  }
});

test("beside a narrow measure the preview is still lined up", () => {
  const at = (lrx: number) => ({
    ...source,
    frame: { ...frame, frame: { ...frame.frame, lrx } },
  });
  const flat = { ...at(180), height: 2000 };
  assert.equal(automaticSize(rendering(5), room, flat).level, true);
  assert.equal(automaticSize(rendering(1), room, flat).level, false);
});

test("a movement that starts within a system is drawn no larger than its staves are edited, level with the score", () => {
  const box = { ulx: 1600, uly: 200, lrx: 1900, lry: 266 };
  const within = measureFrameOf(
    [
      {
        image: "a.png",
        width: 2000,
        height: 2800,
        zones: [
          { box: { ...box, ulx: 100, lrx: 1600 }, label: "8" },
          { box, label: "1" },
        ],
      } as unknown as PageModel,
    ],
    { page: 0, zone: 1 },
  );
  for (const width of [450, 900, 1400]) {
    const auto = automaticSize(
      rendering(1),
      { width: Infinity, height: 680 },
      { frame: within, pageWidth: 2000, width, height: 700 },
    );
    assert.equal(auto.level, true, `${width}`);
    assert.ok(66 * auto.scale <= 44.001, `${width}: ${66 * auto.scale}`);
  }
});
