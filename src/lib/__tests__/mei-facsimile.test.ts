import { test } from "node:test";
import assert from "node:assert/strict";
import { SyntaxValidator } from "fast-xml-validator";
import {
  buildBlankScoreMei,
  buildFacsimileMei,
  initialFacsimileModel,
  measuredSurfaceIds,
  measureIdsIn,
  parseFacsimileMei,
  parseScoreDef,
  relinkFacsimileImages,
  sortReadingOrder,
  nextLabel,
  measureLabels,
  DEFAULT_SCORE_DEF,
  type FacsimilePage,
  type FacsimileModel,
  type ScoreDefModel,
  type StaffGroupModel,
  type ZoneModel,
  replaceScoreDef,
  replaceOpeningScoreDef,
  scoreDefinitions,
} from "../mei-facsimile.ts";
import { scoreSegments } from "../mei-segments.ts";

// A minimal header for the generated scores; production headers come from
// buildPieceHead (source-metadata.ts).
const HEAD =
  '   <meiHead xml:id="head-1">\n      <fileDesc xml:id="fileDesc-1"/>\n   </meiHead>';

const twoPages: FacsimilePage[] = [
  {
    image: "img/01.jpg",
    width: 2000,
    height: 2581,
    measures: [
      { ulx: 127, uly: 259, lrx: 1036, lry: 804 },
      { ulx: 142, uly: 767, lrx: 1016, lry: 1334 },
    ],
  },
  {
    image: "img/02.jpg",
    width: 2000,
    height: 2581,
    measures: [{ ulx: 238, uly: 244, lrx: 1005, lry: 790 }],
  },
];

const model = () => ({ ...initialFacsimileModel(twoPages), headXml: HEAD });

/** A score definition without the xml:ids a parse reads back. */
const withoutIds = (scoreDef: ScoreDefModel): ScoreDefModel => ({
  ...scoreDef,
  staves: scoreDef.staves.map(({ id: _id, ...staff }) => staff),
  groups: scoreDef.groups.map(({ id: _id, ...group }) => group),
});

test("stage A: surfaces, graphics and labelled zones — no measures, no breaks", () => {
  const mei = buildFacsimileMei(model());
  assert.equal(SyntaxValidator.validate(mei), true);
  assert.equal((mei.match(/<surface /g) ?? []).length, 2);
  assert.equal((mei.match(/<graphic /g) ?? []).length, 2);
  assert.equal((mei.match(/<zone /g) ?? []).length, 3);
  assert.equal((mei.match(/<measure /g) ?? []).length, 0);
  assert.equal((mei.match(/<pb /g) ?? []).length, 0);
  assert.ok(mei.includes('target="img/01.jpg"'));
  // Zones carry their measure labels, numbered continuously across pages.
  assert.ok(mei.includes('<zone xml:id="zone-1-1" type="measure" n="1"'));
  assert.ok(mei.includes('<zone xml:id="zone-2-1" type="measure" n="3"'));
});

test("stage C: a pb per page, an sb per flagged measure (except page starts); breaks carry @n", () => {
  const m = model();
  // Page 1's two boxes are two systems (stacked), so its second measure is a
  // system start — expect one <sb/> for it; page firsts are covered by <pb/>.
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.equal(SyntaxValidator.validate(mei), true);
  assert.equal((mei.match(/<pb /g) ?? []).length, 2);
  assert.equal((mei.match(/<sb /g) ?? []).length, 1);
  assert.equal((mei.match(/<measure /g) ?? []).length, 3);
  assert.ok(/<pb[^>]*facs="#surface-1"/.test(mei));
  // A page break carries its page number, a system break its order.
  assert.ok(/<pb xml:id="pb-1" n="1"/.test(mei));
  assert.ok(/<pb xml:id="pb-2" n="2"/.test(mei));
  assert.ok(/<sb xml:id="sb-1-2" n="1"/.test(mei));
});

test("measures and zones keep their xml:ids when one is added, removed or moved", () => {
  const built = buildFacsimileMei(model(), { withBreaks: true });
  const idsOf = (mei: string) =>
    [...mei.matchAll(/<measure xml:id="([^"]*)"[^>]*facs="#([^"]*)"/g)].map(
      (m) => `${m[1]} ${m[2]}`,
    );
  const before = idsOf(built);
  assert.ok(before.length > 2);
  assert.equal(before[0], "measure-1 zone-1-1");
  const parsed = parseFacsimileMei(built);
  // Unchanged, the score is built as it was.
  assert.equal(
    buildFacsimileMei(parsed, { withBreaks: true, taken: measureIdsIn(built) }),
    built,
  );
  // The first measure removed, and another put in its place.
  const [first, ...rest] = parsed.pages[0].zones;
  const { id: _i, zoneId: _z, ...added } = first;
  const changed = {
    ...parsed,
    pages: [{ ...parsed.pages[0], zones: [added, ...rest] }, parsed.pages[1]],
  };
  const after = idsOf(
    buildFacsimileMei(changed, {
      withBreaks: true,
      taken: measureIdsIn(built),
    }),
  );
  assert.deepEqual(after.slice(1), before.slice(1));
  assert.equal(
    after[0],
    `measure-${before.length + 1} zone-1-${parsed.pages[0].zones.length + 1}`,
  );
  // Every id is written once, also where the model carries one twice.
  const twice = {
    ...parsed,
    pages: [
      { ...parsed.pages[0], zones: [first, { ...first, pb: false }, ...rest] },
      parsed.pages[1],
    ],
  };
  const ids = [
    ...buildFacsimileMei(twice, { withBreaks: true }).matchAll(
      /xml:id="([^"]*)"/g,
    ),
  ].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
});

test("volta labels: alphanumeric labels are emitted and nextLabel advances their leading number", () => {
  const m = model();
  m.pages[0].zones[1].label = "1a";
  // Automatic numbering derives the next label from the previous one.
  assert.equal(nextLabel("1a"), "2");
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.ok(mei.includes('n="1a" facs="#zone-1-2"'));
});

test("measureLabels: movements count from 1, pickups are 0 at a movement start and halves inside one", () => {
  const m = (
    pickup = false,
    movementStart = false,
    override: string | null = null,
  ) => ({
    override,
    pickup,
    movementStart,
  });
  assert.deepEqual(
    measureLabels([m(true, true), m(), m(), m(true), m(), m(false, true), m()]),
    ["0", "1", "2a", "2b", "3", "1", "2"],
  );
  // A hand-set label before a pickup keeps its label.
  assert.deepEqual(measureLabels([m(), m(false, false, "7"), m(true), m()]), [
    "1",
    "7",
    "7b",
    "8",
  ]);
});

test("a pickup is emitted as metcon=false and parsed back", () => {
  const m = model();
  m.pages[0].zones[0].pickup = true;
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.ok(mei.includes('metcon="false" facs="#zone-1-1"'));
  assert.ok(!mei.includes('metcon="false" facs="#zone-1-2"'));
  assert.deepEqual(
    parseFacsimileMei(mei).pages[0].zones.map((z) => z.pickup),
    [true, false],
  );
});

test("repeats, endings and signs are emitted and parsed back; rebuilding reproduces the file", () => {
  const m = model();
  const [a, b] = m.pages[0].zones;
  Object.assign(a, { rptStart: true, ending: "1", signs: ["fine", "segno"] });
  Object.assign(b, { ending: "1", rptEnd: true, signs: ["toCoda"] });
  Object.assign(m.pages[1].zones[0], { ending: "2", signs: ["coda"] });
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.ok(mei.includes('left="rptstart" facs="#zone-1-1"'));
  assert.ok(mei.includes('right="rptend" facs="#zone-1-2"'));
  // Signs keep MEASURE_SIGNS order: segno at the left barline, Fine at the right.
  assert.ok(
    /func="segno" staff="1" tstamp="0"[\s\S]*func="fine" staff="1" tstamp="5"/.test(
      mei,
    ),
  );
  assert.ok(mei.includes('tstamp="5" place="above">To Coda</dir>'));
  // One ending per run; the page break between the runs stands outside both.
  assert.equal((mei.match(/<ending\b/g) ?? []).length, 2);
  assert.ok(
    /<\/ending>\s*<pb[^>]*facs="#surface-2"[^>]*>\s*<ending[^>]*n="2"/.test(
      mei,
    ),
  );

  const parsed = parseFacsimileMei(mei);
  const zones = parsed.pages.flatMap((pg) => pg.zones);
  assert.deepEqual(
    zones.map((z) => [
      z.rptStart ?? false,
      z.rptEnd ?? false,
      z.ending ?? "",
      z.signs ?? [],
    ]),
    [
      [true, false, "1", ["segno", "fine"]],
      [false, true, "1", ["toCoda"]],
      [false, false, "2", ["coda"]],
    ],
  );
  const rebuilt = buildFacsimileMei(
    { headXml: parsed.headXml, pages: parsed.pages } satisfies FacsimileModel,
    { withBreaks: true },
  );
  assert.equal(rebuilt, mei);
});

