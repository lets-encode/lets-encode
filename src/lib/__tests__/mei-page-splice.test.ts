import { test } from "node:test";
import assert from "node:assert/strict";

import {
  BaseScoreError,
  spliceSegment,
  spliceSegments,
} from "../mei-page-splice.ts";
import {
  initialFacsimileModel,
  buildFacsimileMei,
  DEFAULT_SCORE_DEF,
  parseFacsimileMei,
  type FacsimileModel,
  type ScoreDefModel,
} from "../mei-facsimile.ts";
import { divisionContents } from "../mei-segments.ts";
import { firstElementOfSegment } from "../segment-places.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";

const HEAD = buildPieceHead(
  { title: "Blank", composer: "" },
  emptySourceMetadata(),
  {
    date: "2026-08-14",
  },
);

const box = (uly: number, i: number) => ({
  ulx: 100 * i,
  uly,
  lrx: 100 * i + 90,
  lry: uly + 80,
});

// Two named staves in a bracket.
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

test("spliceSegment reads measure ids however the attribute is written", () => {
  // A measure outside the segment named as measure 1, each way an attribute
  // can be written; a decoy value may come first.
  for (const written of [
    "xml:id='measure-1'",
    'xml:id = "measure-1"',
    `label='xml:id="fresh"' xml:id="measure-1"`,
  ]) {
    const twice = segmented.replace('xml:id="measure-2"', written);
    assert.throws(
      () => spliceSegment(twice, segmented, "section-1-2"),
      (error) =>
        error instanceof BaseScoreError &&
        /^Two measures of the score have the same identifier \(measure-1\)\.$/.test(
          error.message,
        ),
      written,
    );
    // The segment's own ids are found as well.
    const fork = noted(segmented).replace(
      'xml:id="measure-4"',
      written.replace("measure-1", "measure-4"),
    );
    assert.equal(
      (spliceSegment(segmented, fork, "section-1-2").match(/<note /g) ?? [])
        .length,
      3,
      written,
    );
  }
});

test("spliceSegment refuses a second page break for a page and one that names no page", () => {
  const withBreak = (pb: string) =>
    noted(segmented).replace(
      '<measure xml:id="measure-5"',
      `${pb}<measure xml:id="measure-5"`,
    );
  assert.throws(
    () =>
      spliceSegment(
        segmented,
        withBreak('<pb facs="#surface-1"/>'),
        "section-1-2",
      ),
    /^Error: The score with Movement 1 · Section 2 taken from the submission holds 2 page breaks for page 1\.$/,
  );
  assert.throws(
    () => spliceSegment(segmented, withBreak('<pb n="9"/>'), "section-1-2"),
    /^Error: The submission adds a page break to Movement 1 · Section 2 that names no page\.$/,
  );
});

test("spliceSegment ignores page breaks in comments and reads long ones", () => {
  const commented = noted(segmented).replace(
    '<measure xml:id="measure-5"',
    '<!-- <pb facs="#surface-2"/> --><measure xml:id="measure-5"',
  );
  assert.ok(
    spliceSegment(segmented, commented, "section-1-2").includes("<!-- <pb"),
  );
  // A long attribute before facs.
  const long = `<pb label="${"x".repeat(3000)}" xml:id="pb-2"`;
  const spliced = spliceSegment(
    segmented,
    noted(segmented).replace('<pb xml:id="pb-2"', long),
    "section-1-2",
  );
  assert.equal((spliced.match(/<note /g) ?? []).length, 3);
  assert.ok(spliced.includes(long));
});

test("splices and checks a segment in linear time whatever its comments hold", () => {
  // Start tags with no ">" after them, in a comment of the segment.
  const crafted = noted(segmented).replace(
    '<measure xml:id="measure-4"',
    `<!--${"<measure <note ".repeat(32 * 1024)}-->\n<measure xml:id="measure-4"`,
  );
  const started = performance.now();
  const spliced = spliceSegment(segmented, crafted, "section-1-2");
  firstElementOfSegment(spliced, "section-1-2");
  const elapsed = performance.now() - started;
  assert.ok(spliced.includes("<measure <note <measure"));
  assert.ok(elapsed < 1000, `took ${Math.round(elapsed)} ms`);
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
      "The submission adds a change of key or time signature to Movement 1 · Section 2; changes are set in the score definition task.",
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

test("spliceSegment keeps the score's double and final barlines and lets the encoding add one", () => {
  const model = segmentModel();
  const zones = model.pages.flatMap((page) => page.zones);
  zones[2].barline = "dbl";
  zones[4].barline = "end";
  const score = buildFacsimileMei(model, { withBreaks: true });
  const kept = spliceSegment(
    score,
    noted(score).replace(
      '<measure xml:id="measure-4"',
      '<measure right="dbl" xml:id="measure-4"',
    ),
    "section-1-2",
  );
  assert.equal(kept.match(/right="dbl"/g)?.length, 2);
  assert.equal(kept.match(/right="end"/g)?.length, 1);
  for (const [from, to, name] of [
    [' right="dbl"', "", "double barline of measure 3"],
    [' right="end"', ' right="dbl"', "final barline of measure 5"],
  ])
    assert.throws(
      () => spliceSegment(score, score.replace(from, to), "section-1-2"),
      {
        message: `The submission removes or changes the ${name} in Movement 1 · Section 2; it is set in the repeats and endings task.`,
      },
    );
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
