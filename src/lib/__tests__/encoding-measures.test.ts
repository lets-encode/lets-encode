import { test } from "node:test";
import assert from "node:assert/strict";

import { applyFileEdits, readMeasures } from "../encoding-align.ts";
import {
  applyMeasureEdits,
  dividedMeasureId,
  divideMeasure,
  divisionPoints,
  mergeMeasures,
  type MeasureEdit,
  type MeasureEditResult,
} from "../encoding-measures.ts";
import { upload } from "./encoding-fixture.ts";

const DEF = `<scoreDef meter.count="4" meter.unit="4"><staffGrp><staffDef n="1"/><staffDef n="2"/></staffGrp></scoreDef>`;
const file = (section: string) => upload(section, DEF);

const note = (id: string, dur = 4, attrs = "") =>
  `<note xml:id="${id}" pname="c" oct="4" dur="${dur}"${attrs}/>`;
const layer = (content: string, n = 1) => `<layer n="${n}">${content}</layer>`;
const staff = (n: number, ...layers: string[]) =>
  `<staff n="${n}">${layers.join("")}</staff>`;
const measure = (id: string, content: string, attrs = "") =>
  `<measure xml:id="${id}"${attrs}>${content}</measure>`;

const done = (result: MeasureEditResult): string => {
  assert.ok("mei" in result, "refused" in result ? result.refused : "");
  return result.mei;
};
const refused = (result: MeasureEditResult): string => {
  assert.ok("refused" in result, "not refused");
  return result.refused;
};
/** The text of the file's measures. */
const texts = (mei: string) =>
  readMeasures(mei).map((m) => mei.slice(m.start, m.end));
const divided = (section: string, beat: number) =>
  texts(done(divideMeasure(file(section), "a", beat, "new")));
const merged = (section: string) =>
  texts(done(mergeMeasures(file(section), "a", "b")));

const four = note("n1") + note("n2") + note("n3") + note("n4");

test("divideMeasure moves the notes from the beat on into a new measure", () => {
  assert.deepEqual(
    divided(
      measure("a", staff(1, layer(four)), ` n="7" left="dbl" right="end"`),
      3,
    ),
    [
      `<measure xml:id="a" n="7" left="dbl">${staff(1, layer(note("n1") + note("n2")))}</measure>`,
      `<measure xml:id="new" right="end">${staff(1, layer(note("n3") + note("n4")))}</measure>`,
    ],
  );
});

test("divideMeasure gives both parts a rest for the whole measure", () => {
  const [a, b] = divided(
    measure(
      "a",
      staff(1, layer(four)) + staff(2, layer(`<mRest xml:id="r"/>`)),
    ),
    3,
  );
  assert.ok(a.endsWith(`${staff(2, layer(`<mRest xml:id="r"/>`))}</measure>`));
  assert.ok(b.endsWith(`${staff(2, layer("<mRest/>"))}</measure>`));
});

test("divideMeasure cuts rests, and beams unless one note is left", () => {
  const eighths = (from: number, count: number) =>
    Array.from({ length: count }, (_, k) => note(`e${from + k}`, 8)).join("");
  const [a, b] = divided(
    measure(
      "a",
      staff(
        1,
        layer(`<rest xml:id="r" dur="2" dots="1"/>${note("n1")}`),
        layer(
          `${note("n2")}<beam xml:id="b1">${eighths(1, 4)}</beam>${note("n3")}`,
          2,
        ),
      ),
    ),
    3,
  );
  assert.equal(
    a,
    `<measure xml:id="a">${staff(1, layer(`<rest xml:id="r" dur="2"/>`), layer(`${note("n2")}<beam xml:id="b1">${eighths(1, 2)}</beam>`, 2))}</measure>`,
  );
  assert.equal(
    b,
    `<measure xml:id="new">${staff(1, layer(`<rest dur="4"/>${note("n1")}`), layer(`<beam>${eighths(3, 2)}</beam>${note("n3")}`, 2))}</measure>`,
  );
  const [c, d] = divided(
    measure(
      "a",
      staff(
        1,
        layer(
          `${note("n1", 4, ` dots="1"`)}<beam xml:id="b1">${eighths(1, 3)}</beam>${note("n2")}`,
        ),
      ),
    ),
    3,
  );
  assert.ok(
    c.includes(`dots="1"/>${note("e1", 8)}</layer>`),
    "one note, no beam",
  );
  assert.ok(d.includes(`<beam>${eighths(2, 2)}</beam>`));
});