test("a double repeat is written as right=rptboth on its measure and parsed back", () => {
  const m = model();
  Object.assign(m.pages[0].zones[0], { rptBoth: true });
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.ok(mei.includes('right="rptboth" facs="#zone-1-1"'));
  assert.ok(!mei.includes('right="rptend"'));
  const zones = parseFacsimileMei(mei).pages[0].zones;
  assert.equal(zones[0].rptBoth, true);
  assert.equal(zones[0].rptEnd, undefined);
  assert.equal(zones[1].rptBoth, undefined);
});

test("an ending closes at a new section and before a measure without one", () => {
  const m = model();
  Object.assign(m.pages[0].zones[0], { ending: "1" });
  Object.assign(m.pages[0].zones[1], { ending: "1", division: "mdiv" });
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.equal((mei.match(/<ending\b/g) ?? []).length, 2);
  assert.equal((mei.match(/<\/ending>/g) ?? []).length, 2);
  // Each <mdiv> holds its own ending.
  for (const mdiv of mei.match(/<mdiv\b[\s\S]*?<\/mdiv>/g) ?? []) {
    assert.equal(
      (mdiv.match(/<ending\b/g) ?? []).length,
      (mdiv.match(/<\/ending>/g) ?? []).length,
    );
  }
});

test("parseFacsimileMei rejects input without an MEI header", () => {
  assert.throws(() => parseFacsimileMei("<mei><music/></mei>"), /no <meiHead>/);
});

test("parseFacsimileMei round-trips the model through both active stages", () => {
  const m = model();
  m.pages[0].zones[1].label = "1a";

  const stageA = parseFacsimileMei(buildFacsimileMei(m));
  assert.equal(stageA.hasMeasures, false);
  assert.equal(stageA.pages.length, 2);
  assert.deepEqual(
    stageA.pages[0].zones.map((z) => z.label),
    ["1", "1a"],
  );
  assert.deepEqual(stageA.pages[0].zones[0].box, {
    ulx: 127,
    uly: 259,
    lrx: 1036,
    lry: 804,
  });

  const stageC = parseFacsimileMei(buildFacsimileMei(m, { withBreaks: true }));
  assert.equal(stageC.hasMeasures, true);
  assert.equal(stageC.hasBreaks, true);
  // The system flags survive: page 1's second measure starts a system.
  assert.equal(stageC.pages[0].zones[1].sb, true);

  // Rebuilding from the parsed model reproduces the file byte-for-byte.
  const rebuilt = buildFacsimileMei(
    { headXml: stageC.headXml, pages: stageC.pages } satisfies FacsimileModel,
    { withBreaks: true },
  );
  assert.equal(rebuilt, buildFacsimileMei(m, { withBreaks: true }));
});

test("staff and grand-staff boxes are not written; padZones grows each measure zone by the margin, clamped to the page", () => {
  const m = model();
  m.pages[0].staves = [
    { ulx: 100, uly: 300, lrx: 1000, lry: 360 },
    { ulx: 100, uly: 420, lrx: 1000, lry: 480 },
  ];
  m.pages[0].grandstaves = [{ ulx: 80, uly: 290, lrx: 1000, lry: 490 }];
  m.pages[1].zones[0].box = { ulx: 10, uly: 5, lrx: 1990, lry: 2575 };
  const mei = buildFacsimileMei(m, { padZones: true });
  assert.equal(SyntaxValidator.validate(mei), true);
  assert.equal((mei.match(/<zone /g) ?? []).length, 3);
  assert.doesNotMatch(mei, /type="(staff|grandstaff)"/);
  // The margin is 1.5 % of the page's shorter side: 30 px on a 2000 px wide page.
  assert.ok(
    mei.includes(
      '<zone xml:id="zone-1-1" type="measure" n="1" ulx="97" uly="229" lrx="1066" lry="834"/>',
    ),
  );
  assert.ok(
    mei.includes(
      '<zone xml:id="zone-2-1" type="measure" n="3" ulx="0" uly="0" lrx="2000" lry="2581"/>',
    ),
  );
  const parsed = parseFacsimileMei(mei);
  assert.equal(parsed.pages[0].staves, undefined);
  assert.equal(parsed.pages[0].grandstaves, undefined);
});

test("emptyMeasures: stage C measures hold staves with empty layers, no rests", () => {
  const mei = buildFacsimileMei(model(), {
    withBreaks: true,
    emptyMeasures: true,
  });
  assert.equal(SyntaxValidator.validate(mei), true);
  assert.equal((mei.match(/<measure /g) ?? []).length, 3);
  assert.equal((mei.match(/<mRest/g) ?? []).length, 0);
  // One empty layer per measure (addXmlIds gives each its xml:id).
  assert.equal((mei.match(/<layer\b[^>]*\/>/g) ?? []).length, 3);
  const parsed = parseFacsimileMei(mei);
  assert.equal(parsed.hasMeasures, true);
  assert.equal(parsed.hasBreaks, true);
});

test("replaceScoreDef swaps every <scoreDef> and leaves the measures alone", () => {
  const m = model();
  m.pages[1].zones[0].division = "mdiv";
  const mei = buildFacsimileMei(m, { withBreaks: true, emptyMeasures: true });
  const scoreDef = {
    ...DEFAULT_SCORE_DEF,
    staves: [
      { ...DEFAULT_SCORE_DEF.staves[0] },
      { ...DEFAULT_SCORE_DEF.staves[0], clefShape: "F", clefLine: 4 },
    ],
    keysig: "2f",
  };
  const replaced = replaceScoreDef(mei, scoreDef);
  assert.equal((replaced.match(/<scoreDef keysig="2f">/g) ?? []).length, 2);
  assert.equal((replaced.match(/<staffDef /g) ?? []).length, 4);
  assert.equal(parseFacsimileMei(replaced).scoreDef.staves.length, 2);
  // Measures are untouched: the same count, still with their single empty layer each.
  assert.equal((replaced.match(/<measure /g) ?? []).length, 3);
  assert.equal(
    replaced.replace(/<scoreDef[\s\S]*?<\/scoreDef>/g, ""),
    mei.replace(/<scoreDef[\s\S]*?<\/scoreDef>/g, ""),
  );
});

test("movements: a flagged zone opens a new <mdiv> with <pb> only, flags round-trip; the first zone never opens a second <mdiv>", () => {
  const m = model();
  // Page 2's first measure carries the page break (default) and starts a new
  // movement; its system break is implied by the pb, so no <sb/> is written.
  m.pages[1].zones[0].division = "mdiv";
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.equal(SyntaxValidator.validate(mei), true);
  assert.equal((mei.match(/<mdiv /g) ?? []).length, 2);
  assert.equal((mei.match(/<scoreDef\b/g) ?? []).length, 2);
  // The second movement holds page 2's break and measure, with nothing
  // between them.
  const second = mei.slice(mei.indexOf('<mdiv xml:id="mdiv-2"'));
  assert.ok(second.includes('facs="#zone-2-1"'));
  const beforeMeasure = second.slice(0, second.indexOf('facs="#zone-2-1"'));
  assert.ok(/<pb[^>]*facs="#surface-2"/.test(beforeMeasure));
  assert.ok(!/<sb\b/.test(beforeMeasure));

  const parsed = parseFacsimileMei(mei);
  const z = parsed.pages[1].zones[0];
  assert.equal(z.pb, true);
  assert.equal(z.sb, false);
  assert.equal(z.division, "mdiv");
  assert.equal(parsed.pages[0].zones[0].division, undefined);
  const rebuilt = buildFacsimileMei(
    { headXml: parsed.headXml, pages: parsed.pages },
    { withBreaks: true },
  );
  assert.equal(rebuilt, mei);

  const first = model();
  first.pages[0].zones[0].division = "mdiv";
  assert.equal(
    (buildFacsimileMei(first, { withBreaks: true }).match(/<mdiv /g) ?? [])
      .length,
    1,
  );
});

test("escapes markup-significant characters in labels and targets", () => {
  const m = model();
  m.pages[0].image = 'img/d\'un & "co".jpg';
  m.pages[0].zones[0].label = "1 & <2>";
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.match(mei, /target="img\/d'un &amp; &quot;co&quot;\.jpg"/);
  assert.match(mei, /n="1 &amp; &lt;2&gt;"/);
  // The values round-trip through the parser.
  const parsed = parseFacsimileMei(mei);
  assert.equal(parsed.pages[0].image, 'img/d\'un & "co".jpg');
  assert.equal(parsed.pages[0].zones[0].label, "1 & <2>");
});

