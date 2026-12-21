import { test } from "node:test";
import assert from "node:assert/strict";

import { scoreSegments } from "../mei-segments.ts";
import {
  BaseScoreError,
  segmentSpan,
  spliceSegment,
} from "../mei-page-splice.ts";
import {
  buildFacsimileMei,
  initialFacsimileModel,
  type FacsimilePage,
} from "../mei-facsimile.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";

// Three pages with 3, 4 and 4 measure zones.
const zones = (from: number, to: number) =>
  Array.from(
    { length: to - from + 1 },
    (_, i) => `<zone xml:id="z${from + i}" type="measure"/>`,
  ).join("");
const FACSIMILE =
  `<facsimile>` +
  `<surface xml:id="surface-1">${zones(1, 3)}</surface>` +
  `<surface xml:id="surface-2">${zones(4, 7)}</surface>` +
  `<surface xml:id="surface-3">${zones(8, 11)}</surface>` +
  `</facsimile>`;
const measure = (n: number) =>
  `<measure xml:id="m${n}" n="${n}" facs="#z${n}"><staff n="1"><layer n="1"><mRest/></layer></staff></measure>`;
const pb = (n: number) => `<pb xml:id="pb-${n}" facs="#surface-${n}"/>`;
const score = (body: string) =>
  `<mei><meiHead/><music>${FACSIMILE}<body>${body}</body></music></mei>`;

// Two movements. The first has one <section> that holds all its measures,
// as buildFacsimileMei writes it. The second has three sections; "B" starts
// in the middle of page 2 and ends in the middle of page 3.
const FIRST =
  `<mdiv xml:id="mv1" n="1" label="Allegro"><score><scoreDef xml:id="sd1"/>` +
  `<section xml:id="mv1-all">${pb(1)}${measure(1)}${measure(2)}${measure(3)}${pb(2)}${measure(4)}</section>` +
  `</score></mdiv>`;
const SECOND =
  `<mdiv xml:id="mv2" n="2"><score><scoreDef xml:id="sd2"/>` +
  `<section xml:id="A" n="1" label="Menuetto">${measure(5)}</section>` +
  `<section xml:id="B" n="2" label="Trio">${measure(6)}${measure(7)}${pb(3)}${measure(8)}${measure(9)}</section>` +
  `<section xml:id="C" n="3">${measure(10)}${measure(11)}</section>` +
  `</score></mdiv>`;
const base = score(FIRST + SECOND);

/** `mei` with every <mRest/> in the measures `ns` turned into a note. */
const encoded = (mei: string, ns: number[]): string =>
  ns.reduce(
    (text, n) =>
      text.replace(
        new RegExp(`(<measure xml:id="m${n}"[^>]*>.*?)<mRest/>`),
        '$1<note pname="c"/>',
      ),
    mei,
  );
const segmentsOf = (mei: string) => {
  const read = scoreSegments(mei);
  assert.ok(read.ok, read.ok ? "" : read.message);
  return read.segments;
};

test("scoreSegments: an mdiv with one section is one segment, an mdiv with three sections is three", () => {
  assert.deepEqual(segmentsOf(base), [
    {
      id: "mv1",
      kind: "mdiv",
      mdiv: "mv1",
      label: "Allegro",
      n: "1",
      measures: 4,
      surfaces: ["surface-1", "surface-2"],
      content: "mv1-all",
      definitions: ["sd1"],
    },
    {
      id: "A",
      kind: "section",
      mdiv: "mv2",
      label: "Menuetto",
      n: "1",
      measures: 1,
      surfaces: ["surface-2"],
      content: "A",
      definitions: ["sd2"],
    },
    {
      id: "B",
      kind: "section",
      mdiv: "mv2",
      label: "Trio",
      n: "2",
      measures: 4,
      surfaces: ["surface-2", "surface-3"],
      content: "B",
      definitions: [],
    },
    {
      id: "C",
      kind: "section",
      mdiv: "mv2",
      label: "",
      n: "3",
      measures: 2,
      surfaces: ["surface-3"],
      content: "C",
      definitions: [],
    },
  ]);
});

