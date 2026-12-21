// Holds the MEI this app generates to the standard the campaign coordinator
// applies to a submission: valid against the pinned MEI schema, checked with
// the same code (scripts/mei-validate.ts). The other MEI tests assert on the
// strings emitted; these assert that the strings are MEI.
//
// The check needs the schema (downloaded) and the vendored library; the file
// fails at import when either is unavailable.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildBlankScoreMei,
  buildFacsimileMei,
  DEFAULT_SCORE_DEF,
  initialFacsimileModel,
  parseFacsimileMei,
} from "../mei-facsimile.ts";
import type { FacsimilePage, ScoreDefModel } from "../mei-facsimile.ts";
import {
  buildPieceHead,
  buildSourceHead,
  emptySourceMetadata,
} from "../source-metadata.ts";
import { filledSource as source } from "./source-fixture.ts";
import { recordContribution } from "../mei-provenance.ts";
import {
  instrumentScoreDef,
  nameUnit,
  NO_INSTRUMENTS,
  staffPlan,
  staffStates,
  systemScoreDef,
  type NamingPage,
} from "../instrument-naming.ts";
import { alignMeasures, mapStaves, readMeasures } from "../encoding-align.ts";
import { mergeEncoding } from "../encoding-merge.ts";
import { skeleton, upload } from "./encoding-fixture.ts";
import { mergeScoreDefinition } from "../segment-submission.ts";
import {
  loadMeiValidator,
  validateMei,
} from "../../../scripts/mei-validate.ts";

await loadMeiValidator();

const PAGES: FacsimilePage[] = [
  {
    image: "img/01.jpg",
    width: 2000,
    height: 2800,
    measures: [
      { ulx: 100, uly: 300, lrx: 400, lry: 600 },
      { ulx: 400, uly: 300, lrx: 700, lry: 600 },
      { ulx: 100, uly: 700, lrx: 500, lry: 1000 },
    ],
  },
  {
    image: "img/02.jpg",
    width: 2000,
    height: 2800,
    measures: [{ ulx: 100, uly: 300, lrx: 400, lry: 600 }],
  },
];

// Both stages of a score carrying the given header, as the campaign commits
// them: stage A at initialisation, stage C on the correction submission.
async function checkBothStages(headXml: string, label: string): Promise<void> {
  const model = { ...initialFacsimileModel(PAGES), headXml };
  for (const withBreaks of [false, true]) {
    const check = await validateMei(buildFacsimileMei(model, { withBreaks }));
    assert.ok(
      check.ok,
      `${label} at stage ${withBreaks ? "C" : "A"}: ${check.error}`,
    );
  }
}

test("a piece score validates when nothing about the source is known", async () => {
  const head = buildPieceHead(
    { title: "", composer: "" },
    emptySourceMetadata(),
  );
  await checkBothStages(head, "empty piece head");
});

test("repeats, endings and signs validate, an ending also across a page break", async () => {
  const model = {
    ...initialFacsimileModel(PAGES),
    headXml: buildSourceHead(source()),
  };
  const [a, b, c] = model.pages[0].zones;
  Object.assign(a, { rptStart: true, rptBoth: true, signs: ["segno"] });
  Object.assign(b, { ending: "1", rptEnd: true });
  Object.assign(c, { ending: "2", signs: ["fine", "toCoda"] });
  Object.assign(model.pages[1].zones[0], {
    ending: "2",
    signs: ["coda", "daCapo", "dalSegno"],
  });
  const check = await validateMei(
    buildFacsimileMei(model, { withBreaks: true }),
  );
  assert.ok(check.ok, `repeats and endings: ${check.error}`);
});

