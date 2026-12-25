import { test } from "node:test";
import assert from "node:assert/strict";

import type { PageModel, StaffModel } from "../mei-facsimile.ts";
import { newGroup, plainStaff } from "../setup/score-def.ts";
import {
  changeText,
  placeText,
  printedKey,
  stavesNamed,
} from "../setup/setup-text.ts";
import { measureFrameOf, staffMatch } from "../setup/source-frame.ts";

const staff = (change: Partial<StaffModel> = {}): StaffModel => ({
  ...plainStaff(),
  ...change,
});
const piano = [
  staff({ label: "Pianoforte" }),
  staff({ clefShape: "F", clefLine: 4 }),
];

test("a new staff is a five-line treble staff without a label, a fresh object each time", () => {
  assert.deepEqual(plainStaff(), {
    clefShape: "G",
    clefLine: 2,
    clefDis: "",
    clefDisPlace: "",
    lines: 5,
    notationType: "",
    label: "",
  });
  assert.notEqual(plainStaff(), plainStaff());
});

test("a new brace guesses one instrument from the staves; a bracket never does", () => {
  assert.deepEqual(newGroup(1, 2, "brace", piano), {
    start: 1,
    end: 2,
    symbol: "brace",
    label: "",
    barThru: true,
    oneInstrument: true,
  });
  assert.equal(newGroup(1, 2, "bracket", piano).oneInstrument, false);
});

const zone = (box: PageModel["zones"][number]["box"]) => ({
  box,
  label: "1",
  pb: true,
  sb: false,
});
const page = (change: Partial<PageModel> = {}): PageModel => ({
  image: "img/1.jpg",
  width: 1000,
  height: 1400,
  zones: [],
  ...change,
});

const frameOf = (page: PageModel) =>
  measureFrameOf([page], { page: 0, zone: 0 });

test("without staff boxes a measure's staves run over its zone", () => {
  const box = { ulx: 200, uly: 100, lrx: 400, lry: 300 };
  assert.deepEqual(frameOf(page({ zones: [zone(box)] })), {
    page: 0,
    box,
    staves: null,
    anchor: { uly: 100, lry: 300 },
    // A tenth of the zone's height above and below, half that past its end.
    frame: { ulx: 0, uly: 80, lrx: 410, lry: 320 },
  });
});

test("with staff boxes the first measure's staves run over its system, framed within the page", () => {
  const box = { ulx: 200, uly: 20, lrx: 990, lry: 400 };
  const fm = frameOf(
    page({
      zones: [zone(box)],
      staves: [
        { ulx: 100, uly: 30, lrx: 990, lry: 80 },
        { ulx: 100, uly: 200, lrx: 990, lry: 250 },
      ],
    }),
  );
  assert.equal(fm.staves?.length, 2);
  assert.deepEqual(fm.anchor, { uly: 30, lry: 250 });
  // 0.6 of a staff box's height (50): 30 above and below, 15 past the end,
  // clipped to the page.
  assert.deepEqual(fm.frame, { ulx: 0, uly: 0, lrx: 1000, lry: 280 });
});

test("the source's staves meet the preview's: first and last with as many, else at the preview's spacing", () => {
  const box = { ulx: 200, uly: 100, lrx: 400, lry: 300 };
  const zoneOnly = frameOf(page({ zones: [zone(box)] }));
  const span = { top: 50, lastTop: 150, bottom: 170, count: 3 };
  assert.deepEqual(staffMatch(span, zoneOnly), {
    uly: 100,
    lry: 300,
    top: 50,
    bottom: 170,
  });
  const twoStaves = frameOf(
    page({
      zones: [zone(box)],
      staves: [
        { ulx: 100, uly: 100, lrx: 990, lry: 140 },
        { ulx: 100, uly: 200, lrx: 990, lry: 240 },
      ],
    }),
  );
  assert.deepEqual(staffMatch({ ...span, count: 2 }, twoStaves), {
    uly: 100,
    lry: 240,
    top: 50,
    bottom: 170,
  });
  // Three preview staves 50 apart against two source staves 100 apart: half
  // of the source's 140 from the first staff.
  assert.deepEqual(staffMatch(span, twoStaves), {
    uly: 100,
    lry: 240,
    top: 50,
    bottom: 120,
  });
});

