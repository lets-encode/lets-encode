import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildFacsimileMei,
  DEFAULT_SCORE_DEF,
  parseFacsimileMei,
  staffKeysig,
  type PageModel,
  type ScoreDefModel,
  type StaffModel,
  type ZoneModel,
} from "../mei-facsimile.ts";
import { transcribedDefinitions } from "../omr-definitions.ts";
import {
  correctedLayoutJson,
  withLayoutSystems,
  type LayoutInstruments,
} from "../omr-layout.ts";
import { fifthsFor, keysigFor } from "../omr-musicxml.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";
import { omrRecord } from "./omr-record-fixture.ts";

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
  const record = omrRecord(
    pages.map(({ violin, cello }) =>
      staves(cello).map((box, k) => ({
        box,
        musicxml: staffXml([violin, cello][k]!),
      })),
    ),
  );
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

test("a later movement with a transposing staff has the key most staves sound in, which that staff follows", () => {
  // The cello part is a horn in F here: written a fifth higher, a sharp more.
  const { parsed, record, named } = piece([
    { violin: clef("G", 2) + key(0), cello: clef("G", 2) + key(1) },
    {
      zone: { division: "mdiv" },
      violin: clef("G", 2) + key(1),
      cello: clef("G", 2) + key(2),
    },
    { violin: clef("G", 2) + key(3), cello: clef("G", 2) + key(4) },
  ]);
  const horn = { transDiat: -4, transSemi: -7 };
  parsed.scoreDef.staves[1] = { ...parsed.scoreDef.staves[1], ...horn };
  for (const first of [0, 1]) {
    // The horn below the violin, then above it.
    if (first) {
      parsed.scoreDef.staves.reverse();
      named.instruments.reverse();
      record.pages.forEach((page) => page.staves.reverse());
      record.pages.forEach((page) =>
        page.staves.forEach((s, k) => {
          s.zone = `staff-zone-${page.n}-${k + 1}`;
          s.box = { ...s.box, ...parsed.pages[page.n - 1].staves![k] };
        }),
      );
      parsed.pages.forEach((pg) => {
        const [a, b] = pg.staves!;
        [a.staff, b.staff] = [b.staff, a.staff];
      });
    }
    const out = transcribedDefinitions(
      { ...parsed, movementDefs: {} },
      record,
      named,
    );
    const { scoreDef } = out[1];
    assert.equal(scoreDef.keysig, "1s", `horn at ${first ? 1 : 2}`);
    assert.deepEqual(
      scoreDef.staves.map((s) => s.keysig),
      [undefined, undefined],
    );
    // Both staves read the change, so the horn counts and moves with it.
    assert.deepEqual(out[2].change, { keysig: "3s" });
  }
});