test("an attribute carrying &apos; round-trips without double escaping", () => {
  // An externally authored file may escape the apostrophe; a rebuild must
  // emit it plainly, not re-escape the entity to &amp;apos;.
  const withApos = buildFacsimileMei(model(), { withBreaks: true }).replace(
    'type="measure" n="1"',
    'type="measure" n="l&apos;istesso"',
  );
  const parsed = parseFacsimileMei(withApos);
  assert.equal(parsed.pages[0].zones[0].label, "l'istesso");
  const rebuilt = buildFacsimileMei(
    { headXml: parsed.headXml, pages: parsed.pages },
    { withBreaks: true },
  );
  assert.ok(rebuilt.includes(`n="l'istesso"`));
  assert.ok(!rebuilt.includes("&amp;apos;"));
});

test("sortReadingOrder groups systems top-to-bottom and orders each left-to-right", () => {
  // Two systems, boxes handed in shuffled; expect row-major reading order.
  const shuffled = [
    { ulx: 0.5, uly: 0.6, lrx: 0.7, lry: 0.9 }, // row 2, middle
    { ulx: 0.5, uly: 0.1, lrx: 0.7, lry: 0.4 }, // row 1, middle
    { ulx: 0.1, uly: 0.11, lrx: 0.3, lry: 0.4 }, // row 1, left
    { ulx: 0.1, uly: 0.62, lrx: 0.3, lry: 0.9 }, // row 2, left
    { ulx: 0.8, uly: 0.09, lrx: 0.95, lry: 0.4 }, // row 1, right
  ];
  const ordered = sortReadingOrder(shuffled);
  assert.deepEqual(
    ordered.map((b) => [b.ulx, b.uly]),
    [
      [0.1, 0.11],
      [0.5, 0.1],
      [0.8, 0.09],
      [0.1, 0.62],
      [0.5, 0.6],
    ],
  );
});

test("a page with no detected measures still emits its surface", () => {
  const mei = buildFacsimileMei(
    initialFacsimileModel([
      { image: "img/01.jpg", width: 800, height: 600, measures: [] },
    ]),
  );
  assert.equal((mei.match(/<surface /g) ?? []).length, 1);
  assert.equal((mei.match(/<zone /g) ?? []).length, 0);
});

test("parseFacsimileMei reads a body that carries attributes", () => {
  const mei =
    `<mei><meiHead><fileDesc/></meiHead><music><body xml:id="b1"><mdiv><score><section>` +
    `<pb xml:id="p1" facs="#z1"/><measure xml:id="m1" facs="#z1" n="1"/>` +
    `</section></score></mdiv></body></music>` +
    `<facsimile><surface ulx="0" uly="0" lrx="799" lry="599">` +
    `<graphic target="img/01.jpg" width="800" height="600"/>` +
    `<zone xml:id="z1" type="measure" ulx="10" uly="20" lrx="110" lry="120"/>` +
    `</surface></facsimile></mei>`;
  const parsed = parseFacsimileMei(mei);
  assert.equal(parsed.hasMeasures, true);
  assert.equal(parsed.hasBreaks, true);
  assert.equal(parsed.pages[0].zones[0].pb, true);
});

test("relinkFacsimileImages retargets each surface and scales it to the image", () => {
  const mei =
    `<facsimile><surface xml:id="s1" ulx="0" uly="0" lrx="1999" lry="2580">` +
    `<graphic xml:id="g1" height="2581" target="img/01.jpg" width="2000"/>` +
    `<zone xml:id="z1" type="measure" ulx="200" uly="258" lrx="1000" lry="1290"/>` +
    `</surface><surface xml:id="s2">` +
    `<graphic xml:id="g2" target="img/02.jpg" width="2000" height="2581"/>` +
    `</surface></facsimile>`;
  // Half the width and height the encoding was authored against.
  const relinked = relinkFacsimileImages(mei, [
    { target: "../img/01.jpg", width: 1000, height: 1290 },
  ]);
  assert.match(
    relinked,
    /<graphic xml:id="g1" height="1290" target="\.\.\/img\/01\.jpg" width="1000"\/>/,
  );
  assert.match(
    relinked,
    /<zone xml:id="z1" type="measure" ulx="100" uly="129" lrx="500" lry="645"\/>/,
  );
  assert.match(
    relinked,
    /<surface xml:id="s1" ulx="0" uly="0" lrx="1000" lry="1290">/,
  );
  // A surface past the end of the sequence is left alone.
  assert.match(
    relinked,
    /<graphic xml:id="g2" target="img\/02\.jpg" width="2000" height="2581"\/>/,
  );
});

test("a self-closing surface is complete: the surface after it still parses", () => {
  const mei =
    `<mei><meiHead><fileDesc/></meiHead><music/>` +
    `<facsimile><surface xml:id="s1" n="1"/>` +
    `<surface xml:id="s2" n="2">` +
    `<graphic target="img/02.jpg" width="800" height="600"/>` +
    `<zone xml:id="z1" type="measure" ulx="10" uly="20" lrx="110" lry="120"/>` +
    `</surface></facsimile></mei>`;
  const parsed = parseFacsimileMei(mei);
  // The self-closing surface has no graphic and yields no page; the one
  // following it must not be swallowed by its match.
  assert.equal(parsed.pages.length, 1);
  assert.equal(parsed.pages[0].image, "img/02.jpg");
  assert.equal(parsed.pages[0].zones.length, 1);
});

test("relinkFacsimileImages leaves a self-closing surface as it is", () => {
  const mei =
    `<facsimile><surface xml:id="s1"/>` +
    `<surface xml:id="s2"><graphic target="img/02.jpg" width="100" height="100"/></surface></facsimile>`;
  const relinked = relinkFacsimileImages(mei, [
    { target: "../img/01.jpg", width: 50, height: 50 },
    { target: "../img/02.jpg", width: 50, height: 50 },
  ]);
  assert.ok(relinked.includes('<surface xml:id="s1"/>'));
  assert.match(
    relinked,
    /<graphic target="\.\.\/img\/02\.jpg" width="50" height="50"\/>/,
  );
});

test("relinkFacsimileImages leaves a surface whose graphic declares no size", () => {
  const mei = `<facsimile><surface><graphic target="img/01.jpg"/><zone ulx="10" uly="20" lrx="30" lry="40"/></surface></facsimile>`;
  const relinked = relinkFacsimileImages(mei, [
    { target: "../img/01.jpg", width: 800, height: 600 },
  ]);
  assert.match(relinked, /<zone ulx="10" uly="20" lrx="30" lry="40"\/>/);
  assert.match(relinked, /target="\.\.\/img\/01\.jpg"/);
  assert.match(relinked, /width="800"/);
});

test("buildBlankScoreMei: one pb and one seed measure per page, no facsimile", () => {
  const mei = buildBlankScoreMei(HEAD, 3);
  assert.equal(SyntaxValidator.validate(mei), true);
  assert.ok(!mei.includes("<facsimile>"));
  assert.equal((mei.match(/<pb /g) ?? []).length, 3);
  assert.ok(mei.includes('facs="#surface-2"'));
  assert.equal((mei.match(/<measure /g) ?? []).length, 3);
  // The parser sees encoded breaks and measures but no facsimile pages, which
  // is what makes the app's preview paginate on the pb markers.
  const parsed = parseFacsimileMei(mei);
  assert.equal(parsed.pages.length, 0);
  assert.equal(parsed.hasBreaks, true);
  assert.equal(parsed.hasMeasures, true);
});

test("buildBlankScoreMei without a page count seeds a single unpaged measure", () => {
  const mei = buildBlankScoreMei(HEAD, 0);
  assert.equal(SyntaxValidator.validate(mei), true);
  assert.ok(!mei.includes("<pb "));
  assert.equal((mei.match(/<measure /g) ?? []).length, 1);
});

// ---------------------------------------------------------------------------
// Score definition (score-setup pre-task)

const PLAIN = { clefDis: "", clefDisPlace: "", lines: 5, notationType: "" };

const THREE_STAVES: ScoreDefModel = {
  staves: [
    { clefShape: "G", clefLine: 2, ...PLAIN, label: "Violino" },
    { clefShape: "C", clefLine: 3, ...PLAIN, label: "" },
    { clefShape: "F", clefLine: 4, ...PLAIN, label: "Violoncello & Basso" },
  ],
  groups: [],
  keysig: "2f",
  meterCount: "3",
  meterUnit: "8",
  meterSym: "",
};

test("a model without a scoreDef emits the default score definition verbatim", () => {
  for (const mei of [
    buildFacsimileMei(model(), { withBreaks: true }),
    buildBlankScoreMei(HEAD, 2),
  ]) {
    assert.match(
      mei,
      /<scoreDef xml:id="scoreDef-1">\n\s*<staffGrp xml:id="staffGrp-1">\n\s*<staffDef xml:id="staffDef-1" n="1" lines="5" clef\.shape="G" clef\.line="2" meter\.count="4" meter\.unit="4"\/>\n\s*<\/staffGrp>\n\s*<\/scoreDef>/,
    );
  }
});

