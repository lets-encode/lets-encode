import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SCORE_DEF,
  type PageModel,
  type ScoreDefModel,
} from "../mei-facsimile.ts";
import type { OmrRecord } from "../omr-record.ts";
import {
  clefsAt,
  openingClefs,
  pieceStaves,
  scoreMeasures,
  stavesBetween,
} from "../omr-timeline.ts";

const G = "<clef><sign>G</sign><line>2</line></clef>";
const F = "<clef><sign>F</sign><line>4</line></clef>";
const C3 = "<clef><sign>C</sign><line>3</line></clef>";
const staffXml = (clef: string, notes = "") =>
  `<score-partwise version="3.1"><part id="P1"><measure><attributes><divisions>1</divisions>${clef}</attributes>${notes}<note><rest measure="yes"/><duration>4</duration></note></measure></part></score-partwise>`;
const e4 =
  "<note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration></note>";

/** Pages of one system each, with one staff box per system: `clefs[p]` is the clef page p+1's staff reads. */
function piece(clefs: string[]) {
  const box = { ulx: 100, uly: 100, lrx: 900, lry: 160 };
  const pages: PageModel[] = clefs.map((_, p) => ({
    image: `img/${p + 1}.jpg`,
    width: 1000,
    height: 1000,
    zones: [
      {
        box: { ulx: 100, uly: 80, lrx: 900, lry: 180 },
        label: String(p + 1),
        pb: true,
        sb: false,
      },
    ],
    staves: [box],
  }));
  const record: OmrRecord = {
    cropMargin: 0.9,
    staffPipeline: { name: "mzk-staff", version: "1" },
    staffModel: null,
    transcribed: "",
    pages: clefs.map((clef, p) => ({
      n: p + 1,
      image: `img/${p + 1}.jpg`,
      staves: [
        {
          zone: `staff-zone-${p + 1}-1`,
          box,
          musicxml: staffXml(clef, e4),
          error: "",
        },
      ],
    })),
  };
  return { pages, record };
}
const PLACED = Array.from({ length: 4 }, () => new Map([[0, 1]]));
const def = (clefShape: string, clefLine: number): ScoreDefModel => ({
  ...DEFAULT_SCORE_DEF,
  staves: [{ ...DEFAULT_SCORE_DEF.staves[0], clefShape, clefLine }],
});

test("the clef in force at a page start carries the changes of the pages before it", () => {
  const { pages, record } = piece([F, C3, C3, G]);
  const parsed = { pages, scoreDef: def("F", 4) };
  const staves = pieceStaves(parsed, record, PLACED);
  assert.deepEqual(
    [0, 1, 2, 3].map((at) =>
      clefsAt(parsed, staves, scoreMeasures(parsed), at),
    ),
    [["F4"], ["F4"], ["C3"], ["C3"]],
  );
});

test("a clef correction applies across pages until the first clef read as something else", () => {
  // Read as treble, printed in bass; the third page really changes to alto; the fourth returns to the misread clef.
  const { pages, record } = piece([G, G, C3, G]);
  const fix = [{ staff: 1, read: "G2", corrected: "F4" }];
  const parsed = { pages, scoreDef: def("F", 4) };
  const staves = pieceStaves(parsed, record, PLACED, fix);
  const first = (p: number) =>
    /<clef>[\s\S]*?<\/clef>/.exec(staves[p].transcriptions[0][0]!)![0];
  assert.deepEqual([0, 1, 2, 3].map(first), [F, F, C3, G]);
  // The corrected pages have their notes moved: E4 on the bottom line is G2.
  assert.match(
    staves[1].transcriptions[0][0]!,
    /<step>G<\/step><octave>2<\/octave>/,
  );
  assert.match(
    staves[3].transcriptions[0][0]!,
    /<step>E<\/step><octave>4<\/octave>/,
  );
  // The entries themselves keep what the model read.
  assert.match(staves[1].entries[0][0]!.musicxml!, /<sign>G<\/sign>/);
});

