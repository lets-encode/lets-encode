import { test } from "node:test";
import assert from "node:assert/strict";

import {
  holdsEncoding,
  insertPageDraft,
  type UnprintedStaff,
} from "../omr-draft.ts";
import {
  buildFacsimileMei,
  DEFAULT_SCORE_DEF,
  type ZoneModel,
} from "../mei-facsimile.ts";

const HEAD =
  "   <meiHead><fileDesc><titleStmt><title>t</title></titleStmt><pubStmt/></fileDesc></meiHead>";
const box = (i: number, s: number) => ({
  ulx: i * 100,
  uly: s * 300,
  lrx: i * 100 + 90,
  lry: s * 300 + 250,
});

/** A two-page skeleton: page 1 has systems of `counts` measures, page 2 one measure. */
function skeleton(counts: number[], staffCount = 2): string {
  let label = 0;
  const zones: ZoneModel[] = counts.flatMap((c, s) =>
    Array.from({ length: c }, (_, i) => ({
      box: box(i, s),
      label: String(++label),
      pb: s === 0 && i === 0,
      sb: i === 0 && s > 0,
    })),
  );
  const scoreDef = {
    ...DEFAULT_SCORE_DEF,
    staves: Array.from(
      { length: staffCount },
      () => DEFAULT_SCORE_DEF.staves[0],
    ),
  };
  return buildFacsimileMei(
    {
      headXml: HEAD,
      scoreDef,
      pages: [
        { image: "img/01.jpg", width: 1000, height: 2000, zones },
        {
          image: "img/02.jpg",
          width: 1000,
          height: 2000,
          zones: [
            {
              box: box(0, 0),
              label: String(++label),
              pb: true,
              sb: false,
            },
          ],
        },
      ],
    },
    { withBreaks: true, emptyMeasures: true },
  );
}

/** A converted page as verovio would emit it: measures with staves, a slur as a control event. */
function converted(measures: number, staves = 2): string {
  const staff = (n: number, m: number) =>
    `<staff n="${n}"><layer n="1"><note xml:id="n${m}-${n}" pname="c" oct="4" dur="4"/></layer></staff>`;
  return (
    "<mei><music><body><mdiv><score><section>" +
    Array.from(
      { length: measures },
      (_, m) =>
        `<measure n="${m + 1}">${Array.from({ length: staves }, (_, n) => staff(n + 1, m + 1)).join("")}<slur startid="#n${m + 1}-1" endid="#n${m + 1}-2"/></measure>`,
    ).join("") +
    "</section></score></mdiv></body></music></mei>"
  );
}

/** Per system, every staff 1…staffCount printed. */
const allPrinted = (systems: number, staffCount = 2) =>
  Array.from(
    { length: systems },
    () => new Set(Array.from({ length: staffCount }, (_, i) => i + 1)),
  );

test("each skeleton measure of the page takes the converted measure of the same system and position", () => {
  const result = insertPageDraft(
    skeleton([2, 2]),
    "surface-1",
    converted(4),
    [2, 2],
    allPrinted(2),
  );
  assert.equal(result.filled, 4);
  assert.deepEqual(result.warnings, []);
  // Skeleton tags stay; the content is the converted one, control events included.
  assert.match(
    result.mei,
    /<measure xml:id="measure-1" n="1" facs="#zone-1-1">\s*<staff n="1"><layer n="1"><note xml:id="n1-1"/,
  );
  assert.equal((result.mei.match(/<slur /g) ?? []).length, 4);
  // Staves link no zone: the score holds measure zones only.
  assert.doesNotMatch(result.mei, /<staff\b[^>]*\bfacs=/);
  // Page 2 is untouched: its measure keeps its empty layers.
  assert.match(
    result.mei,
    /<measure xml:id="measure-5" n="5" facs="#zone-2-1">\s*<staff xml:id="[^"]*" n="1">\s*<layer xml:id="[^"]*" n="1"\/>/,
  );
  // The breaks are untouched.
  assert.equal((result.mei.match(/<pb /g) ?? []).length, 2);
  assert.equal((result.mei.match(/<sb /g) ?? []).length, 1);
});

test("a filled measure keeps its repeat barline and its navigation signs", () => {
  const base = skeleton([2, 2]).replace(
    /(<measure xml:id="measure-1" n="1") (facs="#zone-1-1">[\s\S]*?)(\s*<\/measure>)/,
    '$1 left="rptstart" $2\n                  <repeatMark xml:id="repeatMark-1-1" func="segno" staff="1" tstamp="0" place="above"/>\n                  <dir xml:id="dir-1-2" staff="1" tstamp="5" place="above">To Coda</dir>$3',
  );
  const result = insertPageDraft(
    base,
    "surface-1",
    converted(4),
    [2, 2],
    allPrinted(2),
  );
  const first = /<measure xml:id="measure-1"[\s\S]*?<\/measure>/.exec(
    result.mei,
  )![0];
  assert.match(first, /left="rptstart"/);
  assert.match(first, /<note xml:id="n1-1"/);
  assert.match(first, /<repeatMark [^>]*func="segno"/);
  assert.match(first, />To Coda<\/dir>/);
});