test("scoreSegments: a score from buildFacsimileMei reads as one segment per mdiv", () => {
  const box = (i: number) => ({
    ulx: 100 * i,
    uly: 10,
    lrx: 100 * i + 90,
    lry: 90,
  });
  const pages: FacsimilePage[] = [1, 2].map((p) => ({
    image: `img/0${p}.jpg`,
    width: 400,
    height: 200,
    measures: [box(0), box(1), box(2)],
  }));
  const model = initialFacsimileModel(pages);
  // The second measure of page 2 starts a movement.
  model.pages[1].zones[1].division = "mdiv";
  const head = buildPieceHead(
    { title: "Blank", composer: "" },
    emptySourceMetadata(),
    { date: "2026-12-21" },
  );
  const mei = buildFacsimileMei(
    { ...model, headXml: head },
    { withBreaks: true },
  );
  assert.deepEqual(
    segmentsOf(mei).map((s) => [s.id, s.kind, s.measures, s.surfaces]),
    [
      ["mdiv-1", "mdiv", 4, ["surface-1", "surface-2"]],
      ["mdiv-2", "mdiv", 2, ["surface-2"]],
    ],
  );
});

test("scoreSegments: a segment lists the score definitions that start in it", () => {
  const box = (i: number) => ({
    ulx: 100 * i,
    uly: 10,
    lrx: 100 * i + 90,
    lry: 90,
  });
  const pages: FacsimilePage[] = [1, 2].map((p) => ({
    image: `img/0${p}.jpg`,
    width: 400,
    height: 200,
    measures: [box(0), box(1), box(2)],
  }));
  const model = initialFacsimileModel(pages);
  const zones = model.pages.flatMap((page) => page.zones);
  // Movement 1: sections 0–1 and 2–3 with changes at 1, 2 and 3; movement 2
  // from 4 with a change at 5.
  Object.assign(zones[1], { defChange: true });
  Object.assign(zones[2], { division: "section", defChange: true });
  Object.assign(zones[3], { defChange: true });
  Object.assign(zones[4], { division: "mdiv" });
  Object.assign(zones[5], { defChange: true });
  const mei = buildFacsimileMei(
    { ...model, headXml: "<meiHead/>", defChanges: { 2: { keysig: "1s" } } },
    { withBreaks: true },
  );
  assert.deepEqual(
    segmentsOf(mei).map((s) => [s.id, s.definitions]),
    [
      ["section-1-1", ["scoreDef-1", "scoredef-change-1"]],
      ["section-1-2", ["scoredef-change-2", "scoredef-change-3"]],
      ["mdiv-2", ["scoreDef-2", "scoredef-change-4"]],
    ],
  );
  // An opening without an xml:id is listed as "", a <scoreDef> that is
  // neither an opening nor a change is not listed.
  const handmade = score(
    `<mdiv xml:id="mv"><score><scoreDef/>` +
      `<section xml:id="A">${measure(1)}<scoreDef xml:id="key" keysig="1s"/>${measure(2)}</section>` +
      `<section xml:id="B"><scoreDef xml:id="scoredef-change-9" keysig="2s"/>${measure(3)}</section>` +
      `</score></mdiv>`,
  );
  assert.deepEqual(
    segmentsOf(handmade).map((s) => [s.id, s.definitions]),
    [
      ["A", [""]],
      ["B", ["scoredef-change-9"]],
    ],
  );
});

test("scoreSegments: the sections are looked for inside a section that holds every measure", () => {
  // The form of the Signature Sound Vienna encodings: one section around
  // the piece, the named parts in it, endings beside the sections of a part.
  const mei = score(
    `<mdiv xml:id="mv"><score><section xml:id="all">` +
      `<section xml:id="Marsch">${measure(1)}${measure(2)}</section>` +
      `<section xml:id="Trio">` +
      `<section xml:id="Trio-A">${measure(3)}</section>` +
      `<ending xml:id="Trio-1" n="1.">${measure(4)}</ending>` +
      `</section>` +
      `</section></score></mdiv>`,
  );
  assert.deepEqual(
    segmentsOf(mei).map((s) => [s.id, s.kind, s.measures]),
    [
      ["Marsch", "section", 2],
      ["Trio", "section", 2],
    ],
  );
});

