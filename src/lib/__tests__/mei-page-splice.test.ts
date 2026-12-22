import { test } from "node:test";
import assert from "node:assert/strict";

import {
  BaseScoreError,
  firstElementOfPage,
  spliceOpeningScoreDef,
  splicePage,
  spliceSegment,
  spliceSegments,
} from "../mei-page-splice.ts";
import {
  initialFacsimileModel,
  buildBlankScoreMei,
  buildFacsimileMei,
  DEFAULT_SCORE_DEF,
  parseScoreDef,
  replaceOpeningScoreDef,
  replaceScoreDef,
  parseFacsimileMei,
  type FacsimileModel,
  type FacsimilePage,
  type ScoreDefModel,
} from "../mei-facsimile.ts";
import { divisionContents } from "../mei-segments.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";

const HEAD = buildPieceHead(
  { title: "Blank", composer: "" },
  emptySourceMetadata(),
  {
    date: "2026-08-14",
  },
);

// Two pages: page 1 with 2 measures, page 2 with 3, laid out as single rows so
// reading order is simple. Boxes are pixel-space and non-overlapping.
const box = (uly: number, i: number) => ({
  ulx: 100 * i,
  uly,
  lrx: 100 * i + 90,
  lry: uly + 80,
});
const PAGES: FacsimilePage[] = [
  {
    image: "img/01.jpg",
    width: 400,
    height: 200,
    measures: [box(10, 0), box(10, 1)],
  },
  {
    image: "img/02.jpg",
    width: 400,
    height: 200,
    measures: [box(10, 0), box(10, 1), box(10, 2)],
  },
];

// A stage-C score (measures, breaks) as it stands in the repo after the
// measure-correction pre-task; every measure holds an <mRest/>.
const base = buildFacsimileMei(
  { ...initialFacsimileModel(PAGES), headXml: HEAD },
  { withBreaks: true },
);
// A fork that "encoded" every page: each <mRest/> became a note.
const forkAll = base.replace(
  /<mRest\b[^>]*\/>/g,
  '<note dur="4" oct="4" pname="c"/>',
);

test("splicePage takes only the target page's span from the fork", () => {
  const spliced = splicePage(base, forkAll, "surface-2");
  // Page 1 (2 measures) stays as it is in the base; page 2 (3) takes the fork.
  assert.equal((spliced.match(/<mRest\b/g) ?? []).length, 2);
  assert.equal((spliced.match(/<note /g) ?? []).length, 3);
  // Structure around the untouched page is byte-identical to the base.
  assert.ok(spliced.includes('<measure xml:id="measure-1"'));
  assert.ok(
    spliced.includes('<pb xml:id="pb-1"') &&
      spliced.includes('<pb xml:id="pb-2"'),
  );
});

test("splicePage leaves the base untouched when nothing on the page changed", () => {
  assert.equal(splicePage(base, base, "surface-1"), base);
});

test("splicePage throws when the page break is missing", () => {
  assert.throws(
    () => splicePage(base, forkAll, "surface-9"),
    /No page break found/,
  );
});

test("splicePage keeps a scoreDef the fork added between measures", () => {
  // A mid-piece meter change on page 2, between its first and second measure.
  const scoreDef = '<scoreDef xml:id="msd-1" meter.count="3" meter.unit="4"/>';
  const forkWithScoreDef = forkAll.replace(
    '<measure xml:id="measure-4"',
    `${scoreDef}\n               <measure xml:id="measure-4"`,
  );
  const spliced = splicePage(base, forkWithScoreDef, "surface-2");
  assert.ok(
    spliced.includes(scoreDef),
    "the inter-measure scoreDef survives the splice",
  );
});

test("splicePage keeps a measure the fork added on the page", () => {
  const added =
    '<measure xml:id="measure-added" n="3a"><staff n="1"><layer n="1">' +
    '<note dur="4" oct="4" pname="e"/></layer></staff></measure>';
  const forkWithAdded = forkAll.replace(
    /(<measure xml:id="measure-5"[\s\S]*?<\/measure>)/,
    `$1\n               ${added}`,
  );
  const spliced = splicePage(base, forkWithAdded, "surface-2");
  assert.ok(spliced.includes("measure-added"));
  assert.equal((spliced.match(/<measure /g) ?? []).length, 6);
});

test("splicePage drops a measure the fork removed from the page", () => {
  const forkMissing = forkAll.replace(
    /<measure xml:id="measure-5"[\s\S]*?<\/measure>\n?/,
    "",
  );
  const spliced = splicePage(base, forkMissing, "surface-2");
  assert.ok(!spliced.includes("measure-5"));
  assert.equal((spliced.match(/<measure /g) ?? []).length, 4);
});