test("the score definition round-trips through both builders", () => {
  const facsimile = buildFacsimileMei(
    { ...model(), scoreDef: THREE_STAVES },
    { withBreaks: true },
  );
  const blank = buildBlankScoreMei(HEAD, 2, THREE_STAVES);
  for (const mei of [facsimile, blank]) {
    assert.equal(SyntaxValidator.validate(mei), true);
    assert.deepEqual(withoutIds(parseScoreDef(mei)), THREE_STAVES);
  }
  assert.deepEqual(
    withoutIds(parseFacsimileMei(facsimile).scoreDef),
    THREE_STAVES,
  );
  // The label with markup-significant characters is escaped in the emission.
  assert.ok(facsimile.includes(">Violoncello &amp; Basso</label>"));
});

test("given staff and group ids are written once, on the first movement, and read back", () => {
  const scoreDef: ScoreDefModel = {
    ...THREE_STAVES,
    staves: THREE_STAVES.staves.map((staff, i) => ({
      ...staff,
      id: `i${i + 1}`,
    })),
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
  };
  const m = { ...model(), scoreDef };
  m.pages[1].zones[0].division = "mdiv";
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.equal(SyntaxValidator.validate(mei), true);
  const ids = [...mei.matchAll(/\bxml:id="([^"]*)"/g)].map((x) => x[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ["i1", "i2", "i3", "g1"])
    assert.equal(ids.filter((x) => x === id).length, 1);
  const second = mei.slice(mei.indexOf('<mdiv xml:id="mdiv-2"'));
  assert.ok(!second.includes('xml:id="i1"'));
  assert.deepEqual(parseScoreDef(mei), scoreDef);

  const replaced = replaceScoreDef(mei, {
    ...scoreDef,
    staves: scoreDef.staves.map((staff) => ({
      ...staff,
      clefShape: "G",
      clefLine: 2,
    })),
  });
  const replacedIds = [...replaced.matchAll(/\bxml:id="(i\d|g1)"/g)].map(
    (x) => x[1],
  );
  assert.deepEqual(replacedIds, ["g1", "i1", "i2", "i3"]);
  assert.deepEqual(
    parseScoreDef(replaced).staves.map((staff) => staff.id),
    ["i1", "i2", "i3"],
  );
});

test("transposed staves round-trip with their own key signatures", () => {
  const scoreDef: ScoreDefModel = {
    ...THREE_STAVES,
    keysig: "2f",
    staves: [
      // Clarinet in B♭: written a major 2nd up, so no sharps or flats.
      {
        clefShape: "G",
        clefLine: 2,
        ...PLAIN,
        label: "Clarinetto in B",
        transDiat: -1,
        transSemi: -2,
      },
      // Horn in F written without a key signature.
      {
        clefShape: "G",
        clefLine: 2,
        ...PLAIN,
        label: "Corno in F",
        transDiat: -4,
        transSemi: -7,
        keysig: "0",
      },
      // Timpani without a key signature, not transposing.
      { clefShape: "F", clefLine: 4, ...PLAIN, label: "Timpani", keysig: "0" },
      { clefShape: "F", clefLine: 4, ...PLAIN, label: "Basso" },
    ],
  };
  const mei = buildBlankScoreMei(HEAD, 0, scoreDef);
  assert.match(
    mei,
    /<staffDef[^>]* n="1"[^>]* keysig="0" trans\.diat="-1" trans\.semi="-2"/,
  );
  assert.match(
    mei,
    /<staffDef[^>]* n="2"[^>]* keysig="0" trans\.diat="-4" trans\.semi="-7"/,
  );
  assert.match(mei, /<staffDef[^>]* n="3"[^>]* keysig="0" meter/);
  assert.doesNotMatch(mei, /<staffDef[^>]* n="4"[^>]* (keysig|trans)/);
  assert.deepEqual(withoutIds(parseScoreDef(mei)), scoreDef);
});

test("keysig 0 means no accidentals and emits no attribute", () => {
  const mei = buildFacsimileMei({
    ...model(),
    scoreDef: {
      ...DEFAULT_SCORE_DEF,
      staves: [{ clefShape: "F", clefLine: 4, ...PLAIN, label: "" }],
    },
  });
  assert.ok(!mei.includes("keysig"));
  assert.equal(parseScoreDef(mei).keysig, "0");
});

test("a symbol signature emits meter.sym instead of the numeric meter", () => {
  const cut: ScoreDefModel = {
    ...DEFAULT_SCORE_DEF,
    staves: [{ clefShape: "G", clefLine: 2, ...PLAIN, label: "" }],
    meterCount: "2",
    meterUnit: "2",
    meterSym: "cut",
  };
  const mei = buildFacsimileMei(
    { ...model(), scoreDef: cut },
    { withBreaks: true },
  );
  assert.ok(mei.includes('meter.sym="cut"'));
  assert.ok(!mei.includes("meter.count"));
  assert.deepEqual(withoutIds(parseScoreDef(mei)), cut);
  // Common time implies 4/4 on the parse.
  const common = parseScoreDef(
    '<scoreDef meter.sym="common"><staffGrp><staffDef n="1"/></staffGrp></scoreDef>',
  );
  assert.equal(common.meterSym, "common");
  assert.equal(common.meterCount, "4");
  assert.equal(common.meterUnit, "4");
});

test("parseScoreDef yields the default without a scoreDef or without staffDefs", () => {
  assert.deepEqual(parseScoreDef("<mei/>"), DEFAULT_SCORE_DEF);
  assert.deepEqual(
    parseScoreDef("<scoreDef><staffGrp/></scoreDef>"),
    DEFAULT_SCORE_DEF,
  );
  // The yielded model is a copy — editing it must not corrupt the default.
  const parsed = parseScoreDef("<mei/>");
  parsed.staves.push({ clefShape: "F", clefLine: 4, ...PLAIN, label: "" });
  assert.equal(DEFAULT_SCORE_DEF.staves.length, 1);
});

test("parseScoreDef reads a line break in a label as a space", () => {
  const def = parseScoreDef(
    `<scoreDef><staffGrp><staffGrp symbol="brace"><label>Hörner<lb xml:id="a"/>in F</label><labelAbbr>Hr.<lb xml:id="b"/>in F</labelAbbr>` +
      `<staffDef n="1" lines="5"><label>Flöte II,<lb/>Kleine Flöte</label><labelAbbr>Fl. &amp;<lb/>Kl.</labelAbbr></staffDef>` +
      `<staffDef n="2" lines="5"/></staffGrp></staffGrp></scoreDef>`,
  );
  assert.equal(def.staves[0].label, "Flöte II, Kleine Flöte");
  assert.equal(def.staves[0].labelAbbr, "Fl. & Kl.");
  assert.equal(def.groups[0].label, "Hörner in F");
  assert.equal(def.groups[0].labelAbbr, "Hr. in F");
});

test("parseScoreDef reads clef, key, meter and group symbol from child elements", () => {
  // The shape Verovio 6.4 writes for a MusicXML piano part.
  const piano = parseScoreDef(`<scoreDef xml:id="sd">
    <staffGrp xml:id="g0">
      <staffGrp xml:id="P1" bar.thru="true">
        <grpSym xml:id="gs" symbol="brace" />
        <label xml:id="l1">Piano</label>
        <staffDef xml:id="s1" n="1" lines="5" ppq="1">
          <clef xml:id="c1" shape="G" line="2" />
          <keySig xml:id="k1" sig="2f" />
          <meterSig xml:id="m1" count="3" unit="4" />
        </staffDef>
        <staffDef xml:id="s2" n="2" lines="5" ppq="1">
          <clef xml:id="c2" shape="F" line="4" />
          <keySig xml:id="k2" sig="2f" />
          <meterSig xml:id="m2" count="3" unit="4" />
        </staffDef>
      </staffGrp>
    </staffGrp>
  </scoreDef>`);
  assert.deepEqual(withoutIds(piano), {
    staves: [
      { clefShape: "G", clefLine: 2, ...PLAIN, label: "" },
      { clefShape: "F", clefLine: 4, ...PLAIN, label: "" },
    ],
    groups: [
      {
        start: 1,
        end: 2,
        symbol: "brace",
        label: "Piano",
        barThru: true,
        oneInstrument: false,
      },
    ],
    keysig: "2f",
    meterCount: "3",
    meterUnit: "4",
    meterSym: "",
  });
  // The score's key comes from the first staff without a transposition; an
  // octave clef and a meter symbol are read from the children too.
  const winds = parseScoreDef(`<scoreDef>
    <staffGrp>
      <staffDef n="1" lines="5" trans.diat="-1" trans.semi="-2">
        <clef shape="G" line="2" /><keySig sig="1s" /><meterSig sym="cut" />
      </staffDef>
      <staffDef n="2" lines="5">
        <clef shape="G" line="2" dis="8" dis.place="below" /><keySig sig="1f" />
      </staffDef>
    </staffGrp>
  </scoreDef>`);
  assert.equal(winds.keysig, "1f");
  assert.equal(winds.staves[0].keysig, undefined);
  assert.equal(winds.staves[1].clefDis, "8");
  assert.equal(winds.staves[1].clefDisPlace, "below");
  assert.equal(winds.meterSym, "cut");
  assert.equal(winds.meterCount, "2");
});