test("scoreSegments: a measure beside the sections of an mdiv is an error", () => {
  const mei = score(
    `<mdiv xml:id="mv"><score>` +
      `<section xml:id="A">${measure(1)}</section>` +
      `<ending xml:id="E" n="1.">${measure(2)}</ending>` +
      `<section xml:id="B">${measure(3)}</section>` +
      `</score></mdiv>`,
  );
  const read = scoreSegments(mei);
  assert.equal(read.ok, false);
  assert.equal(!read.ok && read.reason, "measures_outside_sections");
  assert.match(
    !read.ok ? read.message : "",
    /^Measure 2 of mv lies outside its sections\.$/,
  );
  // One section that does not hold every measure is the same case.
  const partly = scoreSegments(
    score(
      `<mdiv xml:id="mv"><score><section xml:id="all">` +
        `${measure(1)}<section xml:id="A">${measure(2)}</section>` +
        `</section></score></mdiv>`,
    ),
  );
  assert.equal(!partly.ok && partly.reason, "measures_outside_sections");
});

test("scoreSegments: a segment without an xml:id, or two with the same, is an error", () => {
  const unnamed = scoreSegments(
    score(
      `<mdiv xml:id="mv"><score>` +
        `<section>${measure(1)}</section>` +
        `<section xml:id="B">${measure(2)}</section>` +
        `</score></mdiv>`,
    ),
  );
  assert.equal(!unnamed.ok && unnamed.reason, "segment_without_id");
  const twice = scoreSegments(
    score(
      `<mdiv xml:id="mv"><score>` +
        `<section xml:id="A">${measure(1)}</section>` +
        `<section xml:id="A">${measure(2)}</section>` +
        `</score></mdiv>`,
    ),
  );
  assert.equal(!twice.ok && twice.reason, "duplicate_segment_id");
});

test("scoreSegments: an mdiv without measures is no segment, and a measure without @facs lies on the page of the last page break", () => {
  const mei = score(
    `<mdiv xml:id="empty"><score><section xml:id="none"/></score></mdiv>` +
      `<mdiv xml:id="mv"><score><section xml:id="all">` +
      `${pb(2)}<measure xml:id="x1"/><measure xml:id="x2"/>` +
      `</section></score></mdiv>`,
  );
  assert.deepEqual(
    segmentsOf(mei).map((s) => [s.id, s.measures, s.surfaces]),
    [["mv", 2, ["surface-2"]]],
  );
});

test("segmentSpan is the content of the element that holds the segment's notation", () => {
  const span = (id: string) => {
    const at = segmentSpan(base, id);
    assert.ok(at);
    return base.slice(at.from, at.to);
  };
  assert.equal(span("A"), measure(5));
  // An mdiv's span is its section's content: the score definition is outside.
  assert.equal(
    span("mv1"),
    `${pb(1)}${measure(1)}${measure(2)}${measure(3)}${pb(2)}${measure(4)}`,
  );
  assert.equal(segmentSpan(base, "mv2"), null);
});

test("spliceSegment takes the segment from the fork and everything else from the base", () => {
  // The fork encodes a measure in every segment and renames the first
  // movement; only segment B's change reaches the score.
  const fork = encoded(base, [2, 5, 6, 8, 10]).replace(
    'label="Allegro"',
    'label="Presto"',
  );
  assert.equal(spliceSegment(base, fork, "B"), encoded(base, [6, 8]));
  assert.equal(spliceSegment(base, base, "B"), base);
});

test("spliceSegment: an mdiv's score definition stays the base's", () => {
  const fork = encoded(base, [1]).replace(
    '<scoreDef xml:id="sd1"/>',
    '<scoreDef xml:id="sd1" keysig="2s"/>',
  );
  assert.equal(spliceSegment(base, fork, "mv1"), encoded(base, [1]));
});

test("spliceSegment rejects a fork that adds, drops, reorders or relinks a measure of the segment", () => {
  const extra = `<measure xml:id="new" n="7a"/>`;
  assert.throws(
    () =>
      spliceSegment(base, base.replace(measure(7), measure(7) + extra), "B"),
    /The submission adds a measure to Trio, numbered 7a\./,
  );
  assert.throws(
    () => spliceSegment(base, base.replace(measure(7), ""), "B"),
    /Measure 7 of Trio is missing from the submission\./,
  );
  assert.throws(
    () =>
      spliceSegment(
        base,
        base.replace(measure(6) + measure(7), measure(7) + measure(6)),
        "B",
      ),
    /The measures of Trio stand in another order in the submission, from measure 6 on\./,
  );
  assert.throws(
    () =>
      spliceSegment(
        base,
        base.replace('xml:id="m7" n="7" facs="#z7"', 'xml:id="m7" facs="#z6"'),
        "B",
      ),
    /Measure 7 of Trio is linked to another measure box in the submission\./,
  );
  // A measure moved in from another segment.
  assert.throws(
    () =>
      spliceSegment(
        base,
        base
          .replace(measure(5), "")
          .replace(measure(6), measure(5) + measure(6)),
        "B",
      ),
    /The submission adds a measure to Trio, numbered 5\./,
  );
});