test("splicePage rejects a fork span smuggling a page break for another surface", () => {
  // An extra <pb> for surface 1 inside page 2's span would duplicate it.
  const forkSmuggled = forkAll.replace(
    '<measure xml:id="measure-4"',
    '<pb xml:id="pb-x" n="1" facs="#surface-1"/>\n               <measure xml:id="measure-4"',
  );
  assert.throws(
    () => splicePage(base, forkSmuggled, "surface-2"),
    /2 page breaks for surface-1/,
  );
});

test("splicePage rejects a fork span smuggling a page break the base does not have", () => {
  const forkSmuggled = forkAll.replace(
    '<measure xml:id="measure-4"',
    '<pb xml:id="pb-x" n="9" facs="#surface-9"/>\n               <measure xml:id="measure-4"',
  );
  assert.throws(
    () => splicePage(base, forkSmuggled, "surface-2"),
    /page break for surface-9 the base score does not have/,
  );
});

test("splicePage rejects a fork whose page duplicates another page's measure id", () => {
  // Page 2's first measure renamed to page 1's measure-1: two measure-1s.
  const forkDuplicate = forkAll.replace(
    '<measure xml:id="measure-3"',
    '<measure xml:id="measure-1"',
  );
  assert.throws(
    () => splicePage(base, forkDuplicate, "surface-2"),
    /Duplicate measure xml:id "measure-1" after splicing surface-2/,
  );
});

test("splicePage reads measure ids however the attribute is written", () => {
  // Page 2's first measure renamed to page 1's measure-1, each way an
  // attribute can be written; a decoy value may come first.
  for (const written of [
    "xml:id='measure-1'",
    'xml:id = "measure-1"',
    `label='xml:id="fresh"' xml:id="measure-1"`,
  ]) {
    const fork = forkAll.replace('xml:id="measure-3"', written);
    assert.throws(
      () => splicePage(base, fork, "surface-2"),
      /Duplicate measure xml:id "measure-1" after splicing surface-2/,
      written,
    );
  }
});

test("splicePage rejects a page break that names no surface", () => {
  const fork = forkAll.replace(
    '<measure xml:id="measure-4"',
    '<pb n="9"/>\n               <measure xml:id="measure-4"',
  );
  assert.throws(
    () => splicePage(base, fork, "surface-2"),
    /introduced a page break that names no surface/,
  );
});

test("splicePage ignores page breaks in comments and reads long ones", () => {
  // A commented-out page break neither ends a span nor counts as a break.
  const commented = forkAll.replace(
    '<measure xml:id="measure-4"',
    '<!-- <pb facs="#surface-2"/> -->\n               <measure xml:id="measure-4"',
  );
  assert.ok(splicePage(base, commented, "surface-2").includes("<!-- <pb"));
  // A page break with a long attribute before facs is still page 2's.
  const long = forkAll.replace(
    '<pb xml:id="pb-2"',
    `<pb label="${"x".repeat(3000)}" xml:id="pb-2"`,
  );
  const spliced = splicePage(base, long, "surface-2");
  assert.equal((spliced.match(/<note /g) ?? []).length, 3);
  assert.ok(!spliced.includes("x".repeat(3000)));
});

// A physical piece's blank score: no facsimile, one seed measure per page.
// Its pages have no fixed measure grid, so they are joined span-wise.
const blank = buildBlankScoreMei(HEAD, 2);
// A fork that transcribed page 2 into three real measures.
const blankFork = blank.replace(
  /<measure xml:id="measure-2"[\s\S]*?<\/measure>/,
  '<measure xml:id="m-a" n="1"><staff n="1"><layer n="1"><note dur="4" oct="4" pname="c"/></layer></staff></measure>\n' +
    '<measure xml:id="m-b" n="2"><staff n="1"><layer n="1"><note dur="4" oct="4" pname="d"/></layer></staff></measure>\n' +
    '<measure xml:id="m-c" n="3"><staff n="1"><layer n="1"><note dur="4" oct="4" pname="e"/></layer></staff></measure>',
);

test("splicePage takes the whole page span from the fork, added measures included", () => {
  const spliced = splicePage(blank, blankFork, "surface-2");
  // Page 1 keeps its seed measure; page 2 carries the fork's three measures.
  assert.ok(spliced.includes('<measure xml:id="measure-1"'));
  assert.ok(!spliced.includes('<measure xml:id="measure-2"'));
  assert.equal((spliced.match(/<note /g) ?? []).length, 3);
  // The enclosing section markup survives the last page's replacement.
  assert.ok(spliced.includes("</section>"));
  assert.ok(spliced.includes('<pb xml:id="pb-2"'));
});