test("a change request names a place of the score by its staff and what stands there", () => {
  const staves = [
    staff({ label: "Flöte" }),
    staff({ label: "Klarinette in A" }),
  ];
  const [, clarinet] = staves;
  const score = { staves, groups: [] };
  assert.equal(
    placeText({ kind: "clef", staff: clarinet }, score),
    "2 (Klarinette in A), clef",
  );
  assert.equal(
    placeText({ kind: "staff", staff: clarinet }, score),
    "2 (Klarinette in A)",
  );
  assert.equal(
    placeText(
      { kind: "key", staff: staves[0], measure: 4, scope: "all" },
      score,
    ),
    "1 (Flöte), key signature",
  );
  const group = newGroup(1, 2, "bracket", staves);
  assert.equal(placeText({ kind: "group", group }, score), "1–2 (bracket)");
  assert.equal(placeText({ kind: "measure", measure: 4 }, score), "");
  const lower = [...staves, staff(), staff()];
  const harp = { ...newGroup(3, 4, "brace", lower), label: "Harfe" };
  assert.equal(
    placeText(
      { kind: "clef", staff: lower[3] },
      { staves: lower, groups: [harp] },
    ),
    "4 (Harfe), clef",
  );
  // The request's text leads back to the staves.
  assert.deepEqual(
    stavesNamed("Staff 2 (Klarinette in A), clef: Bass clef."),
    [2, 2],
  );
  assert.deepEqual(stavesNamed("Staves 1–2 (bracket): None."), [1, 2]);
});

test("a measure within its system is framed from its start, one that starts a system from the page's edge", () => {
  const at = (n: number, change = {}) => ({
    ...zone({ ulx: 300 * n, uly: 100, lrx: 300 * (n + 1), lry: 300 }),
    pb: n === 0,
    ...change,
  });
  const left = (zones: PageModel["zones"]) =>
    measureFrameOf([page({ zones })], { page: 0, zone: 2 }).frame.ulx;
  assert.equal(left([at(0), at(1), at(2)]), 590);
  assert.equal(left([at(0), at(1), at(2, { sb: true })]), 0);
});

test("a change names the score's key, or the first staff's that follows it where no staff prints the score's", () => {
  const trumpet = staff({
    label: "Trompete in B",
    transDiat: -1,
    transSemi: -2,
  });
  const drum = staff({ label: "Trommel", clefShape: "perc", clefLine: 3 });
  const horn = staff({ label: "Horn", keysig: "0" });
  const time = { meterCount: "3", meterUnit: "4", meterSym: "" };
  const state = (keysig: string, staffKeys?: Record<number, string>) => ({
    keysig,
    ...time,
    ...(staffKeys ? { staffKeys } : {}),
  });
  const shown = (keysig: string, staves: StaffModel[]) => {
    const { keysig: key, as } = printedKey(state(keysig), staves);
    return [key, as];
  };
  assert.deepEqual(shown("2f", [trumpet, drum]), ["0", "Trompete in B"]);
  assert.deepEqual(shown("2f", [drum, trumpet, staff()]), ["2f", ""]);
  assert.deepEqual(shown("2f", [drum]), ["2f", ""]);
  assert.deepEqual(shown("1f", [horn, trumpet]), ["1s", "Trompete in B"]);
  assert.deepEqual(shown("1f", [horn]), ["0", "Horn"]);
  // The horn has no key in any case.
  assert.deepEqual(shown("0", [horn, trumpet]), ["2s", "Trompete in B"]);
  assert.deepEqual(shown("2f", [{ ...trumpet, label: "" }]), ["0", "staff 1"]);
  // A staff the change gives the score's key prints it.
  assert.equal(
    printedKey(state("2f", { 1: "2f" }), [trumpet, drum]).keysig,
    "2f",
  );
  assert.equal(
    changeText(state("0"), { ...state("2f"), meterCount: "2" }, [
      trumpet,
      drum,
    ]),
    "None · 2/4",
  );
  assert.equal(changeText(state("0"), state("2f"), [staff()]), "2♭");
});