test("each score staff opens with the clef of the first box placed on it, as read", () => {
  const { pages, record } = piece([C3, G]);
  const parsed = { pages, scoreDef: def("F", 4) };
  assert.deepEqual(openingClefs(pieceStaves(parsed, record, PLACED), 1), [
    "C3",
  ]);
  // A staff no transcribed box shows has none.
  record.pages[0].staves[0].musicxml = null;
  record.pages[1].staves[0].musicxml = null;
  assert.deepEqual(openingClefs(pieceStaves(parsed, record, PLACED), 1), [
    null,
  ]);
});

test("a box the record describes with another box has no entry", () => {
  const { pages, record } = piece([G]);
  record.pages[0].staves[0].box = { ulx: 100, uly: 100, lrx: 900, lry: 161 };
  const parsed = { pages, scoreDef: def("G", 2) };
  const [page] = pieceStaves(parsed, record, PLACED);
  assert.equal(page.entries[0][0], null);
  assert.equal(page.transcriptions[0][0], null);
});

test("a run of measures takes its staves, clefs, key and meter from its movement", () => {
  const { pages, record } = piece([G, C3, F, F]);
  const zones = pages.map((page) => page.zones[0]);
  zones[2].division = "mdiv";
  zones[3].defChange = true;
  const finale = { ...def("G", 2), keysig: "1f" };
  const parsed = {
    pages,
    scoreDef: { ...def("G", 2), keysig: "2s" },
    movementDefs: { 2: finale },
    defChanges: { 3: { keysig: "3f" } },
  };
  const measures = scoreMeasures(parsed);
  assert.deepEqual(
    measures.map((m) => [m.movement, m.signatures.fifths]),
    [
      [0, 2],
      [0, 2],
      [2, -1],
      [2, -3],
    ],
  );
  const staves = pieceStaves(parsed, record, PLACED);
  const clefs = [0, 1, 2, 3].map((at) => clefsAt(parsed, staves, measures, at));
  // The second movement starts from its own definition, not from the clef before it.
  assert.deepEqual(clefs, [["G2"], ["G2"], ["G2"], ["F4"]]);
  const parts = stavesBetween(parsed, staves, measures, 1, 3);
  assert.deepEqual(
    parts.map((p) => [p.staves.page, p.systems[0].from, p.systems[0].opens]),
    [
      [2, 1, true],
      [3, 2, true],
    ],
  );
  assert.deepEqual(
    parts.map((p) => p.given[0][0].fifths),
    [2, -1],
  );
});

test("a staff box that starts later than its system is read from its first measure on", () => {
  const { pages, record } = piece([G, G]);
  // Page 2 has three measures, its staff box the last two of them.
  const zone = (ulx: number, label: string, pb = false) => ({
    box: { ulx, uly: 80, lrx: ulx + 200, lry: 180 },
    label,
    pb,
    sb: false,
  });
  pages[1].zones = [zone(100, "2", true), zone(300, "3"), zone(500, "4")];
  const box = { ulx: 310, uly: 100, lrx: 700, lry: 160 };
  pages[1].staves = [box];
  record.pages[1].staves[0].box = box;
  record.pages[1].staves[0].musicxml = staffXml(G, e4).replace(
    "</part>",
    "<measure><note><rest/></note></measure></part>",
  );
  const parsed = { pages, scoreDef: def("G", 2) };
  const measures = scoreMeasures(parsed);
  const staves = pieceStaves(parsed, record, PLACED);
  assert.deepEqual(
    staves.map((s) => s.starts),
    [[[0]], [[1]]],
  );
  const [part] = stavesBetween(parsed, staves, measures, 1, 4);
  assert.deepEqual(part.systems, [
    { system: 0, from: 1, opens: true, boxes: 3, transcribed: [2], late: [2] },
  ]);
  const [before] = stavesBetween(parsed, staves, measures, 1, 2);
  assert.equal(before.staves.transcriptions[0][0], null);
  const [from] = stavesBetween(parsed, staves, measures, 2, 3);
  assert.match(from.staves.transcriptions[0][0]!, /<step>E<\/step>/);
});