test("movements with named sections and the marks of a score definition change validate", async () => {
  const model = {
    ...initialFacsimileModel(PAGES),
    headXml: buildSourceHead(source()),
  };
  const [a, b, c] = model.pages[0].zones;
  Object.assign(a, { mdivName: "Allegro & <Presto>", sectionName: "A" });
  Object.assign(b, { ending: "1", defChange: true });
  Object.assign(c, {
    division: "section",
    sectionName: 'Trio "1"',
    ending: "1",
    defChange: true,
  });
  Object.assign(model.pages[1].zones[0], {
    division: "mdiv",
    mdivName: "Finale",
  });
  const mei = buildFacsimileMei(model, { withBreaks: true });
  assert.match(mei, /<section xml:id="section-1-2"/);
  assert.equal(
    (mei.match(/<scoreDef xml:id="scoredef-change-/g) ?? []).length,
    2,
  );
  const check = await validateMei(mei);
  assert.ok(check.ok, `movements and sections: ${check.error}`);
});

test("movements with staves of their own and changes of key and meter validate", async () => {
  const staff = DEFAULT_SCORE_DEF.staves[0];
  const model = {
    ...initialFacsimileModel(PAGES),
    headXml: buildSourceHead(source()),
    scoreDef: {
      ...DEFAULT_SCORE_DEF,
      keysig: "2s",
      meterCount: "3",
      staves: [staff, { ...staff, clefShape: "F", clefLine: 4 }],
    },
    movementDefs: {
      3: {
        ...DEFAULT_SCORE_DEF,
        keysig: "1f",
        meterSym: "common",
        staves: [staff, staff, { ...staff, clefShape: "F", clefLine: 4 }],
      },
    },
    defChanges: {
      1: { keysig: "3f", meterCount: "2", meterUnit: "4" },
      2: { keysig: "0", meterSym: "cut" },
    },
  };
  const [a, b, c] = model.pages[0].zones;
  Object.assign(a, { sectionName: "A" });
  Object.assign(b, { defChange: true });
  Object.assign(c, { division: "section", sectionName: "B", defChange: true });
  Object.assign(model.pages[1].zones[0], { division: "mdiv" });
  const mei = buildFacsimileMei(model, { withBreaks: true });
  assert.match(
    mei,
    /<scoreDef xml:id="scoredef-change-1" keysig="3f" meter.count="2" meter.unit="4"\/>/,
  );
  assert.match(
    mei,
    /<scoreDef xml:id="scoredef-change-2" keysig="0" meter.sym="cut"\/>/,
  );
  assert.match(mei, /<staff [^>]*n="3">/);
  const check = await validateMei(mei);
  assert.ok(check.ok, `score definitions: ${check.error}`);
});

test("a change of key restating the key of a transposing staff validates", async () => {
  const staff = DEFAULT_SCORE_DEF.staves[0];
  const model = {
    ...initialFacsimileModel(PAGES),
    headXml: buildSourceHead(source()),
    scoreDef: {
      ...DEFAULT_SCORE_DEF,
      keysig: "2s",
      staves: [staff, { ...staff, transDiat: -1, transSemi: -2 }],
    },
    defChanges: { 1: { keysig: "3f" }, 2: { meterSym: "cut" } },
  };
  const [, b, c] = model.pages[0].zones;
  Object.assign(b, { defChange: true });
  Object.assign(c, { defChange: true });
  const mei = buildFacsimileMei(model, { withBreaks: true });
  assert.match(
    mei,
    /<scoreDef xml:id="scoredef-change-1" keysig="3f">\s*<staffGrp xml:id="[^"]*">\s*<staffDef xml:id="[^"]*" n="2" keysig="1f"\/>\s*<\/staffGrp>\s*<\/scoreDef>/,
  );
  assert.match(mei, /<scoreDef xml:id="scoredef-change-2" meter.sym="cut"\/>/);
  assert.equal(
    buildFacsimileMei(parseFacsimileMei(mei), { withBreaks: true }),
    mei,
  );
  const check = await validateMei(mei);
  assert.ok(check.ok, `key change with a transposing staff: ${check.error}`);

  // A score definition task's score keeps every xml:id once.
  const merged = mergeScoreDefinition(
    mei,
    buildFacsimileMei(
      {
        ...parseFacsimileMei(mei),
        scoreDef: { ...model.scoreDef, staves: [staff, staff, staff] },
      },
      { withBreaks: true },
    ),
    "mdiv-1",
  );
  const mergedCheck = await validateMei(merged);
  assert.ok(mergedCheck.ok, `score definition task: ${mergedCheck.error}`);
});

test("a score carrying the source header validates", async () => {
  await checkBothStages(buildSourceHead(source()), "source head");
  await checkBothStages(
    buildSourceHead(emptySourceMetadata()),
    "empty source head",
  );
});

test("a piece score validates with its creation recorded", async () => {
  const head = buildPieceHead(
    {
      title: "Sonata No. 1",
      composer: "L. van Beethoven",
      editor: "C. Czerny",
      lyricist: "J. W. von Goethe",
      contributors: [{ name: "B. Engraver", role: "engraver" }],
      note: "First movement only.",
      license: "CC BY 4.0",
    },
    source(),
    { creator: "octocat", date: "2026-08-10" },
  );
  await checkBothStages(head, "piece head with origin");
});

test("a score still validates after a contribution is recorded", async () => {
  const contribution = {
    name: "octocat",
    message: "Encode page 3.",
    isodate: "2026-08-10",
    application: "mei-friend",
  };
  // A piece score's header (appInfo and revisionDesc present)…
  const pieceHead = buildPieceHead(
    { title: "Sonata No. 1", composer: "L. van Beethoven" },
    source(),
    { creator: "owner", date: "2026-08-09" },
  );
  const model = { ...initialFacsimileModel(PAGES), headXml: pieceHead };
  const recorded = recordContribution(buildFacsimileMei(model), contribution);
  const check = await validateMei(recorded);
  assert.ok(check.ok, `piece score with contribution: ${check.error}`);
  // …and one whose header has neither, so both blocks are created.
  const bareModel = {
    ...initialFacsimileModel(PAGES),
    headXml: buildSourceHead(source()),
  };
  const bare = recordContribution(buildFacsimileMei(bareModel), contribution);
  const bareCheck = await validateMei(bare);
  assert.ok(bareCheck.ok, `bare score with contribution: ${bareCheck.error}`);
});

test("preserved markup keeps the header valid, wherever it belongs", async () => {
  // <manifestationList> has a fixed position among <meiHead>'s children, so a
  // preserved sibling on either side of it must end up on the right side.
  const head = buildSourceHead({
    ...source(),
    extraHeadXml:
      "<encodingDesc>\n      <projectDesc><p>Encoded for a study.</p></projectDesc>\n   </encodingDesc>\n" +
      '   <revisionDesc><change n="1"><changeDesc><p>Created.</p></changeDesc></change></revisionDesc>',
  });
  await checkBothStages(head, "source head with preserved markup");
});

test("a score rebuilt around a submitted score definition validates", async () => {
  // Both builders, as the score-setup submission rebuilds them: multiple
  // staves with labels and clefs, a key signature and a meter.
  const plain = { clefDis: "", clefDisPlace: "", lines: 5, notationType: "" };
  const scoreDef: ScoreDefModel = {
    staves: [
      { clefShape: "G", clefLine: 2, ...plain, label: "Violino" },
      { clefShape: "C", clefLine: 3, ...plain, label: "Viola" },
      { clefShape: "F", clefLine: 4, ...plain, label: "Violoncello & Basso" },
    ],
    groups: [],
    keysig: "3f",
    meterCount: "3",
    meterUnit: "8",
    meterSym: "",
  };
  const head = buildPieceHead(
    {
      title: "Sonata No. 1",
      composer: "L. van Beethoven",
      license: "CC BY 4.0",
    },
    source(),
  );
  const model = { ...initialFacsimileModel(PAGES), headXml: head, scoreDef };
  for (const withBreaks of [false, true]) {
    const check = await validateMei(buildFacsimileMei(model, { withBreaks }));
    assert.ok(
      check.ok,
      `set-up facsimile score at stage ${withBreaks ? "C" : "A"}: ${check.error}`,
    );
  }
  for (const pages of [0, 2]) {
    const check = await validateMei(buildBlankScoreMei(head, pages, scoreDef));
    assert.ok(
      check.ok,
      `set-up blank score with ${pages} pages: ${check.error}`,
    );
  }
  // A symbol signature validates too.
  const cut = {
    ...scoreDef,
    meterCount: "2",
    meterUnit: "2",
    meterSym: "cut",
  };
  const check = await validateMei(buildBlankScoreMei(head, 0, cut));
  assert.ok(check.ok, `set-up blank score with cut time: ${check.error}`);
  // Grouped, displaced, percussion and tablature staves validate.
  const rich: ScoreDefModel = {
    ...scoreDef,
    staves: [
      { ...plain, clefShape: "G", clefLine: 2, label: "Piano" },
      { ...plain, clefShape: "F", clefLine: 4, label: "" },
      {
        ...plain,
        clefShape: "G",
        clefLine: 2,
        clefDis: "8",
        clefDisPlace: "below",
        label: "Tenore",
      },
      { ...plain, clefShape: "perc", clefLine: 3, lines: 1, label: "Drums" },
      {
        ...plain,
        clefShape: "G",
        clefLine: 2,
        label: "Clarinetto in B",
        transDiat: -1,
        transSemi: -2,
      },
      {
        ...plain,
        clefShape: "TAB",
        clefLine: 3,
        lines: 6,
        notationType: "tab.guitar",
        label: "Guitar",
      },
      {
        ...plain,
        clefShape: "TAB",
        clefLine: 3,
        lines: 6,
        notationType: "tab.lute.french",
        label: "",
      },
    ],
    groups: [
      {
        start: 1,
        end: 2,
        symbol: "brace",
        label: "Piano",
        barThru: true,
        oneInstrument: true,
      },
      {
        start: 4,
        end: 7,
        symbol: "bracket",
        label: "",
        barThru: false,
        oneInstrument: false,
      },
      {
        start: 4,
        end: 5,
        symbol: "brace",
        label: "",
        barThru: true,
        oneInstrument: false,
      },
    ],
  };
  const richCheck = await validateMei(buildBlankScoreMei(head, 0, rich));
  assert.ok(
    richCheck.ok,
    `set-up blank score with groups, unpitched and transposed staves: ${richCheck.error}`,
  );
});

test("an optimized score with a resting, unprinted staff validates", async () => {
  // What a page draft writes into a system that prints staff 2 only.
  const plain = {
    clefDis: "",
    clefDisPlace: "",
    lines: 5,
    notationType: "",
    label: "",
  };
  const scoreDef: ScoreDefModel = {
    staves: [
      { ...plain, clefShape: "G", clefLine: 2 },
      { ...plain, clefShape: "F", clefLine: 4 },
    ],
    groups: [],
    keysig: "0",
    meterCount: "4",
    meterUnit: "4",
    meterSym: "",
  };
  const zone = (uly: number, pb: boolean) => ({
    box: { ulx: 100, uly, lrx: 900, lry: uly + 300 },
    label: String(uly),
    pb,
    sb: !pb,
  });
  const mei = buildFacsimileMei(
    {
      headXml: buildPieceHead(
        {
          title: "Sonata No. 1",
          composer: "L. van Beethoven",
          license: "CC BY 4.0",
        },
        source(),
      ),
      scoreDef,
      pages: [
        {
          image: "img/01.jpg",
          width: 1000,
          height: 1000,
          zones: [zone(0, true), zone(500, false)],
          staves: [
            { ulx: 100, uly: 20, lrx: 900, lry: 80 },
            { ulx: 100, uly: 180, lrx: 900, lry: 240 },
            { ulx: 100, uly: 600, lrx: 900, lry: 660 },
          ],
        },
      ],
    },
    { withBreaks: true, emptyMeasures: true },
  );
  assert.match(mei, /<scoreDef[^>]* optimize="true"/);
  const drafted = mei.replace(
    /(<measure[^>]* n="500"[^>]*>)[\s\S]*?(<\/measure>)/,
    '$1<staff n="1"><layer n="1"><mRest/></layer></staff><staff n="2"><layer n="1"><mRest/></layer></staff>$2',
  );
  assert.notEqual(drafted, mei);
  const check = await validateMei(drafted);
  assert.ok(check.ok, `score with a reduced system: ${check.error}`);
});

test("a key change restating a transposing staff's own key validates", async () => {
  // What a page draft writes before the measure where the key changes.
  const plain = { clefDis: "", clefDisPlace: "", lines: 5, notationType: "" };
  const scoreDef: ScoreDefModel = {
    staves: [
      { ...plain, clefShape: "G", clefLine: 2, label: "Flauto" },
      {
        ...plain,
        clefShape: "G",
        clefLine: 2,
        label: "Clarinetto in A",
        transDiat: -2,
        transSemi: -3,
      },
    ],
    groups: [],
    keysig: "3s",
    meterCount: "4",
    meterUnit: "4",
    meterSym: "",
  };
  const head = buildPieceHead(
    {
      title: "Sonata No. 1",
      composer: "L. van Beethoven",
      license: "CC BY 4.0",
    },
    source(),
  );
  const mei = buildBlankScoreMei(head, 2, scoreDef);
  const measures = [...mei.matchAll(/<measure\b/g)];
  assert.ok(measures.length >= 2);
  const at = measures[1].index!;
  const changed =
    mei.slice(0, at) +
    '<scoreDef><keySig sig="4s"/><staffGrp><staffDef n="2"><keySig sig="1s"/></staffDef></staffGrp></scoreDef>' +
    mei.slice(at);
  const check = await validateMei(changed);
  assert.ok(check.ok, `key change with a transposing staff: ${check.error}`);
});

test("a document carrying a DOCTYPE declaration is rejected outright", async () => {
  // The rejection happens before the schema check.
  const check = await validateMei(
    '<?xml version="1.0"?>\n<!DOCTYPE mei [<!ENTITY x "y">]>\n<mei/>',
  );
  assert.equal(check.ok, false);
  assert.match(check.error, /DOCTYPE/);
});

test("named instruments validate: parts, layers, a brace, harps without a bracket, hidden staves and a system's staff changes", async () => {
  let r = nameUnit(NO_INSTRUMENTS, 1, "Flöte", "I");
  let named = r.named;
  const ids: (string | undefined)[] = [...r.staves];
  for (const [size, name, parts] of [
    [1, "Flöte", "II"],
    [2, "Harfe", "1"],
    [2, "Harfe", "2"],
    [2, "Klavier", ""],
    [1, "Flöte", "I.II"],
    [2, "Klavier", ""],
  ] as const) {
    r = nameUnit(named, size, name, parts);
    named = r.named;
    ids.push(...r.staves);
  }
  // System 1: Flöte I, Flöte II, Harfe 1, Harfe 2, Klavier; system 2:
  // Flöte I.II, Klavier.
  const box = (uly: number) => ({ ulx: 100, uly, lrx: 900, lry: uly + 60 });
  const ys = [100, 200, 300, 400, 500, 600, 700, 800, 1000, 1100, 1200];
  const grand = (a: number, b: number) => ({
    ulx: 90,
    uly: ys[a] - 10,
    lrx: 900,
    lry: ys[b] + 70,
  });
  const page: NamingPage = {
    zones: [
      {
        box: { ulx: 100, uly: 80, lrx: 900, lry: 880 },
        label: "1",
        pb: true,
        sb: false,
      },
      {
        box: { ulx: 100, uly: 980, lrx: 900, lry: 1280 },
        label: "2",
        pb: false,
        sb: true,
      },
    ],
    staves: ys.map((y, i) => ({ ...box(y), staff: ids[i] })),
    grandstaves: [grand(2, 3), grand(4, 5), grand(6, 7), grand(9, 10)],
  };
  const plan = staffPlan(named, [page]);
  const change = systemScoreDef(plan, staffStates(plan), 1);
  assert.match(change, /visible="false"/);
  const model = {
    ...initialFacsimileModel(PAGES),
    headXml: buildSourceHead(source()),
  };
  const mei = buildFacsimileMei(
    {
      ...model,
      scoreDef: instrumentScoreDef(named, DEFAULT_SCORE_DEF, [page]),
    },
    { withBreaks: true },
  );
  // The second system's changes, before the score's second measure.
  const second = mei.indexOf("<measure", mei.indexOf("</measure>"));
  const check = await validateMei(
    mei.slice(0, second) + change + mei.slice(second),
  );
  assert.ok(check.ok, `named instruments: ${check.error}`);
});

test("an uploaded encoding merged into a layout skeleton is valid MEI", async () => {
  const layout = skeleton([2, 2], 2, { 1: { rptEnd: true } });
  const fileMei = upload(
    `<measure n="1"><staff n="1"><layer n="1"><note xml:id="a" pname="c" oct="4" dur="2"/></layer></staff>` +
      `<staff n="2"><layer n="1"/></staff><slur startid="#a" endid="#b"/><dynam staff="1" tstamp="1">p</dynam></measure>` +
      `<measure n="2" right="rptend"><staff n="1"><layer n="1"><note xml:id="b" pname="d" oct="4" dur="2"/></layer></staff>` +
      `<staff n="2"><layer n="1"><rest dur="2"/></layer></staff></measure>` +
      `<sb/><scoreDef meter.count="2" meter.unit="4"/>` +
      `<measure n="3"><staff n="1"><layer n="1"><multiRest num="2"/></layer></staff><staff n="2"><layer n="1"><multiRest num="2"/></layer></staff></measure>`,
    `<scoreDef keysig="1s" meter.count="3" meter.unit="4"><staffGrp><staffDef n="1" lines="5" clef.shape="G" clef.line="2"/><staffDef n="2" lines="5" clef.shape="F" clef.line="4"/></staffGrp></scoreDef>`,
  );
  const result = mergeEncoding(
    layout,
    fileMei,
    alignMeasures(readMeasures(layout), readMeasures(fileMei)),
    mapStaves(["G2", "F4"], 2),
    2,
  );
  assert.deepEqual(result.filled, [0, 1, 2, 3]);
  const check = await validateMei(result.mei);
  assert.ok(check.ok, `merged encoding: ${check.error}`);
});