test("staff groups nest their staves in a symbol-carrying staffGrp and round-trip", () => {
  const piano: ScoreDefModel = {
    ...DEFAULT_SCORE_DEF,
    staves: [
      { clefShape: "G", clefLine: 2, ...PLAIN, label: "Piano" },
      { clefShape: "F", clefLine: 4, ...PLAIN, label: "" },
      { clefShape: "G", clefLine: 2, ...PLAIN, label: "Violino" },
    ],
    groups: [
      {
        start: 1,
        end: 2,
        symbol: "brace",
        label: "Piano & Co.",
        barThru: true,
        oneInstrument: true,
      },
    ],
  };
  const mei = buildFacsimileMei({ ...model(), scoreDef: piano });
  // The group label sits directly inside the staffGrp, escaped.
  assert.match(
    mei,
    /<staffGrp[^>]*symbol="brace"[^>]*>\n\s*<label[^>]*>Piano &amp; Co\.<\/label>/,
  );
  // One instrument: an <instrDef> follows the label.
  assert.match(mei, /Co\.<\/label>\n\s*<instrDef[^>]*\/>/);
  // The braced pair sits in its own staffGrp with barlines through; the
  // third staff stays outside it.
  assert.match(
    mei,
    /<staffGrp xml:id="staffGrp-2" symbol="brace" bar\.thru="true">[\s\S]*?n="2"[\s\S]*?<\/staffGrp>\n\s*<staffDef[^>]*n="3"/,
  );
  assert.deepEqual(withoutIds(parseScoreDef(mei)), piano);
  // A bracket without barlines through writes no bar.thru.
  const bracketed = {
    ...piano,
    groups: [
      {
        start: 2,
        end: 3,
        symbol: "bracket",
        label: "",
        barThru: false,
        oneInstrument: false,
      },
    ],
  };
  const bracketMei = buildFacsimileMei({ ...model(), scoreDef: bracketed });
  assert.ok(bracketMei.includes('symbol="bracket"'));
  assert.ok(!bracketMei.includes("bar.thru"));
  assert.ok(!bracketMei.includes("instrDef"));
  assert.deepEqual(withoutIds(parseScoreDef(bracketMei)), bracketed);
});

test("staff groups nest two levels deep and round-trip in document order", () => {
  const staff = { clefShape: "G", clefLine: 2, ...PLAIN, label: "" };
  const group = (
    start: number,
    end: number,
    symbol: string,
    label = "",
  ): StaffGroupModel => ({
    start,
    end,
    symbol,
    label,
    barThru: true,
    oneInstrument: false,
  });
  const orchestra: ScoreDefModel = {
    ...DEFAULT_SCORE_DEF,
    staves: Array.from({ length: 7 }, () => ({ ...staff })),
    // Woodwinds holding a flute pair, a single staff, then strings holding
    // the violins.
    groups: [
      group(1, 3, "bracket", "Legni"),
      group(1, 2, "brace", "Flauti"),
      group(5, 7, "bracket"),
      group(5, 6, "brace"),
    ],
  };
  const mei = buildFacsimileMei({ ...model(), scoreDef: orchestra });
  // The flute brace opens inside the woodwind bracket, after its label.
  assert.match(
    mei,
    /symbol="bracket" bar\.thru="true">\n\s*<label[^>]*>Legni<\/label>\n\s*<staffGrp[^>]*symbol="brace"/,
  );
  // Staff 4 stands outside every group, between the two brackets.
  assert.match(
    mei,
    /<\/staffGrp>\n\s*<staffDef[^>]*n="4"[^>]*\/>\n\s*<staffGrp[^>]*symbol="bracket"/,
  );
  assert.deepEqual(withoutIds(parseScoreDef(mei)), orchestra);
});

test("percussion, tablature and octave-displaced staves round-trip", () => {
  const mixed: ScoreDefModel = {
    ...DEFAULT_SCORE_DEF,
    staves: [
      {
        ...PLAIN,
        clefShape: "G",
        clefLine: 2,
        clefDis: "8",
        clefDisPlace: "below",
        label: "Tenore",
      },
      { ...PLAIN, clefShape: "perc", clefLine: 3, lines: 1, label: "Snare" },
      {
        ...PLAIN,
        clefShape: "TAB",
        clefLine: 3,
        lines: 6,
        notationType: "tab.guitar",
        label: "",
      },
      {
        ...PLAIN,
        clefShape: "TAB",
        clefLine: 3,
        lines: 7,
        notationType: "tab.lute.german",
        label: "Laute",
      },
    ],
  };
  const mei = buildFacsimileMei({ ...model(), scoreDef: mixed });
  assert.ok(mei.includes('clef.dis="8" clef.dis.place="below"'));
  assert.ok(mei.includes('lines="1" clef.shape="perc"'));
  // A modern tablature staff carries its notation type and the TAB clef; a
  // lute tablature staff carries no clef at all.
  assert.ok(
    mei.includes('lines="6" notationtype="tab.guitar" clef.shape="TAB"'),
  );
  assert.ok(
    mei.includes('lines="7" notationtype="tab.lute.german" meter.count'),
  );
  assert.deepEqual(withoutIds(parseScoreDef(mei)), mixed);
});

test("seed measures hold one resting staff per staffDef in both builders", () => {
  const facsimile = buildFacsimileMei(
    { ...model(), scoreDef: THREE_STAVES },
    { withBreaks: true },
  );
  const blank = buildBlankScoreMei(HEAD, 2, THREE_STAVES);
  for (const mei of [facsimile, blank]) {
    const measures = mei.match(/<measure[\s\S]*?<\/measure>/g) ?? [];
    assert.ok(measures.length > 0);
    for (const measure of measures) {
      assert.equal((measure.match(/<staff /g) ?? []).length, 3);
      assert.equal((measure.match(/<mRest\b/g) ?? []).length, 3);
      assert.ok(measure.includes('n="3"'));
    }
  }
});

test("a system with fewer staff boxes than the definition has staves optimizes the score", () => {
  const staff = DEFAULT_SCORE_DEF.staves[0];
  const zone = (uly: number, pb: boolean) => ({
    box: { ulx: 0, uly, lrx: 900, lry: uly + 400 },
    label: "",
    pb,
    sb: !pb,
  });
  const model = (boxes: number[]): FacsimileModel => ({
    headXml: HEAD,
    scoreDef: { ...DEFAULT_SCORE_DEF, staves: [staff, staff] },
    pages: [
      {
        image: "img/01.jpg",
        width: 1000,
        height: 1000,
        zones: [zone(0, true), zone(500, false)],
        staves: boxes.map((uly) => ({ ulx: 0, uly, lrx: 900, lry: uly + 60 })),
      },
    ],
  });
  const full = buildFacsimileMei(model([20, 150, 520, 650]), {
    withBreaks: true,
    emptyMeasures: true,
  });
  assert.doesNotMatch(full, /optimize/);
  const reduced = buildFacsimileMei(model([20, 150, 520]), {
    withBreaks: true,
    emptyMeasures: true,
  });
  assert.match(reduced, /<scoreDef[^>]* optimize="true"/);
  // Replacing the definition keeps it.
  assert.match(
    replaceScoreDef(reduced, DEFAULT_SCORE_DEF),
    /<scoreDef[^>]* optimize="true"/,
  );
});

test("measuredSurfaceIds: only pages holding measure zones", () => {
  const blank = { ...twoPages[0], measures: [] };
  const m = {
    ...initialFacsimileModel([blank, ...twoPages]),
    headXml: HEAD,
  };
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.deepEqual(measuredSurfaceIds(mei), ["surface-2", "surface-3"]);
});

test("reads a score in linear time whatever its comments hold", () => {
  // Comments the schema ignores: a long run of spaces before the header, and
  // many start tags with no end tag after them. Each made the old patterns
  // quadratic (128 KB of spaces took 8 s).
  const spaces = " ".repeat(512 * 1024);
  const openers = (name: string) => `<${name}>`.repeat(32 * 1024);
  const score = buildFacsimileMei(model(), { withBreaks: true });
  const crafted = score
    .replace("<meiHead", `<!--${spaces}--><meiHead`)
    .replace(
      "</mei>",
      `<!--${openers("surface")}${openers("scoreDef")}${openers("staffDef")}${openers("meiHead")}${openers("body")}${`<dir `.repeat(32 * 1024)}--></mei>`,
    );
  const started = performance.now();
  assert.deepEqual(measuredSurfaceIds(crafted), measuredSurfaceIds(score));
  assert.equal(parseFacsimileMei(crafted).pages.length, 2);
  parseScoreDef(crafted);
  replaceScoreDef(crafted, DEFAULT_SCORE_DEF);
  relinkFacsimileImages(crafted, []);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1000, `took ${Math.round(elapsed)} ms`);
});