test("mismatched systems are filled as far as they go and reported", () => {
  // Skeleton: 3 + 1 boxes; transcribed: 2 + 2 measures.
  const result = insertPageDraft(
    skeleton([3, 1]),
    "surface-1",
    converted(4),
    [2, 2],
    allPrinted(2),
  );
  assert.equal(result.filled, 3);
  assert.deepEqual(result.warnings, [
    "Page 1, system 1: 3 measure box(es), 2 measure(s) transcribed.",
    "Page 1, system 2: 1 measure box(es), 2 measure(s) transcribed.",
  ]);
  // The third box of system 1 stays empty; system 2's box takes the first measure of transcribed system 2.
  assert.match(
    result.mei,
    /<measure xml:id="measure-3" n="3" facs="#zone-1-3">\s*<staff xml:id="[^"]*" n="1">\s*<layer xml:id="[^"]*" n="1"\/>/,
  );
  assert.match(
    result.mei,
    /<measure xml:id="measure-4" n="4" facs="#zone-1-4">\s*<staff n="1"><layer n="1"><note xml:id="n3-1"/,
  );
});

test("a differing system count or a page the skeleton does not have is refused", () => {
  const cases: [string, Parameters<typeof insertPageDraft>, RegExp][] = [
    [
      "system count",
      [
        skeleton([2], 1),
        "surface-1",
        converted(2, 2),
        [1, 1],
        allPrinted(2, 1),
      ],
      /Page 1: 1 system\(s\) of measure boxes, 2 transcribed\./,
    ],
    [
      "missing page",
      [skeleton([1]), "surface-9", converted(1), [1], allPrinted(1)],
      /No page break found for surface-9/,
    ],
  ];
  for (const [label, args, error] of cases) {
    assert.throws(() => insertPageDraft(...args), error, label);
  }
});

test("a staff the system does not print rests; a printed staff takes the converted staff", () => {
  // System 2 prints staff 2 only.
  const printed = [new Set([1, 2]), new Set([2])];
  const result = insertPageDraft(
    skeleton([1, 1]),
    "surface-1",
    converted(2),
    [1, 1],
    printed,
  );
  const measure = (n: number) =>
    new RegExp(`<measure[^>]* n="${n}"[^>]*>([\\s\\S]*?)</measure>`).exec(
      result.mei,
    )![1];
  assert.match(measure(1), /<staff n="1"><layer n="1"><note xml:id="n1-1"/);
  assert.match(
    measure(2),
    /<staff n="1"><layer n="1"><mRest\/><\/layer><\/staff>/,
  );
  assert.match(measure(2), /<staff n="2"><layer n="1"><note xml:id="n2-2"/);
  // Control events follow the staves.
  assert.match(measure(2), /<\/staff>\n<slur /);
});

test("a self-closing converted staff does not swallow the staff after it", () => {
  const converted =
    '<mei><section><measure n="1"><staff n="1"/><staff n="2"><layer n="1"><note xml:id="x2" pname="c" oct="4" dur="1"/></layer></staff></measure></section></mei>';
  const result = insertPageDraft(
    skeleton([1]),
    "surface-1",
    converted,
    [1],
    allPrinted(1),
  );
  assert.match(result.mei, /<staff n="1"><layer n="1"\/><\/staff>/);
  assert.match(result.mei, /<staff n="2"><layer n="1"><note xml:id="x2"/);
});

test("a clef verovio put inside a tremolo follows the tremolo", () => {
  const converted =
    '<mei><section><measure n="1"><staff n="1"><layer n="1"><bTrem><note xml:id="t1" pname="c" oct="4" dur="2"/>' +
    '<clef shape="F" line="4"/></bTrem></layer></staff></measure></section></mei>';
  const result = insertPageDraft(
    skeleton([1], 1),
    "surface-1",
    converted,
    [1],
    allPrinted(1, 1),
  );
  assert.match(
    result.mei,
    /<bTrem><note xml:id="t1" pname="c" oct="4" dur="2"\/><\/bTrem><clef shape="F" line="4"\/><\/layer>/,
  );
});