test("a movement that starts within a system is read by the systems of the corrected layout, whatever breaks an encoding has", () => {
  const measures = (attributes: string[]) =>
    `<score-partwise version="3.1"><part id="P1">${attributes
      .map(
        (own) =>
          `<measure><attributes><divisions>1</divisions>${own}</attributes><note><rest measure="yes"/><duration>4</duration></note></measure>`,
      )
      .join("")}</part></score-partwise>`;
  // Two systems of three measures; the second movement starts with the second
  // measure of the second system.
  const zones: ZoneModel[] = Array.from({ length: 6 }, (_, i) => ({
    box: {
      ulx: 100 + (i % 3) * 300,
      uly: i < 3 ? 100 : 400,
      lrx: 400 + (i % 3) * 300,
      lry: i < 3 ? 300 : 600,
    },
    label: String(i + 1),
    pb: i === 0,
    sb: i === 3,
    ...(i === 4 ? { division: "mdiv" as const } : {}),
  }));
  const staves = [160, 460].map((uly) => ({
    ulx: 100,
    uly,
    lrx: 1000,
    lry: uly + 60,
    staff: "v",
  }));
  const pages: PageModel[] = [
    { image: "img/1.jpg", width: 1100, height: 1000, zones, staves },
  ];
  const violin = { ...DEFAULT_SCORE_DEF.staves[0], id: "v", label: "Violin" };
  const mei = buildFacsimileMei(
    {
      headXml: buildPieceHead(
        { title: "Solo", composer: "" },
        emptySourceMetadata(),
      ),
      scoreDef: { ...DEFAULT_SCORE_DEF, staves: [violin] },
      pages,
    },
    { withBreaks: true, emptyMeasures: true },
  );
  const opening = clef("G", 2) + key(0) + time(4, 4);
  const record = omrRecord([
    [
      { box: staves[0], musicxml: measures([opening, "", ""]) },
      {
        box: staves[1],
        musicxml: measures([opening, clef("C", 3) + key(2) + time(3, 4), ""]),
      },
    ],
  ]);
  const { named } = piece([{ violin: opening, cello: null }]);
  const corrected = correctedLayoutJson(pages);
  const read = (encoded: string) => {
    const parsed = parseFacsimileMei(encoded);
    parsed.pages[0].staves = staves;
    parsed.pages = withLayoutSystems(parsed.pages, corrected);
    const { scoreDef } = transcribedDefinitions(parsed, record, named)[4];
    return [
      scoreDef.staves[0].clefShape,
      scoreDef.keysig,
      `${scoreDef.meterCount}/${scoreDef.meterUnit}`,
    ];
  };
  const removed = mei.replace(/\s*<sb\b[^>]*\/>/, "");
  const added = mei.replace(/(?=<measure\b[^>]*xml:id="measure-2")/, "<sb/>");
  assert.notEqual(removed, mei);
  assert.notEqual(added, mei);
  for (const encoded of [mei, removed, added])
    assert.deepEqual(read(encoded), ["C", "2s", "3/4"]);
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

test("a change of key comes out as the staves print it, from any key to any other", () => {
  const KEYS = Array.from({ length: 15 }, (_, i) => i - 7);
  const { parsed, record, named } = piece([
    { violin: clef("G", 2), cello: clef("F", 4) },
    { violin: clef("G", 2), cello: clef("F", 4) },
  ]);
  const [plain, second] = parsed.scoreDef.staves;
  const clarinet = { ...second, transDiat: -1, transSemi: -2 };
  const proposed = (from: number, to: number, staves: StaffModel[]) => {
    const [, page] = record.pages;
    page.staves.forEach((staff, i) => {
      const written = staffKeysig(keysigFor(to), staves[i]);
      staff.musicxml = staffXml(key(fifthsFor(written)));
    });
    const scoreDef = { ...parsed.scoreDef, keysig: keysigFor(from), staves };
    return transcribedDefinitions({ ...parsed, scoreDef }, record, named)[1]
      ?.change.keysig;
  };
  for (const from of KEYS)
    for (const to of KEYS) {
      const expected = from === to ? undefined : keysigFor(to);
      const text = `${keysigFor(from)} to ${keysigFor(to)}`;
      assert.equal(proposed(from, to, [plain, second]), expected, text);
      assert.equal(
        proposed(from, to, [plain, clarinet]),
        expected,
        `${text}, with a clarinet`,
      );
      // Where all staves transpose, two keys of the score can be written alike;
      // the nearer one is taken.
      const alone = proposed(from, to, [clarinet, clarinet]);
      if (alone !== expected)
        assert.equal(
          staffKeysig(alone ?? keysigFor(from), clarinet),
          staffKeysig(keysigFor(to), clarinet),
          `${text}, clarinets alone`,
        );
    }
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
      ["Clarinet", "C", "2s", -2],
      ["Bass", "F", undefined, undefined],
    ],
  );
  // The clarinet sounds without sharps: of two staves the one that sounds as it
  // is written gives the score's key.
  assert.deepEqual(
    [def.keysig, def.meterCount, def.meterUnit],
    ["1s", "3", "4"],
  );
  assert.deepEqual(def.groups, groups);
});
