import { test } from "node:test";
import assert from "node:assert/strict";

import { boxPlace, unitPlace } from "../zones/staff-place.ts";
import {
  namingUnits,
  NO_INSTRUMENTS,
  nameUnit,
  type NamingPage,
} from "../instrument-naming.ts";

const box = (uly: number, lry: number) => ({ ulx: 100, uly, lrx: 900, lry });
const zone = (uly: number, lry: number, pb: boolean) => ({
  box: { ulx: 100, uly, lrx: 500, lry },
  label: "1",
  pb,
  sb: !pb,
});
// A flute and a piano, in one system and in two.
const system = (y: number) => [
  box(y + 10, y + 70),
  box(y + 110, y + 170),
  box(y + 210, y + 270),
];
const grand = (y: number) => ({
  ulx: 90,
  uly: y + 100,
  lrx: 900,
  lry: y + 280,
});
const one = (): NamingPage => ({
  zones: [zone(100, 400, true)],
  staves: system(100),
  grandstaves: [grand(100)],
});
const two = (): NamingPage => ({
  zones: [zone(100, 400, true), zone(600, 900, false)],
  staves: [...system(100), ...system(600), box(2000, 2060)],
  grandstaves: [grand(100), grand(600), { ...box(2000, 2100), ulx: 90 }],
});

test("boxPlace: a staff by its place in its system, which is named where the page has several", () => {
  assert.equal(boxPlace(one(), "staves", 1), "2");
  assert.equal(boxPlace(one(), "grandstaves", 0), "2–3 (grand staff)");
  assert.equal(boxPlace(two(), "staves", 3), "System 2, staff 1");
  assert.equal(
    boxPlace(two(), "grandstaves", 1),
    "System 2, staves 2–3 (grand staff)",
  );
});

test("boxPlace: a box beside no system keeps its number on the page", () => {
  assert.equal(boxPlace(two(), "staves", 6), "Staff 7");
  assert.equal(boxPlace(two(), "grandstaves", 2), "Grand staff 3");
});

test("unitPlace: the place and the name with its parts", () => {
  const page = two();
  const [flute, piano, , piano2] = namingUnits([page]);
  const r = nameUnit(NO_INSTRUMENTS, 1, "Flöte", "I");
  page.staves![0].staff = r.staves[0];
  assert.equal(unitPlace(r.named, page, flute), "System 1, staff 1 (Flöte I)");
  assert.equal(unitPlace(r.named, page, piano), "System 1, staves 2–3");
  assert.equal(unitPlace(r.named, page, piano2), "System 2, staves 2–3");
});