test("divideMeasure leaves a clef before the barline and a grace note with its note", () => {
  const clef = `<clef shape="F" line="4"/>`;
  const grace = note("g", 8, ` grace="acc"`);
  const [a, b] = divided(
    measure("a", staff(1, layer(note("n1", 2) + clef + grace + note("n2", 2)))),
    3,
  );
  assert.ok(a.includes(`${clef}</layer>`));
  assert.ok(b.includes(`${layer(grace + note("n2", 2))}`));
});

test("divideMeasure writes a layer only where it has content", () => {
  const [a, b] = divided(
    measure("a", staff(1, layer(four), layer(note("v", 2), 2))),
    3,
  );
  assert.match(a, /<layer n="2">/);
  assert.doesNotMatch(b, /<layer n="2">/);
});

test("divideMeasure moves the marks with their notes and beats", () => {
  const [a, b] = divided(
    measure(
      "a",
      staff(1, layer(four)) +
        `<dynam xml:id="d1" tstamp="2" staff="1">p</dynam>` +
        `<dynam xml:id="d2" tstamp="3.5" staff="1">f</dynam>` +
        `<hairpin xml:id="h1" tstamp="1" tstamp2="0m+4"/>` +
        `<hairpin xml:id="h2" tstamp="1" tstamp2="0m+2.5"/>` +
        `<hairpin xml:id="h3" tstamp="4" tstamp2="1m+2"/>` +
        `<slur xml:id="s1" startid="#n2" endid="#n3"/>` +
        `<supplied><fermata xml:id="f1" startid="#n4"/></supplied>`,
    ) + measure("z", staff(1, layer(four.replaceAll("n", "z")))),
    3,
  );
  assert.ok(a.includes(`<dynam xml:id="d1" tstamp="2" staff="1">p</dynam>`));
  assert.ok(b.includes(`<dynam xml:id="d2" tstamp="1.5" staff="1">f</dynam>`));
  assert.ok(a.includes(`<hairpin xml:id="h1" tstamp="1" tstamp2="1m+2"/>`));
  assert.ok(a.includes(`<hairpin xml:id="h2" tstamp="1" tstamp2="0m+2.5"/>`));
  assert.ok(b.includes(`<hairpin xml:id="h3" tstamp="2" tstamp2="1m+2"/>`));
  assert.ok(a.includes(`<slur xml:id="s1" startid="#n2" endid="#n3"/>`));
  assert.ok(b.includes(`<fermata xml:id="f1" startid="#n4"/>`));
});

test("marks of earlier measures still end at the same place", () => {
  const before = (ends: string) =>
    measure(
      "y",
      staff(1, layer(note("y", 1))) + `<hairpin tstamp="1" tstamp2="${ends}"/>`,
    );
  const section = (ends: string) =>
    before(ends) +
    measure("a", staff(1, layer(note("n1", 2) + note("n2", 2)))) +
    measure("b", staff(1, layer(note("n3", 1)))) +
    measure("c", staff(1, layer(note("n4", 1))));
  const cut = (ends: string) => divided(section(ends), 3)[0];
  assert.match(cut("1m+2"), /tstamp2="1m\+2"/);
  assert.match(cut("1m+4"), /tstamp2="2m\+2"/);
  assert.match(cut("2m+1"), /tstamp2="3m\+1"/);
  const joined = (ends: string) => merged(section(ends))[0];
  assert.match(joined("1m+2"), /tstamp2="1m\+2"/);
  assert.match(joined("2m+1.5"), /tstamp2="1m\+5.5"/);
  assert.match(joined("3m+1"), /tstamp2="2m\+1"/);
});

test("divideMeasure is refused where something goes across the beat", () => {
  const at = (content: string, beat = 3) =>
    refused(
      divideMeasure(
        file(measure("a", staff(1, layer(four)) + staff(2, layer(content)))),
        "a",
        beat,
        "new",
      ),
    );
  assert.equal(
    at(note("x", 1)),
    "The measure cannot be split at beat 3: a note goes across it on staff 2.",
  );
  assert.match(
    at(
      `${note("x")}<tuplet num="3" numbase="2">${note("t1") + note("t2") + note("t3")}</tuplet>${note("w")}`,
    ),
    /a tuplet goes across it on staff 2/,
  );
  assert.match(
    at(`<bTrem><chord dur="1">${note("x", 1)}</chord></bTrem>`),
    /a tremolo goes across it/,
  );
  assert.match(at("<mRpt/>"), /there is a repeat sign or a rest over several/);
  assert.match(at(four.replaceAll("n", "q"), 5), /it lasts 4 beats/);
  assert.match(
    at(
      `<beam>${note("x", 8) + note("w", 2)}</beam>${note("v", 4, ` dots="1"`)}`,
    ),
    /a note goes across it/,
  );
});