test("reads a score in linear time when a comment holds the end of the element around it", () => {
  // The first </surface> and </body> sit in comments, so the start tags
  // before them in the element's content have no ">".
  const unclosed = (name: string, end: string) =>
    `<!--${`<${name} `.repeat(32 * 1024)}</${end}>-->`;
  const crafted = buildFacsimileMei(model(), { withBreaks: true })
    .replace("<graphic", `${unclosed("zone", "surface")}<graphic`)
    .replace("</section>", `${unclosed("dir", "body")}</section>`);
  assert.ok(
    crafted.includes("</surface>-->") && crafted.includes("</body>-->"),
  );
  const started = performance.now();
  measuredSurfaceIds(crafted);
  parseFacsimileMei(crafted);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1000, `took ${Math.round(elapsed)} ms`);
});

test("reads self-closing staff definitions after one named in a comment", () => {
  const mei =
    '<mei><music><body><mdiv><score><scoreDef meter.count="4" meter.unit="4"><staffGrp><!-- one <staffDef> per part -->' +
    '<staffDef n="1" lines="5" clef.shape="F" clef.line="4"/>' +
    '<staffDef n="2" lines="5" clef.shape="C" clef.line="3"/>' +
    "</staffGrp></scoreDef></score></mdiv></body></music></mei>";
  assert.deepEqual(
    parseScoreDef(mei).staves.map((s) => [s.clefShape, s.clefLine]),
    [
      ["F", 4],
      ["C", 3],
    ],
  );
});

// Three pages of three measures in one row each. Movement 1 holds measures
// 1–2; movement 2 starts at measure 3 and has three sections: 3–4 (named
// through the movement's first measure), 5–6 (starting in the middle of
// page 2) and 7–9 (starting at page 3's break). The score definition
// changes at measure 5, a section start, and at measure 8.
const ROW = [0, 1, 2].map((k) => ({
  ulx: 100 + 600 * k,
  uly: 300,
  lrx: 700 + 600 * k,
  lry: 800,
}));
const DIVIDED: Record<number, Partial<ZoneModel>> = {
  0: { mdivName: `Allegro & <Presto>` },
  2: {
    division: "mdiv",
    mdivName: `Menuetto "da capo"`,
    sectionName: `Menuetto's A & B`,
  },
  4: { division: "section", sectionName: "Trio <1>", defChange: true },
  6: { division: "section" },
  7: { defChange: true },
};
const dividedModel = (): FacsimileModel => {
  const m = {
    ...initialFacsimileModel(
      [1, 2, 3].map((p) => ({
        image: `img/0${p}.jpg`,
        width: 2000,
        height: 1000,
        measures: ROW,
      })),
    ),
    headXml: HEAD,
  };
  m.pages
    .flatMap((page) => page.zones)
    .forEach((zone, i) => {
      Object.assign(zone, DIVIDED[i] ?? {});
    });
  return m;
};
const divisionsOf = (m: FacsimileModel) =>
  m.pages.flatMap((page) =>
    page.zones.map(({ division, mdivName, sectionName, defChange }) => ({
      division,
      mdivName,
      sectionName,
      defChange,
    })),
  );

test("movements and sections: the divisions, names and score definition changes round-trip", () => {
  const m = dividedModel();
  const staff = DEFAULT_SCORE_DEF.staves[0];
  m.scoreDef = { ...DEFAULT_SCORE_DEF, keysig: "1s" };
  m.movementDefs = {
    2: {
      ...DEFAULT_SCORE_DEF,
      staves: [staff, { ...staff, clefShape: "F", clefLine: 4 }],
      meterCount: "3",
      meterUnit: "4",
    },
  };
  m.defChanges = {
    4: { keysig: "2f", meterCount: "6", meterUnit: "8" },
    7: { meterSym: "cut" },
  };
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.equal(SyntaxValidator.validate(mei), true);
  const parsed = parseFacsimileMei(mei);
  assert.deepEqual(divisionsOf(parsed), divisionsOf(m));
  assert.deepEqual(parsed.defChanges, m.defChanges);
  assert.deepEqual(
    Object.keys(parsed.movementDefs ?? {}),
    Object.keys(m.movementDefs),
  );
  assert.deepEqual(withoutIds(parsed.movementDefs![2]), m.movementDefs[2]);
  assert.deepEqual(withoutIds(parsed.scoreDef), m.scoreDef);
  assert.equal(
    buildFacsimileMei(
      {
        headXml: parsed.headXml,
        scoreDef: parsed.scoreDef,
        movementDefs: parsed.movementDefs,
        defChanges: parsed.defChanges,
        pages: parsed.pages,
      },
      { withBreaks: true },
    ),
    mei,
  );
});

test("movements and sections: a movement with sections holds one numbered, labelled <section> per section", () => {
  const mei = buildFacsimileMei(dividedModel(), { withBreaks: true });
  assert.ok(
    mei.includes(
      `<mdiv xml:id="mdiv-1" n="1" label="Allegro &amp; &lt;Presto&gt;">`,
    ),
  );
  assert.ok(
    mei.includes(
      `<mdiv xml:id="mdiv-2" n="2" label="Menuetto &quot;da capo&quot;">`,
    ),
  );
  // The movement without sections holds one <section> without a label.
  const first = mei.slice(mei.indexOf("<mdiv"), mei.indexOf("</mdiv>"));
  assert.deepEqual(first.match(/<section\b[^>]*>/g), [
    `<section xml:id="section-1">`,
  ]);
  const second = mei.slice(mei.indexOf(`<mdiv xml:id="mdiv-2"`));
  assert.deepEqual(second.match(/<section\b[^>]*>/g), [
    `<section xml:id="section-2-1" n="1" label="Menuetto's A &amp; B">`,
    `<section xml:id="section-2-2" n="2" label="Trio &lt;1&gt;">`,
    `<section xml:id="section-2-3" n="3">`,
  ]);
  // The sections stand directly in the score, after its definition.
  assert.match(
    second,
    /<\/scoreDef>\s*<section xml:id="section-2-1"[^>]*>\s*<measure xml:id="measure-3"/,
  );
  // A section that starts in the middle of a page holds the marker and its
  // first measure; one that starts at a page break holds the break.
  const content = (id: string) =>
    new RegExp(`<section xml:id="${id}"[^>]*>([\\s\\S]*?)</section>`).exec(
      mei,
    )![1];
  assert.match(content("section-2-1"), /^\s*<measure xml:id="measure-3"/);
  assert.match(content("section-2-1"), /<pb xml:id="pb-2"/);
  assert.match(
    content("section-2-2"),
    /^\s*<scoreDef xml:id="scoredef-change-1"\/>\s*<measure xml:id="measure-5"/,
  );
  assert.match(
    content("section-2-3"),
    /^\s*<pb xml:id="pb-3" n="3" facs="#surface-3"\/>\s*<measure xml:id="measure-7"/,
  );
  // A change on a measure inside a section stands directly before it.
  assert.match(
    content("section-2-3"),
    /<\/measure>\s*<scoreDef xml:id="scoredef-change-2"\/>\s*<measure xml:id="measure-8"/,
  );
  // A movement start implies the change and carries no marker.
  const marked = dividedModel();
  marked.pages[0].zones[2].defChange = true;
  assert.equal(
    (
      buildFacsimileMei(marked, { withBreaks: true }).match(
        /scoredef-change-/g,
      ) ?? []
    ).length,
    2,
  );
});

test("movements and sections: a score without sections keeps one <section> without a label per movement", () => {
  const m = model();
  m.pages[1].zones[0].division = "mdiv";
  const mei = buildFacsimileMei(m, { withBreaks: true });
  const body = mei
    .slice(mei.indexOf("<body"), mei.indexOf("</body>"))
    .replace(/<scoreDef[\s\S]*?<\/scoreDef>/g, "<scoreDef/>")
    .replace(/<measure ([^>]*)>[\s\S]*?<\/measure>/g, "<measure $1/>");
  assert.equal(
    body,
    `<body xml:id="body-1">
         <mdiv xml:id="mdiv-1" n="1">
            <score xml:id="score-1">
               <scoreDef/>
               <section xml:id="section-1">
               <pb xml:id="pb-1" n="1" facs="#surface-1"/>
               <measure xml:id="measure-1" n="1" facs="#zone-1-1"/>
               <sb xml:id="sb-1-2" n="1"/>
               <measure xml:id="measure-2" n="2" facs="#zone-1-2"/>
               </section>
            </score>
         </mdiv>
         <mdiv xml:id="mdiv-2" n="2">
            <score xml:id="score-2">
               <scoreDef/>
               <section xml:id="section-2">
               <pb xml:id="pb-2" n="2" facs="#surface-2"/>
               <measure xml:id="measure-3" n="3" facs="#zone-2-1"/>
               </section>
            </score>
         </mdiv>
      `,
  );
  // A section name on a movement without sections is not written.
  m.pages[1].zones[0].sectionName = "Trio";
  assert.equal(buildFacsimileMei(m, { withBreaks: true }), mei);
});