test("spliceSegment rejects a measure xml:id that stands twice", () => {
  // In the fork's segment.
  assert.throws(
    () =>
      spliceSegment(
        base,
        base.replace(measure(7), measure(7) + measure(7)),
        "B",
      ),
    (e) =>
      e instanceof Error &&
      !(e instanceof BaseScoreError) &&
      /holds 4 measures in the score and 5 in the submission/.test(e.message),
  );
  // In the base, outside the segment: a fault of the campaign's score.
  const twice = base.replace('xml:id="m10"', 'xml:id="m5"');
  assert.throws(
    () => spliceSegment(twice, encoded(twice, [6]), "B"),
    (e) =>
      e instanceof BaseScoreError &&
      /^Two measures of the score have the same identifier \(m5\)\.$/.test(
        e.message,
      ),
  );
});

test("spliceSegment rejects a page break that is added, dropped or moved", () => {
  assert.throws(
    () => spliceSegment(base, base.replace(pb(3), ""), "B"),
    /The page break for page 3 is missing from the score with Trio taken from the submission\./,
  );
  assert.throws(
    () =>
      spliceSegment(
        base,
        base.replace(measure(6), measure(6) + '<pb facs="#surface-9"/>'),
        "B",
      ),
    /The submission adds a page break to Trio for page 9, which is not a page of the score\./,
  );
  assert.throws(
    () =>
      spliceSegment(
        base,
        base.replace(pb(3), "").replace(measure(8), measure(8) + pb(3)),
        "B",
      ),
    /A page break in Trio stands at another measure in the submission\./,
  );
});

test("spliceSegment: sections may be added inside a section, not inside an mdiv that is one segment", () => {
  const nested = base.replace(
    measure(6) + measure(7),
    `<section xml:id="B1">${measure(6)}${measure(7)}</section>`,
  );
  assert.equal(spliceSegment(base, nested, "B"), nested);
  const divided = base.replace(
    `${measure(3)}${pb(2)}${measure(4)}`,
    `${measure(3)}<section xml:id="late">${pb(2)}${measure(4)}</section>`,
  );
  assert.throws(
    () => spliceSegment(base, divided, "mv1"),
    /The submission changes the sections of Allegro: /,
  );
  const halves = base
    .replace(pb(1), `<section xml:id="one">${pb(1)}`)
    .replace(pb(2), `</section><section xml:id="two">${pb(2)}`)
    .replace(measure(4), `${measure(4)}</section>`);
  assert.throws(
    () => spliceSegment(base, halves, "mv1"),
    /The submission changes the movements or sections of the score\./,
  );
});

test("spliceSegment: faults of the base score are BaseScoreErrors, a fork without the segment is not", () => {
  assert.throws(
    () => spliceSegment(base, base, "nowhere"),
    (e) =>
      e instanceof BaseScoreError &&
      /^The score has no nowhere\.$/.test(e.message),
  );
  const outside = base.replace(
    `<section xml:id="C" n="3">${measure(10)}`,
    `${measure(10)}<section xml:id="C" n="3">`,
  );
  assert.throws(
    () => spliceSegment(outside, outside, "B"),
    (e) =>
      e instanceof BaseScoreError && /outside its sections/.test(e.message),
  );
  assert.throws(
    () => spliceSegment(base, base.replace('xml:id="B"', 'xml:id="Trio"'), "B"),
    (e) =>
      e instanceof Error &&
      !(e instanceof BaseScoreError) &&
      /^Trio is missing from the submission \(B\)\.$/.test(e.message),
  );
});

test("scoreSegments: the content of <parts> is not read", () => {
  const mei = score(
    `<mdiv xml:id="mv"><score><section xml:id="all">${measure(1)}${measure(2)}</section></score>` +
      `<parts><part><section xml:id="p1">${measure(3)}</section></part></parts></mdiv>`,
  );
  assert.deepEqual(
    segmentsOf(mei).map((s) => [s.id, s.kind, s.measures]),
    [["mv", "mdiv", 2]],
  );
});