test("splicePage leaves other pages as the base has them", () => {
  // The fork also "changed" page 1, but only page 2 is being submitted.
  const forkBoth = blankFork.replace(
    /<measure xml:id="measure-1"[\s\S]*?<\/measure>/,
    '<measure xml:id="m-x" n="0"><staff n="1"><layer n="1"><note dur="4" oct="4" pname="g"/></layer></staff></measure>',
  );
  const spliced = splicePage(blank, forkBoth, "surface-2");
  assert.ok(spliced.includes('<measure xml:id="measure-1"'));
  assert.ok(!spliced.includes("m-x"));
});

test("splicePage throws when the fork is missing the page break", () => {
  const forkNoPb = blankFork.replace(/<pb xml:id="pb-2"[^>]*>/, "");
  assert.throws(
    () => splicePage(blank, forkNoPb, "surface-2"),
    /No page break found/,
  );
});

test("the last page's span ends at the enclosing close, nested sections included", () => {
  // The fork transcribed page 2 as a nested section: its inner </section> must
  // not end the span early, or the trailing measure would be dropped.
  const nested =
    '<section xml:id="s-inner"><measure xml:id="m-a" n="1"><staff n="1"><layer n="1">' +
    '<note dur="4" oct="4" pname="c"/></layer></staff></measure></section>\n' +
    '               <measure xml:id="m-b" n="2"><staff n="1"><layer n="1">' +
    '<note dur="4" oct="4" pname="d"/></layer></staff></measure>';
  const forkNested = blank.replace(
    /<measure xml:id="measure-2"[\s\S]*?<\/measure>/,
    nested,
  );
  const spliced = splicePage(blank, forkNested, "surface-2");
  assert.ok(spliced.includes("s-inner"));
  assert.ok(
    spliced.includes("m-b"),
    "the measure after the nested section survives",
  );
  // The enclosing structure is kept from the base, not doubled.
  assert.equal((spliced.match(/<\/score>/g) ?? []).length, 1);
  assert.equal((spliced.match(/<\/mdiv>/g) ?? []).length, 1);
});

test("the last page's span takes a movement that starts on the page", () => {
  const model = initialFacsimileModel(PAGES);
  model.pages[1].zones[1] = {
    ...model.pages[1].zones[1],
    division: "mdiv",
    label: "1",
  };
  const twoMovements = buildFacsimileMei(
    { ...model, headXml: HEAD },
    { withBreaks: true },
  );
  const fork = twoMovements.replace(
    /<mRest\b[^>]*\/>/g,
    '<note dur="4" oct="4" pname="c"/>',
  );
  const spliced = splicePage(twoMovements, fork, "surface-2");
  // Page 2's three measures, the second movement's two among them, take the
  // fork; page 1 keeps its rests; the movements stay two.
  assert.equal((spliced.match(/<note /g) ?? []).length, 3);
  assert.equal((spliced.match(/<mRest\b/g) ?? []).length, 2);
  assert.equal((spliced.match(/<mdiv\b/g) ?? []).length, 2);
});

test("a measure of the page outside the submitted page is refused", () => {
  // The fork moved the page's last measure out of its section.
  const moved = forkAll.replace(
    /(<measure xml:id="measure-5"[\s\S]*?<\/measure>)([\s\S]*?<\/section>)/,
    "$2$1",
  );
  assert.throws(
    () => splicePage(base, moved, "surface-2"),
    /measure-5 of surface-2 lies outside the page in the submitted score/,
  );
  assert.throws(
    () => splicePage(base, moved, "surface-2"),
    (err: Error) => !(err instanceof BaseScoreError),
  );
});

test("a fault of the base score is a BaseScoreError", () => {
  const moved = base.replace(
    /(<measure xml:id="measure-5"[\s\S]*?<\/measure>)([\s\S]*?<\/section>)/,
    "$2$1",
  );
  assert.throws(
    () => splicePage(moved, forkAll, "surface-2"),
    (err: Error) =>
      err instanceof BaseScoreError &&
      /measure-5 of surface-2 lies outside the page in the base score/.test(
        err.message,
      ),
  );
  // A page break missing from the base score.
  assert.throws(
    () =>
      splicePage(
        base.replace(/<pb\b[^>]*facs="#surface-2"[^>]*\/>/, ""),
        forkAll,
        "surface-2",
      ),
    BaseScoreError,
  );
  // The same page break missing from the submitted score.
  assert.throws(
    () =>
      splicePage(
        base,
        forkAll.replace(/<pb\b[^>]*facs="#surface-2"[^>]*\/>/, ""),
        "surface-2",
      ),
    (err: Error) => !(err instanceof BaseScoreError),
  );
});