test("movements and sections: a file with one <section> per <mdiv> parses to movement starts only", () => {
  const mei = buildFacsimileMei(model(), { withBreaks: true }).replace(
    `<measure xml:id="measure-3"`,
    `</section></score></mdiv><mdiv><score><section><measure xml:id="measure-3"`,
  );
  const zones = parseFacsimileMei(mei).pages.flatMap((page) => page.zones);
  assert.deepEqual(
    zones.map((z) => z.division),
    [undefined, undefined, "mdiv"],
  );
  assert.ok(zones.every((z) => !z.sectionName && !z.defChange));
});

test("movements and sections: scoreSegments reads one segment per movement without sections and one per section", () => {
  const result = scoreSegments(
    buildFacsimileMei(dividedModel(), { withBreaks: true }),
  );
  assert.ok(result.ok, result.ok ? "" : result.message);
  assert.deepEqual(
    result.segments.map(({ id, kind, mdiv, label, n, measures, content }) => ({
      id,
      kind,
      mdiv,
      label,
      n,
      measures,
      content,
    })),
    [
      {
        id: "mdiv-1",
        kind: "mdiv",
        mdiv: "mdiv-1",
        label: "Allegro & <Presto>",
        n: "1",
        measures: 2,
        content: "section-1",
      },
      {
        id: "section-2-1",
        kind: "section",
        mdiv: "mdiv-2",
        label: "Menuetto's A & B",
        n: "1",
        measures: 2,
        content: "section-2-1",
      },
      {
        id: "section-2-2",
        kind: "section",
        mdiv: "mdiv-2",
        label: "Trio <1>",
        n: "2",
        measures: 2,
        content: "section-2-2",
      },
      {
        id: "section-2-3",
        kind: "section",
        mdiv: "mdiv-2",
        label: "",
        n: "3",
        measures: 3,
        content: "section-2-3",
      },
    ],
  );
  assert.deepEqual(result.segments[1].surfaces, ["surface-1", "surface-2"]);
  // Without sections, every movement is one segment.
  const plain = model();
  plain.pages[1].zones[0].division = "mdiv";
  const two = scoreSegments(buildFacsimileMei(plain, { withBreaks: true }));
  assert.ok(two.ok);
  assert.deepEqual(
    two.segments.map((s) => [s.id, s.kind, s.content]),
    [
      ["mdiv-1", "mdiv", "section-1"],
      ["mdiv-2", "mdiv", "section-2"],
    ],
  );
});

test("movements and sections: an ending closes at a section start", () => {
  const m = dividedModel();
  Object.assign(m.pages[1].zones[0], { ending: "1" });
  Object.assign(m.pages[1].zones[1], { ending: "1" });
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.equal(SyntaxValidator.validate(mei), true);
  for (const section of mei.match(/<section\b[\s\S]*?<\/section>/g) ?? [])
    assert.equal(
      (section.match(/<ending\b/g) ?? []).length,
      (section.match(/<\/ending>/g) ?? []).length,
    );
  assert.equal((mei.match(/<ending\b/g) ?? []).length, 2);
  const parsed = parseFacsimileMei(mei).pages[1].zones;
  assert.deepEqual(
    parsed.map((z) => z.ending),
    ["1", "1", undefined],
  );
});

test("movements and sections: replacing the score definition keeps the markers and the sections", () => {
  const mei = buildFacsimileMei(dividedModel(), {
    withBreaks: true,
    emptyMeasures: true,
  });
  const scoreDef = { ...DEFAULT_SCORE_DEF, keysig: "2f" };
  const outside = (text: string) =>
    text.replace(/<scoreDef\b[^>]*>[\s\S]*?<\/scoreDef>/g, "");
  for (const replaced of [
    replaceScoreDef(mei, scoreDef),
    replaceOpeningScoreDef(mei, scoreDef),
  ]) {
    assert.equal((replaced.match(/<scoreDef keysig="2f">/g) ?? []).length, 2);
    assert.equal(outside(replaced), outside(mei));
    assert.deepEqual(
      divisionsOf(parseFacsimileMei(replaced)),
      divisionsOf(dividedModel()),
    );
  }
});

// Four pages of three measures in one row each, 12 measures. Movement 1
// (measures 0–5) has two sections, A (0–1) and B (2–5); the key and meter
// change in the middle of A (1), at B's start (2), at page 2's break (3,
// without values) and directly before ending 1 (4). Movement 2 (6–8) has
// three staves of its own and changes the meter at 7; movement 3 (9–11) has
// no definition of its own and an empty change at 10.
const MOVEMENT_TWO: ScoreDefModel = {
  ...DEFAULT_SCORE_DEF,
  keysig: "1f",
  meterSym: "common",
  staves: [
    { ...DEFAULT_SCORE_DEF.staves[0], id: "flute", label: "Flute" },
    { ...DEFAULT_SCORE_DEF.staves[0], id: "oboe", label: "Oboe" },
    {
      ...DEFAULT_SCORE_DEF.staves[0],
      id: "cello",
      clefShape: "F",
      clefLine: 4,
      label: "Cello",
    },
  ],
  groups: [
    {
      id: "winds",
      start: 1,
      end: 2,
      symbol: "bracket",
      label: "",
      barThru: true,
      oneInstrument: false,
    },
  ],
};
const DEF_CHANGES = {
  1: { keysig: "3f", meterCount: "2", meterUnit: "4" },
  2: { meterSym: "cut" },
  4: { keysig: "0" },
  7: { meterCount: "6", meterUnit: "8" },
};
const MARKS: Record<number, Partial<ZoneModel>> = {
  0: { sectionName: "A" },
  1: { defChange: true },
  2: { division: "section", sectionName: "B", defChange: true },
  3: { defChange: true },
  4: { defChange: true, ending: "1" },
  5: { ending: "2" },
  6: { division: "mdiv" },
  7: { defChange: true },
  9: { division: "mdiv" },
  10: { defChange: true },
};
const threeMovements = (): FacsimileModel => {
  const m: FacsimileModel = {
    ...initialFacsimileModel(
      [1, 2, 3, 4].map((p) => ({
        image: `img/0${p}.jpg`,
        width: 2000,
        height: 1000,
        measures: ROW,
      })),
    ),
    headXml: HEAD,
    movementDefs: { 6: MOVEMENT_TWO },
    defChanges: DEF_CHANGES,
  };
  m.pages
    .flatMap((page) => page.zones)
    .forEach((zone, i) => Object.assign(zone, MARKS[i] ?? {}));
  return m;
};

test("score definitions: build, parse and build again gives the same file, with the movements' definitions and the changes' values", () => {
  const mei = buildFacsimileMei(threeMovements(), { withBreaks: true });
  assert.equal(SyntaxValidator.validate(mei), true);
  const parsed = parseFacsimileMei(mei);
  assert.deepEqual(parsed.movementDefs, { 6: MOVEMENT_TWO });
  assert.deepEqual(parsed.defChanges, DEF_CHANGES);
  assert.deepEqual(
    parsed.pages.flatMap((page) => page.zones.map((z) => !!z.defChange)),
    [
      false,
      true,
      true,
      true,
      true,
      false,
      false,
      true,
      false,
      false,
      true,
      false,
    ],
  );
  assert.equal(buildFacsimileMei(parsed, { withBreaks: true }), mei);
  // A movement whose own definition equals the one before is read as a copy.
  const same = threeMovements();
  same.movementDefs = { 6: MOVEMENT_TWO, 9: withoutIds(MOVEMENT_TWO) };
  const sameMei = buildFacsimileMei(same, { withBreaks: true });
  assert.equal(sameMei, mei);
  assert.deepEqual(Object.keys(parseFacsimileMei(sameMei).movementDefs!), [
    "6",
  ]);
});