test("scoreSegments: a measure in no mdiv of its own, and an element that does not end, are errors", () => {
  const reasonOf = (mei: string) => {
    const read = scoreSegments(mei);
    return read.ok ? "ok" : read.reason;
  };
  // An mdiv that holds measures beside its inner mdiv.
  assert.equal(
    reasonOf(
      score(
        `<mdiv xml:id="outer"><score><section xml:id="s0">${measure(1)}</section></score>` +
          `<mdiv xml:id="inner"><score><section xml:id="s1">${measure(2)}</section></score></mdiv></mdiv>`,
      ),
    ),
    "measures_outside_mdiv",
  );
  assert.equal(
    reasonOf(score(`<section xml:id="s">${measure(1)}</section>`)),
    "measures_outside_mdiv",
  );
  // The score cut off inside section B, and with a comment that does not end.
  assert.equal(
    reasonOf(base.slice(0, base.indexOf(measure(7)))),
    "not_well_formed",
  );
  assert.equal(
    reasonOf(base.replace('<section xml:id="B"', '<!-- <section xml:id="B"')),
    "not_well_formed",
  );
});

test("scoreSegments: an mdiv whose one section has no xml:id is an error", () => {
  const read = scoreSegments(
    score(
      `<mdiv xml:id="mv"><score><section>${measure(1)}</section></score></mdiv>`,
    ),
  );
  assert.equal(!read.ok && read.reason, "segment_without_id");
});

test("scoreSegments: zones are found after an empty surface and with single-quoted ids", () => {
  const mei =
    `<mei><music><facsimile><surface xml:id="s1"/>` +
    `<surface xml:id='s2'><zone type="measure" xml:id='za'/></surface></facsimile>` +
    `<body><mdiv xml:id="mv"><score><section xml:id="all">` +
    `<pb facs="#s1"/><measure xml:id="a" facs="#za"/>` +
    `</section></score></mdiv></body></music></mei>`;
  assert.deepEqual(segmentsOf(mei)[0].surfaces, ["s2"]);
});

test("spliceSegment: a fault the base score has in the segment itself is a BaseScoreError", () => {
  const isBaseFault = (pattern: RegExp) => (e: unknown) =>
    e instanceof BaseScoreError && pattern.test(e.message);
  // A measure xml:id of the segment stands in another segment too.
  const twice = base.replace('xml:id="m10"', 'xml:id="m6"');
  assert.throws(
    () => spliceSegment(twice, encoded(twice, [7]), "B"),
    isBaseFault(
      /^Two measures of the score have the same identifier \(m6\)\.$/,
    ),
  );
  // A page break of the segment stands in another segment too.
  const broken = base.replace(measure(11), pb(3) + measure(11));
  assert.throws(
    () => spliceSegment(broken, broken, "B"),
    isBaseFault(/^The score holds 2 page breaks for page 3\.$/),
  );
  // A measure of the segment has no xml:id.
  const unnamed = base.replace('<measure xml:id="m7" ', "<measure ");
  assert.throws(
    () => spliceSegment(unnamed, unnamed, "B"),
    isBaseFault(
      /^Measure 7 of Trio has no identifier \(xml:id\) in the score\.$/,
    ),
  );
  // The mdiv and its section share an xml:id.
  const shared = base.replace('xml:id="mv1-all"', 'xml:id="mv1"');
  assert.throws(
    () => spliceSegment(shared, shared, "mv1"),
    isBaseFault(/^The score holds Allegro more than once \(mv1\)\.$/),
  );
});

test("spliceSegment rejects a fork whose element is of another kind or stands twice", () => {
  const isForkFault = (pattern: RegExp) => (e: unknown) =>
    e instanceof Error &&
    !(e instanceof BaseScoreError) &&
    pattern.test(e.message);
  const asMdiv = base
    .replace('<section xml:id="B" n="2" label="Trio">', '<mdiv xml:id="B">')
    .replace(`${measure(9)}</section>`, `${measure(9)}</mdiv>`);
  assert.throws(
    () => spliceSegment(base, asMdiv, "B"),
    isForkFault(
      /^Trio is a section in the score and a movement in the submission\.$/,
    ),
  );
  const inside = base.replace(
    measure(6),
    `<section xml:id="B">${measure(6)}</section>`,
  );
  assert.throws(
    () => spliceSegment(base, inside, "B"),
    isForkFault(/^The submission holds Trio more than once \(B\)\.$/),
  );
});