test("an integrity fault outside the page is the base score's", () => {
  // Page 1 of the base score repeats a measure id.
  const repeated = base.replace('xml:id="measure-2"', 'xml:id="measure-1"');
  assert.throws(
    () => splicePage(repeated, forkAll, "surface-2"),
    (err: Error) =>
      err instanceof BaseScoreError &&
      /Duplicate measure xml:id "measure-1"/.test(err.message),
  );
  // The submitted page repeats a measure id of page 1.
  const forkRepeats = forkAll.replace(
    'xml:id="measure-3"',
    'xml:id="measure-1"',
  );
  assert.throws(
    () => splicePage(base, forkRepeats, "surface-2"),
    (err: Error) =>
      !(err instanceof BaseScoreError) &&
      /Duplicate measure xml:id "measure-1"/.test(err.message),
  );
});

test("firstElementOfPage returns the page's first note, else its first measure", () => {
  assert.equal(firstElementOfPage(base, "surface-2"), "measure-3");
  const noted = base.replace(
    /(<measure xml:id="measure-4"[^>]*>[\s\S]*?)<mRest\b[^>]*\/>/,
    '$1<note xml:id="n-1" dur="4" oct="4" pname="c"/>',
  );
  assert.equal(firstElementOfPage(noted, "surface-2"), "n-1");
  assert.equal(firstElementOfPage(noted, "surface-1"), "measure-1");
  assert.equal(firstElementOfPage(base, "surface-9"), null);
});