test("the page opening puts its clefs first in the page's first layers and its key and meter before the first measure", () => {
  const result = insertPageDraft(
    skeleton([1, 1]),
    "surface-1",
    converted(2),
    [1, 1],
    allPrinted(2),
    {
      clefs: [null, "G2-1"],
      fifths: -3,
      time: { beats: "6", beatType: "8", symbol: "" },
    },
  );
  assert.match(
    result.mei,
    /<scoreDef><keySig sig="3f"\/><meterSig count="6" unit="8"\/><\/scoreDef><measure xml:id="measure-1"/,
  );
  assert.match(
    result.mei,
    /<staff n="2"><layer n="1"><clef shape="G" line="2" dis="8" dis.place="below"\/><note xml:id="n1-2"/,
  );
  assert.equal((result.mei.match(/<clef /g) ?? []).length, 1);
  assert.equal((result.mei.match(/<scoreDef>/g) ?? []).length, 1);
});

test("a key change at the page opening restates the key of a staff written in another", () => {
  const result = insertPageDraft(
    skeleton([1]),
    "surface-1",
    converted(1),
    [1],
    allPrinted(1),
    { clefs: [], fifths: 4, keys: [4, 1], time: null },
  );
  assert.match(
    result.mei,
    /<scoreDef><keySig sig="4s"\/><staffGrp><staffDef n="2"><keySig sig="1s"\/><\/staffDef><\/staffGrp><\/scoreDef><measure xml:id="measure-1"/,
  );
});

test("a key or meter change verovio writes before a measure goes before the skeleton measure it fills", () => {
  const converted =
    '<mei><score><scoreDef><keySig sig="0"/></scoreDef><section>' +
    '<measure n="1"><staff n="1"><layer n="1"/></staff></measure><sb/>' +
    '<scoreDef ppq="8"/><scoreDef ppq="4"><keySig sig="1f"/></scoreDef><measure n="2"><staff n="1"><layer n="1"/></staff></measure>' +
    "</section></score></mei>";
  const result = insertPageDraft(
    skeleton([1, 1], 1),
    "surface-1",
    converted,
    [1, 1],
    allPrinted(2, 1),
  );
  // The document's own scoreDef is not taken; the change lands between the system break and measure 2.
  assert.doesNotMatch(result.mei, /keySig sig="0"/);
  assert.match(
    result.mei,
    /<sb [^>]*\/>\s*<scoreDef><keySig sig="1f"\/><\/scoreDef><measure xml:id="measure-2"/,
  );
});

test("the draft leaves out verovio's dur.ppq", () => {
  const converted =
    '<mei><section><measure n="1"><staff n="1"><layer n="1">' +
    '<note xml:id="q1" pname="c" oct="4" dur="4" dur.ppq="2"/><rest xml:id="r1" dur.ppq="1" dur="8"/>' +
    '<chord xml:id="c1" dur.ppq="4" dur="2"><note pname="e" oct="4"/></chord>' +
    "</layer></staff></measure></section></mei>";
  const result = insertPageDraft(
    skeleton([1]),
    "surface-1",
    converted,
    [1],
    allPrinted(1),
  );
  assert.doesNotMatch(result.mei, /dur\.ppq/);
  assert.match(result.mei, /<note xml:id="q1" pname="c" oct="4" dur="4"\/>/);
  assert.match(result.mei, /<rest xml:id="r1" dur="8"\/>/);
  assert.match(result.mei, /<chord xml:id="c1" dur="2">/);
});

test("a staff the system does not print keeps the clef change verovio placed on it", () => {
  const converted =
    '<mei><section><measure n="1"><staff n="1"><layer n="1"><note xml:id="c1" pname="c" oct="4" dur="1"/></layer></staff>' +
    '<staff n="2"><layer n="1"><clef shape="C" line="3"/></layer></staff></measure></section></mei>';
  const result = insertPageDraft(
    skeleton([1]),
    "surface-1",
    converted,
    [1],
    [new Set([1])],
  );
  assert.match(
    result.mei,
    /<staff n="2"><layer n="1"><mRest\/><clef shape="C" line="3"\/><\/layer><\/staff>/,
  );
});

test("an unprinted staff rests in the layers given, or holds an mSpace", () => {
  // System 2 prints staff 3 only: staff 1 holds an mSpace, staff 2 rests in layers 2 and 3.
  const printed = [new Set([1, 2, 3]), new Set([3])];
  const unprinted = [
    new Map(),
    new Map<number, UnprintedStaff>([
      [1, "space"],
      [2, [2, 3]],
    ]),
  ];
  const result = insertPageDraft(
    skeleton([1, 1], 3),
    "surface-1",
    converted(2, 3),
    [1, 1],
    printed,
    undefined,
    unprinted,
  );
  const second = /<measure[^>]* n="2"[^>]*>([\s\S]*?)<\/measure>/.exec(
    result.mei,
  )![1];
  assert.match(
    second,
    /<staff n="1"><layer n="1"><mSpace\/><\/layer><\/staff>/,
  );
  assert.match(
    second,
    /<staff n="2"><layer n="2"><mRest\/><\/layer><layer n="3"><mRest\/><\/layer><\/staff>/,
  );
  assert.match(second, /<staff n="3"><layer n="1"><note xml:id="n2-3"/);
});

