import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SCORE_DEF,
  type PageModel,
  type ScoreDefModel,
} from "../mei-facsimile.ts";
import type { LayoutInstruments } from "../omr-layout.ts";
import { namedPieceStaves, pageChecks } from "../omr-page-checks.ts";
import { staffPlan } from "../instrument-naming.ts";
import { omrRecord } from "./omr-record-fixture.ts";

const G = "<clef><sign>G</sign><line>2</line></clef>";
const F = "<clef><sign>F</sign><line>4</line></clef>";
const staffXml = (clef: string, key = "") =>
  `<score-partwise version="3.1"><part id="P1"><measure><attributes><divisions>1</divisions>${key}${clef}</attributes><note><rest measure="yes"/><duration>4</duration></note></measure></part></score-partwise>`;

const named: LayoutInstruments = {
  instruments: [
    {
      id: "a",
      name: "Flöte",
      abbr: "",
      grand: false,
      parts: [],
      staves: [{ id: "a-1", parts: [] }],
    },
    {
      id: "b",
      name: "Horn",
      abbr: "",
      grand: false,
      parts: [],
      staves: [{ id: "b-1", parts: [] }],
    },
    {
      id: "v",
      name: "Violine",
      abbr: "",
      grand: false,
      parts: [{ name: "I" }, { name: "II" }],
      staves: [
        { id: "v-1", parts: [0, 1] },
        { id: "v-2", parts: [0] },
        { id: "v-3", parts: [1] },
      ],
    },
  ],
  groups: [],
  fixed: true,
};
/** The pages' staff plan, and a score definition of its staves. */
function planned(pages: PageModel[]) {
  const plan = staffPlan(named, pages);
  const scoreDef: ScoreDefModel = {
    ...DEFAULT_SCORE_DEF,
    staves: plan.staves.map((s) => ({
      ...DEFAULT_SCORE_DEF.staves[0],
      id: s.id,
    })),
  };
  return { plan, scoreDef };
}

/** Pages of one system each: per page, each staff box's staff id and what it reads. */
function piece(systems: { staff?: string; xml: string }[][]) {
  const box = (i: number) => ({
    ulx: 100,
    uly: 100 + i * 100,
    lrx: 900,
    lry: 160 + i * 100,
  });
  const pages: PageModel[] = systems.map((staves, p) => ({
    image: `img/${p + 1}.jpg`,
    width: 1000,
    height: 1000,
    zones: [
      {
        box: { ulx: 100, uly: 80, lrx: 900, lry: 180 + staves.length * 100 },
        label: String(p + 1),
        pb: true,
        sb: false,
      },
    ],
    staves: staves.map((s, i) => ({ ...box(i), staff: s.staff })),
  }));
  const record = omrRecord(
    systems.map((staves) =>
      staves.map((s, i) => ({ box: box(i), musicxml: s.xml })),
    ),
  );
  return { pages, record };
}

test("each staff box is placed on its instrument's score staff in the system; a box without a name on none", () => {
  const { pages, record } = piece([
    [
      { staff: "a-1", xml: staffXml(G) },
      { staff: "v-1", xml: staffXml(G) },
    ],
    [
      { staff: "v-2", xml: staffXml(G) },
      { xml: staffXml(G) },
      { staff: "b-1", xml: staffXml(G) },
    ],
  ]);
  // Flöte, Horn and one violin staff: Violine prints one staff at once.
  const { plan, scoreDef } = planned(pages);
  assert.deepEqual(
    plan.staves.map((s) => s.id),
    ["a-staff1", "b-staff1", "v-staff1"],
  );
  const staves = namedPieceStaves({ pages, scoreDef }, record, plan);
  assert.deepEqual(
    staves.map((p) => p.assigned),
    [[[1, 3]], [[3, 0, 2]]],
  );
});

