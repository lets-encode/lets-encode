import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildFacsimileMei,
  DEFAULT_SCORE_DEF,
  parseFacsimileMei,
  type PageModel,
  type ScoreDefModel,
  type ZoneModel,
} from "../mei-facsimile.ts";
import { transcribedDefinitions } from "../omr-definitions.ts";
import type { LayoutInstruments } from "../omr-layout.ts";
import type { OmrRecord } from "../omr-record.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";

const clef = (sign: string, line: number) =>
  `<clef><sign>${sign}</sign><line>${line}</line></clef>`;
const key = (fifths: number) => `<key><fifths>${fifths}</fifths></key>`;
const time = (beats: number, type: number) =>
  `<time><beats>${beats}</beats><beat-type>${type}</beat-type></time>`;
const staffXml = (attributes: string) =>
  `<score-partwise version="3.1"><part id="P1"><measure><attributes><divisions>1</divisions>${attributes}</attributes><note><rest measure="yes"/><duration>4</duration></note></measure></part></score-partwise>`;

const boxAt = (uly: number, staff: string) => ({
  ulx: 100,
  uly,
  lrx: 900,
  lry: uly + 60,
  staff,
});

// Pages of one measure and one system each, with a violin and a cello staff.
function piece(
  pages: { zone?: Partial<ZoneModel>; violin: string; cello: string | null }[],
) {
  const staves = (cello: string | null) => [
    boxAt(100, "v"),
    ...(cello === null ? [] : [boxAt(300, "c")]),
  ];
  const model: PageModel[] = pages.map(({ zone, cello }, p) => ({
    image: `img/${p + 1}.jpg`,
    width: 1000,
    height: 1000,
    zones: [
      {
        box: { ulx: 100, uly: 80, lrx: 900, lry: 400 },
        label: String(p + 1),
        pb: true,
        sb: false,
        ...zone,
      },
    ],
    staves: staves(cello),
  }));
  const scoreDef: ScoreDefModel = {
    ...DEFAULT_SCORE_DEF,
    staves: [
      { ...DEFAULT_SCORE_DEF.staves[0], id: "v", label: "Violin" },
      {
        ...DEFAULT_SCORE_DEF.staves[0],
        id: "c",
        label: "Cello",
        clefShape: "F",
        clefLine: 4,
      },
    ],
  };
  const mei = buildFacsimileMei(
    {
      headXml: buildPieceHead(
        { title: "Duo", composer: "" },
        emptySourceMetadata(),
      ),
      scoreDef,
      pages: model,
    },
    { withBreaks: true, emptyMeasures: true },
  );
  const parsed = parseFacsimileMei(mei);
  parsed.pages.forEach((pg, p) => (pg.staves = model[p].staves));
  const record: OmrRecord = {
    cropMargin: 0.9,
    staffPipeline: { name: "mzk-staff", version: "1" },
    staffModel: null,
    transcribed: "",
    pages: pages.map(({ violin, cello }, p) => ({
      n: p + 1,
      image: `img/${p + 1}.jpg`,
      staves: [violin, cello].flatMap((xml, k) =>
        xml === null
          ? []
          : [
              {
                zone: `staff-zone-${p + 1}-${k + 1}`,
                box: staves(cello)[k],
                musicxml: staffXml(xml),
                error: "",
              },
            ],
      ),
    })),
  };
  const named: LayoutInstruments = {
    fixed: true,
    groups: [],
    instruments: [
      ["v", "Violin"],
      ["c", "Cello"],
    ].map(([id, name]) => ({
      id: `i-${id}`,
      name,
      abbr: "",
      grand: false,
      parts: [],
      staves: [{ id, parts: [] }],
    })),
  };
  return { parsed, record, named };
}