test("a tuplet and a tremolo count with the length they sound", () => {
  const triplet = `<tuplet num="3" numbase="2">${note("t1") + note("t2") + note("t3")}</tuplet>`;
  const tremolo = `<fTrem beams="3">${note("f1", 2) + note("f2", 2)}</fTrem>`;
  const [a, b] = divided(measure("a", staff(1, layer(triplet + tremolo))), 3);
  assert.ok(a.includes(triplet));
  assert.ok(b.includes(tremolo));
});

test("notes that state their own ratio count with the length they sound", () => {
  const third = ` num="3" numbase="2"`;
  const triplet =
    note("t1", 8, third) + note("t2", 8, third) + note("t3", 8, third);
  const mei = file(
    measure("a", staff(1, layer(triplet + note("n4") + note("n5", 2)))),
  );
  assert.deepEqual(
    divisionPoints(mei, "a").map(({ beat, refused }) => [
      beat,
      refused === null,
    ]),
    [
      [2, true],
      [3, true],
      [4, false],
    ],
  );
});

test("a rest that states its own ratio is cut to lengths written without it", () => {
  const [a, b] = divided(
    measure(
      "a",
      staff(
        1,
        layer(
          `<rest xml:id="r" dur="2" dots="1" num="3" numbase="2"/>${note("n1", 2)}`,
        ),
      ),
    ),
    2,
  );
  assert.ok(a.includes(`<rest xml:id="r" dur="4"/>`));
  assert.ok(b.includes(`<rest dur="4"/>${note("n1", 2)}`));
});

test("divisionPoints gives the full beats, with a reason where one is not possible, and possible half beats", () => {
  const mei = upload(
    measure(
      "a",
      staff(
        1,
        layer(note("n1") + note("n2", 8) + note("n3", 8) + note("n4", 2)),
      ),
    ) +
      `<scoreDef meter.count="6" meter.unit="8"/>` +
      measure("b", staff(1, layer(note("n5", 4, ` dots="1"`)))) +
      measure("c", staff(1, layer(`<mRest/>`)) + "<ossia><staff/></ossia>"),
    DEF,
  );
  const points = (id: string) =>
    divisionPoints(mei, id).map(({ beat, refused }) => [
      beat,
      refused === null,
    ]);
  assert.deepEqual(points("a"), [
    [2, true],
    [2.5, true],
    [3, true],
    [4, false],
  ]);
  assert.deepEqual(points("b"), [
    [2, false],
    [3, false],
  ]);
  assert.match(
    divisionPoints(mei, "a").at(-1)!.refused!,
    /^The measure cannot be split at beat 4: a note goes across it on staff 1/,
  );
  assert.match(divisionPoints(mei, "c")[0].refused!, /there is an ossia/);
  assert.deepEqual(points("none"), []);
});

test("mergeMeasures joins the layers and moves the marks", () => {
  const [only, ...others] = merged(
    measure(
      "a",
      staff(1, layer(note("n1") + note("n2"))) +
        `<hairpin xml:id="h1" tstamp="2" tstamp2="1m+1"/>` +
        `<slur xml:id="s1" startid="#n2" endid="#n3"/>`,
      ` n="7" left="dbl" metcon="false"`,
    ) +
      "<sb/>" +
      measure(
        "b",
        staff(1, layer(note("n3") + note("n4"))) +
          `<dynam xml:id="d1" tstamp="2">f</dynam>` +
          `<hairpin xml:id="h2" tstamp="1" tstamp2="0m+2"/>` +
          `<hairpin xml:id="h3" tstamp="1" tstamp2="1m+2"/>`,
        ` n="8" right="end"`,
      ),
  );
  assert.deepEqual(others, []);
  assert.equal(
    only,
    `<measure xml:id="a" n="7" left="dbl" right="end">${staff(1, layer(four))}` +
      `<hairpin xml:id="h1" tstamp="2" tstamp2="0m+3"/>` +
      `<slur xml:id="s1" startid="#n2" endid="#n3"/>` +
      `<dynam xml:id="d1" tstamp="4">f</dynam>` +
      `<hairpin xml:id="h2" tstamp="3" tstamp2="0m+4"/>` +
      `<hairpin xml:id="h3" tstamp="3" tstamp2="1m+2"/></measure>`,
  );
});

test("mergeMeasures writes a rest for the whole measure beside notes as a timed one", () => {
  const rest = (id: string) => `<mRest xml:id="${id}"/>`;
  const long = note("n1", 2, ` dots="1"`);
  const [only] = merged(
    measure("a", staff(1, layer(long)) + staff(2, layer(rest("r1")))) +
      measure("b", staff(1, layer(rest("r2"))) + staff(2, layer(four))),
  );
  assert.equal(
    only,
    `<measure xml:id="a">` +
      staff(1, layer(`${long}<rest xml:id="r2" dur="1"/>`)) +
      staff(2, layer(`<rest xml:id="r1" dur="2" dots="1"/>${four}`)) +
      `</measure>`,
  );
});