test("splicePage and firstElementOfPage work on pages that hold a section boundary", () => {
  // A section starts in the middle of page 2 with a change of the score
  // definition (the boundary lies in page 2's span), or at page 2's break
  // (it lies at the end of page 1's span).
  for (const z of [1, 0]) {
    const model = initialFacsimileModel(PAGES);
    Object.assign(model.pages[1].zones[z], {
      division: "section",
      sectionName: "Trio",
      defChange: true,
    });
    const sectioned = buildFacsimileMei(
      { ...model, headXml: HEAD },
      { withBreaks: true },
    );
    assert.equal(
      (sectioned.match(/<section xml:id="section-1-/g) ?? []).length,
      2,
    );
    const fork = sectioned.replace(
      /<mRest\b[^>]*\/>/g,
      '<note dur="4" oct="4" pname="c"/>',
    );
    assert.equal(firstElementOfPage(sectioned, "surface-2"), "measure-3");
    for (const [page, notes] of [
      ["surface-1", 2],
      ["surface-2", 3],
    ] as const) {
      const spliced = splicePage(sectioned, fork, page);
      assert.equal((spliced.match(/<note /g) ?? []).length, notes);
      assert.equal(
        spliced.replace(/<note [^>]*\/>/g, "").replace(/<mRest\b[^>]*\/>/g, ""),
        sectioned.replace(/<mRest\b[^>]*\/>/g, ""),
      );
    }
  }
});

test("splices and checks a page in linear time whatever its comments hold", () => {
  // Start tags with no ">" after them, in a comment on the fork's page.
  const crafted = forkAll.replace(
    '<measure xml:id="measure-4"',
    `<!--${"<measure <note ".repeat(32 * 1024)}-->\n<measure xml:id="measure-4"`,
  );
  const started = performance.now();
  const spliced = splicePage(base, crafted, "surface-2");
  firstElementOfPage(spliced, "surface-2");
  const elapsed = performance.now() - started;
  assert.ok(spliced.includes("<measure <note <measure"));
  assert.ok(elapsed < 1000, `took ${Math.round(elapsed)} ms`);
});

// A score of two named staves in a bracket over two movements, the second
// opening on page 2, so its score definition repeats the opening one there.
const defOf = (clefShape: string, clefLine: number): ScoreDefModel => ({
  ...DEFAULT_SCORE_DEF,
  staves: [
    { ...DEFAULT_SCORE_DEF.staves[0], id: "i1-1", label: "Violine" },
    {
      ...DEFAULT_SCORE_DEF.staves[0],
      id: "i2-1",
      label: "Viola",
      clefShape,
      clefLine,
    },
  ],
  groups: [
    {
      id: "g1",
      start: 1,
      end: 2,
      symbol: "bracket",
      label: "",
      barThru: false,
      oneInstrument: false,
    },
  ],
});
const model = initialFacsimileModel(PAGES);
model.pages[1].zones[0].division = "mdiv";
const opened = buildFacsimileMei(
  { ...model, headXml: HEAD, scoreDef: defOf("G", 2) },
  { withBreaks: true },
);

test("spliceOpeningScoreDef takes clefs, keys and meter from the fork, also into a movement's copy", () => {
  const fork = replaceScoreDef(opened, {
    ...defOf("C", 3),
    keysig: "3s",
    meterCount: "2",
    meterUnit: "2",
  });
  const spliced = spliceOpeningScoreDef(opened, fork);
  const blocks = spliced.match(/<scoreDef\b[\s\S]*?<\/scoreDef>/g) ?? [];
  assert.equal(blocks.length, 2);
  for (const block of blocks) {
    const def = parseScoreDef(block);
    assert.equal(def.keysig, "3s");
    assert.equal(def.meterCount, "2");
    assert.deepEqual(
      def.staves.map((s) => `${s.clefShape}${s.clefLine}`),
      ["G2", "C3"],
    );
  }
  // The opening keeps its ids and its group.
  const opening = parseScoreDef(spliced);
  assert.deepEqual(
    opening.staves.map((s) => s.id),
    ["i1-1", "i2-1"],
  );
  assert.equal(opening.groups[0].id, "g1");
  // Outside the score definitions nothing changes.
  const outside = (mei: string) =>
    mei.replace(/<scoreDef\b[\s\S]*?<\/scoreDef>/g, "");
  assert.equal(outside(spliced), outside(opened));
});

test("spliceOpeningScoreDef keeps the xml:ids of every element of the opening", () => {
  const ids = (mei: string) =>
    mei.match(/<scoreDef\b[\s\S]*?<\/scoreDef>/)![0].match(/xml:id="[^"]*"/g);
  const fork = replaceScoreDef(opened, { ...defOf("F", 4), keysig: "2f" });
  const spliced = spliceOpeningScoreDef(opened, fork);
  assert.equal(parseScoreDef(spliced).keysig, "2f");
  assert.ok(ids(opened)!.length > 4);
  assert.deepEqual(ids(spliced), ids(opened));
});

test("spliceOpeningScoreDef refuses other changes and keeps an unchanged base", () => {
  assert.equal(spliceOpeningScoreDef(opened, opened), opened);
  const renamed = replaceScoreDef(opened, {
    ...defOf("G", 2),
    staves: defOf("G", 2).staves.map((s, i) =>
      i === 1 ? { ...s, label: "Bratsche" } : s,
    ),
  });
  assert.throws(
    () => spliceOpeningScoreDef(opened, renamed),
    /staff 2 changes more than its clef/,
  );
  const fewer = replaceScoreDef(opened, {
    ...defOf("G", 2),
    staves: defOf("G", 2).staves.slice(0, 1),
    groups: [],
  });
  assert.throws(() => spliceOpeningScoreDef(opened, fewer), /2 staves/);
});

test("replaceOpeningScoreDef leaves a key change inside a page as it is", () => {
  const change = '<scoreDef keysig="1f"/>';
  const withChange = opened.replace(
    '<measure xml:id="measure-4"',
    `${change}<measure xml:id="measure-4"`,
  );
  assert.ok(withChange.includes(change));
  const replaced = replaceOpeningScoreDef(withChange, defOf("F", 4));
  assert.ok(replaced.includes(change));
  assert.equal(parseScoreDef(replaced).staves[1].clefShape, "F");
});

// Three pages of three measures. Movement 1 has sections 1-1 (measures 0–1)
// and 1-2 (2–4); the key or meter changes at 1, at 2 (the section start)
// and at 3 (page 2's break, no values). Movement 2 (5–8) has two staves of
// its own and changes at 6.
const segmentModel = (): FacsimileModel => {
  const m: FacsimileModel = {
    ...initialFacsimileModel(
      [1, 2, 3].map((p) => ({
        image: `img/0${p}.jpg`,
        width: 400,
        height: 200,
        measures: [box(10, 0), box(10, 1), box(10, 2)],
      })),
    ),
    headXml: HEAD,
    movementDefs: { 5: defOf("F", 4) },
    defChanges: {
      1: { keysig: "2s" },
      2: { meterSym: "cut" },
      6: { keysig: "1f" },
    },
  };
  const zones = m.pages.flatMap((page) => page.zones);
  Object.assign(zones[1], { defChange: true });
  Object.assign(zones[2], { division: "section", defChange: true });
  Object.assign(zones[3], { defChange: true });
  Object.assign(zones[5], { division: "mdiv" });
  Object.assign(zones[6], { defChange: true });
  return m;
};
const segmented = buildFacsimileMei(segmentModel(), { withBreaks: true });
const noted = (mei: string) =>
  mei.replace(/<mRest\b[^>]*\/>/g, '<note dur="4" oct="4" pname="c"/>');
/** The content of the element `id` in `mei`. */
const contentOf = (mei: string, id: string) => {
  const [found] = divisionContents(mei, id);
  return mei.slice(found.from, found.to);
};
/** The `<scoreDef>` element with the xml:id `id` in `mei`. */
const scoreDefOf = (mei: string, id: string) =>
  new RegExp(`<scoreDef xml:id="${id}"[\\s\\S]*?</scoreDef>`).exec(mei)![0];

test("spliceSegment takes a segment with its changes of key and meter as the score has them", () => {
  const spliced = spliceSegment(segmented, noted(segmented), "section-1-2");
  assert.equal((spliced.match(/<note /g) ?? []).length, 3);
});

test("spliceSegment rejects a change of key or meter removed, added, moved or with other values", () => {
  const marker = `<scoreDef xml:id="scoredef-change-3"/>`;
  assert.ok(segmented.includes(marker));
  for (const [fork, message] of [
    [
      segmented.replace(marker, ""),
      "The change of key or time signature at measure 4 of Movement 1 · Section 2 is missing from the submission.",
    ],
    [
      segmented.replace(
        `<measure xml:id="measure-5"`,
        `<scoreDef xml:id="scoredef-change-9"/><measure xml:id="measure-5"`,
      ),
      "The submission adds a change of key or time signature to Movement 1 · Section 2; changes are set in the segmentation.",
    ],
    [
      segmented
        .replace(marker, "")
        .replace(
          `<measure xml:id="measure-5"`,
          `${marker}<measure xml:id="measure-5"`,
        ),
      "The change of key or time signature at measure 4 of Movement 1 · Section 2 stands at another measure in the submission.",
    ],
    [
      segmented.replace(
        `<scoreDef xml:id="scoredef-change-2" meter.sym="cut"/>`,
        `<scoreDef xml:id="scoredef-change-2" meter.sym="common"/>`,
      ),
      "The submission changes the key or time signature at measure 3 of Movement 1 · Section 2; it is set in the score definition task.",
    ],
    [
      segmented.replace(
        marker,
        `<scoreDef xml:id="scoredef-change-3" keysig="1s"/>`,
      ),
      "The submission changes the key or time signature at measure 4 of Movement 1 · Section 2; it is set in the score definition task.",
    ],
  ] as const) {
    assert.throws(
      () => spliceSegment(segmented, fork, "section-1-2"),
      (error) => {
        assert.ok(!(error instanceof BaseScoreError));
        assert.equal((error as Error).message, message);
        return true;
      },
    );
  }
});

// Section 1-2 of `segmented` with repeats, an ending and signs, as the
// repeats and endings task writes them.
const repeated = (() => {
  const model = segmentModel();
  const zones = model.pages.flatMap((page) => page.zones);
  Object.assign(zones[2], { rptStart: true, signs: ["segno"] });
  Object.assign(zones[3], { ending: "1", rptEnd: true, signs: ["dalSegno"] });
  Object.assign(zones[4], { ending: "2", signs: ["toCoda"] });
  return buildFacsimileMei(model, { withBreaks: true });
})();

test("spliceSegment refuses a change to what other tasks own", () => {
  const section = "in Movement 1 · Section 2";
  const measure4 = /<measure xml:id="measure-4"[^>]*>/.exec(repeated)![0];
  for (const [fork, message] of [
    [
      repeated.replace(measure4, measure4.replace(' n="4"', ' n="4a"')),
      `The submission changes the number of measure 4 ${section}; measure numbers are set in the measure correction.`,
    ],
    [
      repeated.replace(
        measure4,
        measure4.replace("<measure ", '<measure metcon="false" '),
      ),
      `The submission changes whether measure 4 ${section} is a pickup; pickups are set in the measure correction.`,
    ],
    [
      repeated.replace(measure4, measure4.replace(' right="rptend"', "")),
      `The submission changes the repeat barlines of measure 4 ${section}; repeats are set in the repeats and endings task.`,
    ],
    [
      repeated.replace(
        measure4,
        measure4.replace(' right="rptend"', ' right="rptboth"'),
      ),
      `The submission changes the repeat barlines of measure 4 ${section}; repeats are set in the repeats and endings task.`,
    ],
    [
      repeated.replace(/<measure xml:id="measure-3"[^>]*>/, (tag) =>
        tag.replace(' left="rptstart"', ""),
      ),
      `The submission changes the repeat barlines of measure 3 ${section}; repeats are set in the repeats and endings task.`,
    ],
    [
      repeated.replace(
        /<ending xml:id="ending-2" n="2"/,
        '<ending xml:id="ending-2" n="3"',
      ),
      `The submission adds, removes or changes an ending ${section}; endings are set in the repeats and endings task.`,
    ],
    [
      repeated
        .replace(/<ending xml:id="ending-2"[^>]*>/, "")
        .replace(/(<\/measure>\s*)<\/ending>(\s*<\/section>)/, "$1$2"),
      `The submission adds, removes or changes an ending ${section}; endings are set in the repeats and endings task.`,
    ],
    [
      repeated.replace(
        /<measure xml:id="measure-3"[^>]*>[\s\S]*?<\/measure>/,
        (m) => `<ending n="1">${m}</ending>`,
      ),
      `The submission adds, removes or changes an ending ${section}; endings are set in the repeats and endings task.`,
    ],
    [
      repeated.replace(/<repeatMark xml:id="repeatMark-3-1"[^>]*\/>/, ""),
      `The submission removes or changes the sign segno of measure 3 ${section}; signs are set in the repeats and endings task.`,
    ],
    [
      repeated.replace(
        /(<repeatMark xml:id="repeatMark-4-1"[^>]*)tstamp="\d+"/,
        '$1tstamp="2"',
      ),
      `The submission removes or changes the sign D.S. of measure 4 ${section}; signs are set in the repeats and endings task.`,
    ],
    [
      repeated.replace(/<dir xml:id="dir-5-1"[^>]*>To Coda<\/dir>/, ""),
      `The submission removes or changes the sign To Coda of measure 5 ${section}; signs are set in the repeats and endings task.`,
    ],
    [
      repeated.replace(
        `<measure xml:id="measure-5"`,
        `<scoreDef keysig="3s"/><measure xml:id="measure-5"`,
      ),
      `The submission adds or changes a score definition ${section}; keys, time signatures and staves are set in the score definition tasks.`,
    ],
  ] as const) {
    assert.notEqual(fork, repeated);
    assert.throws(
      () => spliceSegment(repeated, fork, "section-1-2"),
      (error) => {
        assert.ok(!(error instanceof BaseScoreError));
        assert.equal((error as Error).message, message);
        return true;
      },
    );
  }
});

test("spliceSegment lets the encoding change everything else inside the measures", () => {
  const measure4 = /<measure xml:id="measure-4"[^>]*>/.exec(repeated)![0];
  const fork = noted(repeated)
    .replace(
      measure4,
      // A final barline is no repeat barline; metcon="true" is the default.
      measure4.replace("<measure ", '<measure left="dbl" metcon="true" '),
    )
    .replace(
      /(<measure xml:id="measure-5"[^>]*>)/,
      '$1<dir xml:id="dir-x" staff="1" tstamp="1">dolce</dir>' +
        '<dynam staff="1" tstamp="1">p</dynam>' +
        '<slur staff="1" startid="#a" endid="#b"/>',
    )
    .replace(
      /(<measure xml:id="measure-3"[^>]*>\s*<staff[^>]*>\s*<layer[^>]*>)/,
      '$1<clef shape="F" line="4"/>',
    );
  const spliced = spliceSegment(repeated, fork, "section-1-2");
  assert.match(spliced, /<dynam staff="1" tstamp="1">p<\/dynam>/);
  assert.match(spliced, /dolce/);
  assert.match(spliced, /<clef shape="F" line="4"\/>/);
  assert.match(spliced, /left="dbl"/);
  // The repeats and endings task changes what the encoding may not.
  const rebuilt = segmentModel();
  const zones = rebuilt.pages.flatMap((page) => page.zones);
  Object.assign(zones[3], { ending: "1", rptBoth: true });
  const changed = spliceSegments(
    repeated,
    buildFacsimileMei(rebuilt, { withBreaks: true }),
    ["section-1-2"],
  );
  assert.match(changed, /right="rptboth"/);
  assert.doesNotMatch(changed, /left="rptstart"|<repeatMark|<dir/);
});

test("spliceSegment lets a system open with other staves shown and other names, and nothing more", () => {
  const fork = (scoreDef: string) =>
    noted(segmented).replace(
      '<measure xml:id="measure-5"',
      `${scoreDef}<measure xml:id="measure-5"`,
    );
  const shown =
    '<scoreDef><staffGrp><staffDef n="1" visible="true"><label>Flute</label><labelAbbr>Fl.</labelAbbr></staffDef></staffGrp></scoreDef>';
  assert.match(
    spliceSegment(segmented, fork(shown), "section-1-2"),
    /<labelAbbr>Fl\.<\/labelAbbr>/,
  );
  for (const other of [
    shown.replace("<scoreDef>", '<scoreDef keysig="3s">'),
    shown.replace('visible="true"', 'visible="true" clef.shape="F"'),
    shown.replace(' visible="true"', ""),
    shown.replace("<label>", '<clef shape="F" line="4"/><label>'),
    "<scoreDef/>",
  ])
    assert.throws(
      () => spliceSegment(segmented, fork(other), "section-1-2"),
      other,
    );
});

// The score as a score definition task builds it: other values for every
// change, other staves for movement 2, another header.
const builtModel = segmentModel();
builtModel.headXml = HEAD.replace("Blank", "Other");
builtModel.defChanges = {
  1: { keysig: "3s" },
  2: { meterCount: "6", meterUnit: "8" },
  3: { keysig: "1f" },
  6: { meterSym: "common" },
};
builtModel.movementDefs = { 5: { ...defOf("C", 3), keysig: "2f" } };
const built = buildFacsimileMei(builtModel, { withBreaks: true });

test("spliceSegments takes the named segments and opening from the built score and keeps the rest", () => {
  assert.notEqual(built, segmented);
  const one = spliceSegments(segmented, built, ["section-1-2"]);
  assert.equal(contentOf(one, "section-1-2"), contentOf(built, "section-1-2"));
  assert.equal(
    contentOf(one, "section-1-1"),
    contentOf(segmented, "section-1-1"),
  );
  assert.equal(contentOf(one, "mdiv-2"), contentOf(segmented, "mdiv-2"));
  assert.ok(one.includes(HEAD) && !one.includes(builtModel.headXml));
  assert.deepEqual(parseFacsimileMei(one).defChanges, {
    1: { keysig: "2s" },
    2: { meterCount: "6", meterUnit: "8" },
    3: { keysig: "1f" },
    6: { keysig: "1f" },
  });

  const movement = spliceSegments(segmented, built, ["mdiv-2"], ["mdiv-2"]);
  assert.equal(
    scoreDefOf(movement, "scoreDef-2"),
    scoreDefOf(built, "scoreDef-2"),
  );
  assert.equal(
    scoreDefOf(movement, "scoreDef-1"),
    scoreDefOf(segmented, "scoreDef-1"),
  );
  assert.equal(contentOf(movement, "section-1"), contentOf(built, "section-1"));
  assert.equal(
    contentOf(movement, "section-1-2"),
    contentOf(segmented, "section-1-2"),
  );
  const parsed = parseFacsimileMei(movement);
  assert.equal(parsed.movementDefs![5].staves[1].clefShape, "C");
  assert.equal(parsed.defChanges![6].meterSym, "common");
  // The opening alone.
  const opening = spliceSegments(segmented, built, [], ["mdiv-2"]);
  assert.equal(
    scoreDefOf(opening, "scoreDef-2"),
    scoreDefOf(built, "scoreDef-2"),
  );
  assert.equal(
    contentOf(opening, "section-1"),
    contentOf(segmented, "section-1"),
  );
});

test("spliceSegments checks the segments as spliceSegment does, and an unknown segment is the score's fault", () => {
  assert.throws(
    () => spliceSegments(segmented, built, ["section-9"]),
    BaseScoreError,
  );
  assert.throws(
    () => spliceSegments(segmented, built, ["section-1-2"], ["mdiv-9"]),
    BaseScoreError,
  );
  assert.throws(
    () =>
      spliceSegments(
        segmented,
        built.replace(/<scoreDef xml:id="scoredef-change-3"[^>]*\/>/, ""),
        ["section-1-2"],
      ),
    (error) =>
      !(error instanceof BaseScoreError) &&
      (error as Error).message ===
        "The change of key or time signature at measure 4 of Movement 1 · Section 2 is missing from the rebuilt score.",
  );
  assert.throws(
    () =>
      spliceSegments(
        segmented,
        built.replace(`xml:id="measure-4"`, `xml:id="measure-x"`),
        ["section-1-2"],
      ),
    /^Error: Measure 4 of Movement 1 · Section 2 is missing from the rebuilt score\.$/,
  );
  assert.throws(
    () =>
      spliceSegments(
        segmented,
        built.replace(
          `<scoreDef xml:id="scoreDef-2"`,
          `<scoreDef xml:id="other"`,
        ),
        [],
        ["mdiv-2"],
      ),
    /^Error: Movement 2 of the rebuilt score does not open with the score definition of the score \(scoreDef-2\)\.$/,
  );
});