test("changes of key and meter and later movements open with what is printed there", () => {
  const { parsed, record, named } = piece([
    {
      violin: clef("G", 2) + key(0) + time(4, 4),
      cello: clef("F", 4) + key(0) + time(4, 4),
    },
    // Only the key changes; the clefs are printed again at the new system.
    {
      violin: clef("G", 2) + key(-1),
      cello: clef("F", 4) + key(-1),
    },
    { violin: clef("G", 2) + key(-1), cello: clef("F", 4) + key(-1) },
    // The second movement opens without the cello.
    {
      zone: { division: "mdiv" },
      violin: clef("C", 3) + key(2) + time(3, 4),
      cello: null,
    },
  ]);
  const out = transcribedDefinitions(parsed, record, named);
  assert.deepEqual(Object.keys(out), ["1", "3"]);
  assert.deepEqual(out[1].change, { keysig: "1f" });
  const { scoreDef } = out[3];
  assert.deepEqual(
    [scoreDef.keysig, scoreDef.meterCount, scoreDef.meterUnit],
    ["2s", "3", "4"],
  );
  assert.deepEqual(
    scoreDef.staves.map((s) => [s.label, s.clefShape, s.clefLine]),
    [
      ["Violin", "C", 3],
      ["Cello", "F", 4],
    ],
  );
});

test("a change is proposed where more than half of the staves read it, whatever the score holds", () => {
  const both = (attributes: string) => ({
    violin: clef("G", 2) + attributes,
    cello: clef("F", 4) + attributes,
  });
  const { parsed, record, named } = piece([
    both(key(0) + time(4, 4)),
    // One staff alone is taken for a misreading.
    { violin: clef("G", 2) + key(3), cello: clef("F", 4) + key(0) },
    both(key(0) + time(6, 8)),
    // Nothing is printed, and the same again.
    both(""),
    both(key(0) + time(6, 8)),
    both(key(-2)),
  ]);
  const changes = (own?: typeof parsed.defChanges) =>
    Object.entries(
      transcribedDefinitions({ ...parsed, defChanges: own }, record, named),
    ).map(([i, { change }]) => [Number(i), change]);
  const proposed = [
    [2, { meterCount: "6", meterUnit: "8" }],
    [5, { keysig: "2f" }],
  ];
  assert.deepEqual(changes(), proposed);
  // A draft with other changes is proposed the same, so a removed one can be
  // told and used again.
  assert.deepEqual(changes({ 1: { keysig: "4s" } }), proposed);
});

test("a change of key is read from transposing staves too, and not from a staff with a key of its own", () => {
  const { parsed, record, named } = piece([
    { violin: clef("G", 2) + key(2), cello: clef("F", 4) + key(0) },
    { violin: clef("G", 2) + key(-1), cello: clef("F", 4) + key(0) },
  ]);
  // The violin's staff becomes a clarinet in B flat, two sharps above the
  // score's key; the cello's keeps no key signature.
  const [clarinet, plain] = parsed.scoreDef.staves;
  parsed.scoreDef.staves = [
    { ...clarinet, transDiat: -1, transSemi: -2 },
    { ...plain, keysig: "0" },
  ];
  const out = transcribedDefinitions(parsed, record, named);
  assert.deepEqual(out[1].change, { keysig: "3f" });
});

test("a movement read from the transcription keeps the names, transpositions and groups of the definition it is put over", () => {
  const { parsed, record, named } = piece([
    { violin: clef("G", 2) + key(0), cello: clef("F", 4) + key(0) },
    {
      zone: { division: "mdiv" },
      violin: clef("C", 3) + key(2) + time(3, 4),
      cello: clef("F", 4) + key(1),
    },
  ]);
  const { readOver } = transcribedDefinitions(parsed, record, named)[1];
  const groups = [
    {
      start: 1,
      end: 2,
      symbol: "bracket",
      label: "",
      barThru: true,
      oneInstrument: false,
    },
  ];
  const [violin, cello] = parsed.scoreDef.staves;
  const def = readOver!({
    ...parsed.scoreDef,
    staves: [
      { ...violin, label: "Clarinet", transDiat: -1, transSemi: -2 },
      { ...cello, label: "Bass", keysig: "2f" },
    ],
    groups,
  });
  assert.deepEqual(
    def.staves.map((s) => [s.label, s.clefShape, s.keysig, s.transSemi]),
    [
      ["Clarinet", "C", undefined, -2],
      ["Bass", "F", "1s", undefined],
    ],
  );
  assert.deepEqual(
    [def.keysig, def.meterCount, def.meterUnit],
    ["2s", "3", "4"],
  );
  assert.deepEqual(def.groups, groups);
});