test("mergeMeasures keeps one rest for the whole measure and points to it", () => {
  const [only] = merged(
    measure(
      "a",
      staff(1, layer(four)) + staff(2, layer(`<mRest xml:id="r1"/>`)),
    ) +
      measure(
        "b",
        staff(1, layer(note("n5", 1))) +
          staff(2, layer(`<mRest xml:id="r2"/>`)) +
          `<fermata startid="#r2"/>`,
      ),
  );
  assert.ok(only.includes(staff(2, layer(`<mRest xml:id="r1"/>`))));
  assert.ok(only.includes(`<fermata startid="#r1"/>`));
});

test("mergeMeasures fills the time before a layer or staff the first measure lacks", () => {
  const [only] = merged(
    measure("a", staff(1, layer(four))) +
      measure(
        "b",
        staff(1, layer(note("n5", 1)), layer(note("v", 1), 2)) +
          staff(2, layer(note("w", 1))),
      ),
  );
  assert.ok(only.includes(layer(`<space dur="1"/>${note("v", 1)}`, 2)));
  assert.ok(only.includes(staff(2, layer(`<space dur="1"/>${note("w", 1)}`))));
});

test("mergeMeasures is refused across a repeat, a change or an edge", () => {
  const a = (attrs = "") => measure("a", staff(1, layer(four)), attrs);
  const b = (attrs = "") => measure("b", staff(1, layer(note("n5", 1))), attrs);
  const reason = (section: string) =>
    refused(mergeMeasures(file(section), "a", "b"));
  assert.equal(
    reason(a(` right="rptend"`) + b()),
    "The two measures cannot be merged: a repeat sign stands between them.",
  );
  assert.match(reason(a() + b(` left="rptstart"`)), /a repeat sign/);
  assert.match(
    reason(`${a()}<scoreDef meter.count="3" meter.unit="4"/>${b()}`),
    /the key, the meter or a clef changes/,
  );
  assert.match(reason(`${a()}<ending n="1">${b()}</ending>`), /an ending/);
  assert.match(reason(`${a()}<section>${b()}</section>`), /a section/);
  assert.match(reason(a() + measure("c", "") + b()), /do not follow/);
  assert.match(reason(b() + a()), /do not follow/);
});

test("a measure divided and merged again is the same", () => {
  const section = measure(
    "a",
    staff(1, layer(four)) +
      staff(2, layer(`<mRest xml:id="r"/>`)) +
      `<dynam tstamp="1">p</dynam><hairpin tstamp="1" tstamp2="0m+4"/><dynam tstamp="3">f</dynam>`,
    ` n="1" right="end"`,
  );
  const mei = done(divideMeasure(file(section), "a", 3, "new"));
  assert.equal(done(mergeMeasures(mei, "a", "new")), file(section));
});

test("applyMeasureEdits makes the edits in order and names those it cannot make", () => {
  const mei = file(measure("a", staff(1, layer(four))));
  const first = { kind: "divide", id: "a", beat: 3, newId: "x" } as const;
  assert.equal(dividedMeasureId([]), "divided-measure-1");
  assert.equal(
    dividedMeasureId([{ ...first, newId: "divided-measure-1" }]),
    "divided-measure-2",
  );
  const { mei: edited, refused: left } = applyMeasureEdits(mei, [
    first,
    { kind: "divide", id: "x", beat: 2, newId: "y" },
    { kind: "merge", first: "a", second: "gone" },
  ]);
  assert.deepEqual(
    readMeasures(edited).map((m) => m.id),
    ["a", "x", "y"],
  );
  assert.deepEqual(left, [
    {
      edit: { kind: "merge", first: "a", second: "gone" },
      reason:
        "The two measures cannot be merged: they do not follow each other in the encoding.",
    },
  ]);
  assert.deepEqual(applyMeasureEdits(mei, []), { mei, refused: [] });
  // Read back from a record, the edits give the same text and ids.
  const edits: MeasureEdit[] = [
    first,
    { kind: "divide", id: "x", beat: 2, newId: "y" },
  ];
  assert.deepEqual(applyMeasureEdits(mei, JSON.parse(JSON.stringify(edits))), {
    mei: edited,
    refused: [],
  });
  // The edits of the measure sequence can name a new part.
  assert.deepEqual(
    readMeasures(
      applyFileEdits(edited, {
        removed: ["x"],
        added: [{ after: "y", id: "added-measure-1" }],
      }),
    ).map((m) => m.id),
    ["a", "y", "added-measure-1"],
  );
});