test("score definitions: each movement opens with its own, and its measures have its staves", () => {
  const mei = buildFacsimileMei(threeMovements(), { withBreaks: true });
  const mdivs = mei.match(/<mdiv\b[\s\S]*?<\/mdiv>/g)!;
  assert.equal(mdivs.length, 3);
  const openings = mdivs.map((mdiv) => /<scoreDef\b[^>]*>/.exec(mdiv)![0]);
  assert.deepEqual(openings, [
    `<scoreDef xml:id="scoreDef-1">`,
    `<scoreDef xml:id="scoreDef-2" keysig="1f">`,
    `<scoreDef xml:id="scoreDef-3" keysig="1f">`,
  ]);
  const stavesPerMeasure = mdivs.map((mdiv) =>
    (mdiv.match(/<measure\b[\s\S]*?<\/measure>/g) ?? []).map(
      (measure) => (measure.match(/<staff /g) ?? []).length,
    ),
  );
  assert.deepEqual(stavesPerMeasure, [
    [1, 1, 1, 1, 1, 1],
    [3, 3, 3],
    [3, 3, 3],
  ]);
  // The ids of movement 2's staves and group are written once, in its own
  // definition; movement 3's copy carries none.
  for (const id of ["flute", "oboe", "cello", "winds"])
    assert.equal(mei.split(`xml:id="${id}"`).length - 1, 1, id);
  assert.match(mdivs[1], /xml:id="flute"/);
  const plain = (block: string) =>
    /<scoreDef\b[\s\S]*?<\/scoreDef>/
      .exec(block)![0]
      .replace(/ xml:id="[^"]*"/g, "");
  assert.equal(plain(mdivs[2]), plain(mdivs[1]));
  assert.notEqual(plain(mdivs[1]), plain(mdivs[0]));
});

test("score definitions: a change is written with its values where it starts, empty without", () => {
  const mei = buildFacsimileMei(threeMovements(), { withBreaks: true });
  assert.deepEqual(mei.match(/<scoreDef xml:id="scoredef-change-[^>]*>/g), [
    `<scoreDef xml:id="scoredef-change-1" keysig="3f" meter.count="2" meter.unit="4"/>`,
    `<scoreDef xml:id="scoredef-change-2" meter.sym="cut"/>`,
    `<scoreDef xml:id="scoredef-change-3"/>`,
    `<scoreDef xml:id="scoredef-change-4" keysig="0"/>`,
    `<scoreDef xml:id="scoredef-change-5" meter.count="6" meter.unit="8"/>`,
    `<scoreDef xml:id="scoredef-change-6"/>`,
  ]);
  // In the middle of a section, at a section start, after a page break and
  // directly before an ending.
  assert.match(
    mei,
    /<\/measure>\s*<scoreDef xml:id="scoredef-change-1"[^>]*\/>\s*<measure xml:id="measure-2"/,
  );
  assert.match(
    mei,
    /<section xml:id="section-1-2" n="2" label="B">\s*<scoreDef xml:id="scoredef-change-2"[^>]*\/>\s*<measure xml:id="measure-3"/,
  );
  assert.match(
    mei,
    /<pb xml:id="pb-2"[^>]*\/>\s*<scoreDef xml:id="scoredef-change-3"\/>\s*<measure xml:id="measure-4"/,
  );
  assert.match(
    mei,
    /<scoreDef xml:id="scoredef-change-4" keysig="0"\/>\s*<ending xml:id="ending-1"[^>]*>\s*<measure xml:id="measure-5"/,
  );
});

test("score definitions: entries at measures where none starts are not written and not read back", () => {
  const m = threeMovements();
  const plain = buildFacsimileMei(m, { withBreaks: true });
  m.movementDefs = { ...m.movementDefs, 0: MOVEMENT_TWO, 4: MOVEMENT_TWO };
  m.defChanges = { ...m.defChanges, 6: { keysig: "2s" }, 8: { keysig: "2s" } };
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.equal(mei, plain);
  const parsed = parseFacsimileMei(mei);
  assert.deepEqual(Object.keys(parsed.movementDefs!), ["6"]);
  assert.deepEqual(parsed.defChanges, DEF_CHANGES);
  // Without later definitions and values, the model's fields change nothing.
  const without = model();
  without.pages[1].zones[0].division = "mdiv";
  assert.equal(
    buildFacsimileMei(
      { ...without, movementDefs: {}, defChanges: {} },
      { withBreaks: true },
    ),
    buildFacsimileMei(without, { withBreaks: true }),
  );
  assert.equal(
    parseFacsimileMei(plain.replace(/scoredef-change/g, "x")).defChanges,
    undefined,
  );
});

test("score definitions: a sign stands at the right barline of the meter in force", () => {
  const m = threeMovements();
  const zones = m.pages.flatMap((page) => page.zones);
  for (const i of [0, 1, 2, 6, 7, 9]) zones[i].signs = ["fine"];
  const mei = buildFacsimileMei(m, { withBreaks: true });
  const tstamps = [...mei.matchAll(/<repeatMark [^>]*tstamp="(\d+)"/g)].map(
    (x) => x[1],
  );
  // 4/4, 2/4, cut, common, 6/8, common.
  assert.deepEqual(tstamps, ["5", "3", "3", "5", "7", "5"]);
});

test("scoreDefinitions lists every movement's opening and every change at the measure it starts at", () => {
  const mei = buildFacsimileMei(threeMovements(), { withBreaks: true });
  const starts = scoreDefinitions(mei);
  assert.deepEqual(
    starts.map(({ kind, id, measure, measureId, zone }) => [
      kind,
      id,
      measure,
      measureId,
      zone,
    ]),
    [
      ["movement", "scoreDef-1", 0, "measure-1", "zone-1-1"],
      ["change", "scoredef-change-1", 1, "measure-2", "zone-1-2"],
      ["change", "scoredef-change-2", 2, "measure-3", "zone-1-3"],
      ["change", "scoredef-change-3", 3, "measure-4", "zone-2-1"],
      ["change", "scoredef-change-4", 4, "measure-5", "zone-2-2"],
      ["movement", "scoreDef-2", 6, "measure-7", "zone-3-1"],
      ["change", "scoredef-change-5", 7, "measure-8", "zone-3-2"],
      ["movement", "scoreDef-3", 9, "measure-10", "zone-4-1"],
      ["change", "scoredef-change-6", 10, "measure-11", "zone-4-2"],
    ],
  );
  const values = starts.map((start) =>
    start.kind === "change" ? start.change : withoutIds(start.scoreDef),
  );
  assert.deepEqual(values, [
    DEFAULT_SCORE_DEF,
    DEF_CHANGES[1],
    DEF_CHANGES[2],
    {},
    DEF_CHANGES[4],
    withoutIds(MOVEMENT_TWO),
    DEF_CHANGES[7],
    withoutIds(MOVEMENT_TWO),
    {},
  ]);
  // A <scoreDef> an encoder enters between measures is none of them.
  const entered = mei.replace(
    `<measure xml:id="measure-9"`,
    `<scoreDef xml:id="key" keysig="2s"/><measure xml:id="measure-9"`,
  );
  assert.deepEqual(scoreDefinitions(entered), starts);
  assert.equal(
    parseFacsimileMei(entered).pages[2].zones[2].defChange,
    undefined,
  );
});

test("score definitions: replacing the score definition keeps the filled changes", () => {
  const mei = buildFacsimileMei(threeMovements(), { withBreaks: true });
  const markers = (text: string) =>
    text.match(/<scoreDef xml:id="scoredef-change-[^>]*>/g);
  const scoreDef = { ...DEFAULT_SCORE_DEF, keysig: "2s" };
  for (const replaced of [
    replaceScoreDef(mei, scoreDef),
    replaceOpeningScoreDef(mei, scoreDef),
  ])
    assert.deepEqual(markers(replaced), markers(mei));
});

test("score definitions: a system with fewer staff boxes than the opening definition has staves optimizes every movement", () => {
  const staff = DEFAULT_SCORE_DEF.staves[0];
  const page = (image: string, staves: number[]) => ({
    image,
    width: 1000,
    height: 1000,
    zones: [
      {
        box: { ulx: 0, uly: 0, lrx: 900, lry: 400 },
        label: "",
        pb: true,
        sb: false,
      },
      {
        box: { ulx: 0, uly: 500, lrx: 900, lry: 900 },
        label: "",
        pb: false,
        sb: true,
      },
    ],
    staves: staves.map((uly) => ({ ulx: 0, uly, lrx: 900, lry: uly + 60 })),
  });
  const m: FacsimileModel = {
    headXml: HEAD,
    scoreDef: { ...DEFAULT_SCORE_DEF, staves: [staff, staff] },
    pages: [
      page("img/01.jpg", [20, 150, 520, 650]),
      page("img/02.jpg", [20, 520]),
    ],
  };
  m.pages[1].zones[0].division = "mdiv";
  const mei = buildFacsimileMei(m, { withBreaks: true });
  assert.deepEqual(mei.match(/<scoreDef xml:id="scoreDef-\d"[^>]*>/g), [
    `<scoreDef xml:id="scoreDef-1" optimize="true">`,
    `<scoreDef xml:id="scoreDef-2" optimize="true">`,
  ]);
});