test("pageChecks: an instrument first named, one on other staves, a clef change", () => {
  const { pages, record } = piece([
    [
      { staff: "a-1", xml: staffXml(G) },
      { staff: "v-1", xml: staffXml(G) },
    ],
    [
      { staff: "a-1", xml: staffXml(G) },
      { staff: "b-1", xml: staffXml(G) },
      { staff: "v-2", xml: staffXml(G) },
      { staff: "v-3", xml: staffXml(G) },
    ],
    [
      { staff: "a-1", xml: staffXml(F) },
      { staff: "b-1", xml: staffXml(G) },
      { staff: "v-2", xml: staffXml(G) },
      { staff: "v-3", xml: staffXml(G) },
    ],
  ]);
  const { plan, scoreDef } = planned(pages);
  const staves = namedPieceStaves({ pages, scoreDef }, record, plan);
  assert.deepEqual(
    pageChecks(
      staves,
      plan,
      new Map([
        [1, { systems: [0], clefs: [] }],
        [2, { systems: [0], clefs: [] }],
        [3, { systems: [0], clefs: [0] }],
      ]),
    ),
    [
      [],
      [
        "First named on this page: Horn.",
        "On other staves than in the system before: Violine.",
      ],
      ["The clef changes on Flöte."],
    ],
  );
  // Nothing is reported of a system or page outside the segment.
  assert.deepEqual(
    pageChecks(
      staves,
      plan,
      new Map([
        [1, { systems: [0], clefs: [0] }],
        [2, { systems: [], clefs: [] }],
      ]),
    ),
    [["The clef changes on Flöte."], [], []],
  );
});

test("a staff read in another clef than the score definition's is read in the definition's", () => {
  const e4 =
    "<note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration></note>";
  const withNote = (clef: string) =>
    staffXml(clef).replace("<note>", `${e4}<note>`);
  const { pages, record } = piece([
    [
      { staff: "a-1", xml: withNote(G) },
      { staff: "v-1", xml: withNote(G) },
    ],
    [
      { staff: "a-1", xml: withNote(G) },
      { staff: "v-1", xml: withNote(G) },
    ],
  ]);
  // The definition has the shared violin staff in the bass clef.
  const { plan, scoreDef } = planned(pages);
  const def: ScoreDefModel = {
    ...scoreDef,
    staves: scoreDef.staves.map((s) =>
      s.id === "v-staff1" ? { ...s, clefShape: "F", clefLine: 4 } : s,
    ),
  };
  const parsed = { pages, scoreDef: def };
  const staves = namedPieceStaves(parsed, record, plan);
  for (const p of staves) {
    assert.match(p.transcriptions[0][1]!, /<sign>F<\/sign>/);
    // E4 on the bottom line of a treble staff is G2 in the bass clef.
    assert.match(p.transcriptions[0][1]!, /<step>G<\/step><octave>2<\/octave>/);
    assert.match(p.transcriptions[0][0]!, /<step>E<\/step><octave>4<\/octave>/);
  }
});

test("a clef change after a line read without a clef is no misread clef", () => {
  const d3 =
    "<note><pitch><step>D</step><octave>3</octave></pitch><duration>4</duration></note>";
  const bass = `<score-partwise version="3.1"><part id="P1"><measure><attributes><divisions>1</divisions></attributes>${d3}</measure><measure><attributes><clef><sign>C</sign><line>4</line></clef></attributes>${d3}</measure></part></score-partwise>`;
  const { pages, record } = piece([
    [{ staff: "a-1", xml: bass }],
    [{ staff: "a-1", xml: staffXml(F) }],
  ]);
  const { plan, scoreDef } = planned(pages);
  const def: ScoreDefModel = {
    ...scoreDef,
    staves: [{ ...scoreDef.staves[0], clefShape: "F", clefLine: 4 }],
  };
  const [first] = namedPieceStaves({ pages, scoreDef: def }, record, plan);
  assert.equal(first.transcriptions[0][0], bass);
});

test("a staff the score definition gives a percussion clef is read as one, whichever clef each system is read in", () => {
  const withNote = (clef: string, step: string, octave: number) =>
    staffXml(clef).replace(
      "<note>",
      `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>1</duration></note><note>`,
    );
  // The middle line, read in the bass and in the treble clef.
  const { pages, record } = piece([
    [{ staff: "a-1", xml: withNote(F, "D", 3) }],
    [{ staff: "a-1", xml: withNote(G, "B", 4) }],
  ]);
  const { plan, scoreDef } = planned(pages);
  const def: ScoreDefModel = {
    ...scoreDef,
    staves: [{ ...scoreDef.staves[0], clefShape: "perc", clefLine: 3 }],
  };
  for (const p of namedPieceStaves({ pages, scoreDef: def }, record, plan)) {
    const [[xml]] = p.transcriptions;
    assert.match(xml!, /<sign>percussion<\/sign>/);
    assert.match(
      xml!,
      /<unpitched><display-step>B<\/display-step><display-octave>4</,
    );
    assert.doesNotMatch(xml!, /<pitch>|<sign>[FG]</);
  }
});