test("a printed staff's layers are numbered by its parts, and a system opens with its own scoreDef", () => {
  // System 1 prints staves 1 (part I) and 2 (part II); system 2 staff 1
  // with both parts, staff 2 not printed.
  const printed = [new Set([1, 2]), new Set([1])];
  const layerParts = [
    new Map([
      [1, [0]],
      [2, [1]],
    ]),
    new Map([[1, [0, 1]]]),
  ];
  const change =
    '<scoreDef><staffGrp><staffDef n="2" visible="false"/></staffGrp></scoreDef>';
  const twoLayers = converted(2).replace(
    /(<staff n="1"><layer n="1">[\s\S]*?<\/layer>)/g,
    '$1<layer n="2"><note pname="e" oct="4" dur="4"/></layer>',
  );
  const result = insertPageDraft(
    skeleton([1, 1]),
    "surface-1",
    twoLayers,
    [1, 1],
    printed,
    undefined,
    [new Map(), new Map<number, UnprintedStaff>([[2, "space"]])],
    layerParts,
    ["", change],
  );
  const first = /<measure[^>]* n="1"[^>]*>([\s\S]*?)<\/measure>/.exec(
    result.mei,
  )![1];
  // Part II is layer 2 on its own staff too.
  assert.match(first, /<staff n="2"><layer n="2"><note xml:id="n1-2"/);
  assert.match(first, /<staff n="1"><layer n="1">/);
  // The second system's scoreDef opens it, after its system break.
  assert.match(
    result.mei,
    /<sb\b[^>]*\/>\s*<scoreDef><staffGrp><staffDef n="2" visible="false"\/><\/staffGrp><\/scoreDef><measure[^>]* n="2"/,
  );
  const second = /<measure[^>]* n="2"[^>]*>([\s\S]*?)<\/measure>/.exec(
    result.mei,
  )![1];
  assert.match(second, /<staff n="1"><layer n="1">[\s\S]*<layer n="2">/);
  assert.match(
    second,
    /<staff n="2"><layer n="1"><mSpace\/><\/layer><\/staff>/,
  );
});

test("a segment's draft fills its own measures of the page only", () => {
  const whole = skeleton([2, 2]);
  const at = whole.indexOf('<measure xml:id="measure-2"');
  const end = whole.indexOf("</section>", at);
  // The second measure of the first system starts another section.
  const divided =
    whole.slice(0, at) +
    '</section><section xml:id="section-1-2" type="section">' +
    whole.slice(at, end) +
    whole.slice(end);
  const { mei, filled, warnings } = insertPageDraft(
    divided,
    "surface-1",
    converted(3),
    [1, 2],
    allPrinted(2),
    undefined,
    undefined,
    undefined,
    undefined,
    { id: "section-1-2", staffCount: 2 },
  );
  assert.equal(filled, 3);
  assert.deepEqual(warnings, []);
  const notes = [...mei.matchAll(/<measure\b[\s\S]*?<\/measure>/g)].map(
    ([m]) => /xml:id="n(\d)-1"/.exec(m)?.[1] ?? null,
  );
  assert.deepEqual(notes, [null, "1", "2", "3", null]);
  assert.throws(
    () =>
      insertPageDraft(
        divided,
        "surface-1",
        converted(1),
        [1],
        allPrinted(1),
        undefined,
        undefined,
        undefined,
        undefined,
        { id: "section-9", staffCount: 2 },
      ),
    /no segment section-9/,
  );
});

test("the opening clefs go to the first system with transcribed measures", () => {
  const { mei } = insertPageDraft(
    skeleton([1, 2]),
    "surface-1",
    converted(2),
    [0, 2],
    allPrinted(2),
    { clefs: ["F4", null], fifths: null, time: null },
  );
  const measures = mei.match(/<measure\b[\s\S]*?<\/measure>/g)!;
  assert.deepEqual(
    measures.map((m) => /<clef\b[^>]*shape="F"/.test(m)),
    [false, true, false, false],
  );
});

test("holdsEncoding: only measures with content in a layer hold an encoding", () => {
  const empty = skeleton([2, 2]);
  assert.equal(holdsEncoding(empty, 0, 5), false);
  const { mei } = insertPageDraft(
    empty,
    "surface-1",
    converted(4),
    [2, 2],
    allPrinted(2),
  );
  assert.equal(holdsEncoding(mei, 0, 4), true);
  assert.equal(holdsEncoding(mei, 3, 5), true);
  assert.equal(holdsEncoding(mei, 4, 5), false, "page 2 is not drafted");
});
