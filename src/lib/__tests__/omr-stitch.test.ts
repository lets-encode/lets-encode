import { test } from "node:test";
import assert from "node:assert/strict";

import {
  measureCount,
  measureSlice,
  stitchPage,
  tiesInto,
  withLateStart,
  type PageSignatures,
  type SystemTranscriptions,
} from "../omr-stitch.ts";

// A staff transcription as the staff model writes it: one part, attributes on
// the first measure, no measure numbers.
const staff = (attributes: string, measures: string[]) =>
  `<?xml version='1.0' encoding='utf-8'?><score-partwise version="3.1"><part-list><score-part id="P2"><part-name>Piano</part-name></score-part></part-list><part id="P2">` +
  measures
    .map(
      (m, i) =>
        `<measure>${i === 0 ? `<attributes><divisions>1</divisions>${attributes}</attributes>` : ""}${m}</measure>`,
    )
    .join("") +
  `</part></score-partwise>`;
const rest =
  '<note><rest measure="yes"/><duration>4</duration><voice>1</voice></note>';
const G = "<clef><sign>G</sign><line>2</line></clef>";
const F = "<clef><sign>F</sign><line>4</line></clef>";
const KEY_TIME =
  "<key><fifths>-1</fifths></key><time><beats>3</beats><beat-type>4</beat-type></time>";

const partOf = (xml: string, k: number) =>
  new RegExp(`<part id="P${k}">([\\s\\S]*?)</part>`).exec(xml)![1];

const PLAIN: PageSignatures = { fifths: 0, time: null };
/** The page stitched where the score sets the key and meter `at` at every measure. */
const stitch = (
  systems: SystemTranscriptions[],
  clefs: string[],
  placements: number[][],
  at = PLAIN,
) =>
  stitchPage(
    systems,
    clefs,
    placements,
    systems.map((system) =>
      Array(Math.max(1, ...system.map(measureCount))).fill(at),
    ),
  );

test("staff k of every system becomes part k; systems follow with a system break", () => {
  const page = stitch(
    [
      [staff(KEY_TIME + G, [rest, rest]), staff(F, [rest, rest])],
      [staff(G, [rest]), staff(F, [rest])],
    ],
    ["G2", "F4"],
    [
      [0, 1],
      [0, 1],
    ],
  );
  assert.equal(page.parts, 2);
  assert.deepEqual(page.measuresPerSystem, [2, 1]);
  assert.equal((page.musicxml.match(/<score-part /g) ?? []).length, 2);
  const p1 = partOf(page.musicxml, 1);
  const p2 = partOf(page.musicxml, 2);
  assert.equal((p1.match(/<measure /g) ?? []).length, 3);
  assert.equal((p2.match(/<measure /g) ?? []).length, 3);
  // Measures are numbered through the part; the second system opens with a break on part 1 only.
  assert.match(p1, /<measure number="3"[^>]*><print new-system="yes"\/>/);
  assert.doesNotMatch(p2, /new-system/);
  assert.match(p1, /<measure number="1"/);
});

test("the key and time of the score are written to every part", () => {
  const page = stitch(
    [
      [
        staff(KEY_TIME + G, [rest]),
        staff(KEY_TIME + F, [rest]),
        staff(F, [rest]),
      ],
    ],
    ["G2", "F4", "F4"],
    [[0, 1, 2]],
    { fifths: -1, time: { beats: "3", beatType: "4", symbol: "" } },
  );
  for (const k of [1, 2, 3]) {
    const attributes = /<attributes>([\s\S]*?)<\/attributes>/.exec(
      partOf(page.musicxml, k),
    )![1];
    assert.match(
      attributes,
      /^<divisions>1<\/divisions><key><fifths>-1<\/fifths><\/key><time>/,
      `part ${k}`,
    );
    assert.ok(
      attributes.indexOf("<time>") < attributes.indexOf("<clef>"),
      `part ${k}: time before clef`,
    );
  }
});

test("a staff with fewer measures than its system is padded; a missing staff is empty measures", () => {
  const page = stitch(
    [
      [staff(G, [rest, rest, rest]), null],
      [staff(G, [rest]), staff(F, [rest, rest])],
    ],
    ["G2", "F4"],
    [
      [0, 1],
      [0, 1],
    ],
  );
  assert.deepEqual(page.measuresPerSystem, [3, 2]);
  const p2 = partOf(page.musicxml, 2);
  assert.equal((p2.match(/<measure /g) ?? []).length, 5);
  // The empty part opens with its clef, then stays empty.
  assert.match(
    p2,
    /^<measure number="1"><attributes><divisions>1<\/divisions><key><fifths>0<\/fifths><\/key><clef><sign>F<\/sign><line>4<\/line><\/clef><\/attributes><\/measure><measure number="2"\/>/,
  );
  // The padded measure of part 1 in system 2 is empty, not a rest.
  assert.match(partOf(page.musicxml, 1), /<measure number="5"\/>/);
});

test("no systems: an empty score", () => {
  const page = stitch([], [], []);
  assert.equal(page.parts, 0);
  assert.deepEqual(page.measuresPerSystem, []);
  assert.match(page.musicxml, /<part-list><\/part-list>/);
});

test("a short system fills the parts it is placed on and leaves the others empty", () => {
  const page = stitch(
    [
      [staff(KEY_TIME + G, [rest, rest]), staff(KEY_TIME + F, [rest, rest])],
      [staff(G, [rest]), staff(G, [rest]), staff(F, [rest])],
    ],
    ["G2", "G2", "F4"],
    [
      [1, 2],
      [0, 1, 2],
    ],
    { fifths: -1, time: { beats: "3", beatType: "4", symbol: "" } },
  );
  assert.equal(page.parts, 3);
  assert.deepEqual(page.measuresPerSystem, [2, 1]);
  // Part 1 (the voice) is empty through the first system, then gets the second system's top staff.
  assert.match(
    partOf(page.musicxml, 1),
    /^<measure number="1"><attributes><divisions>1<\/divisions><key><fifths>-1<\/fifths><\/key><time>[\s\S]*?<\/time><clef><sign>G<\/sign><line>2<\/line><\/clef><\/attributes><\/measure><measure number="2"\/><measure number="3"[^>]*><print new-system="yes"\/>/,
  );
  // The piano's right hand takes part 2 in both systems, with the key and time.
  assert.match(
    partOf(page.musicxml, 2),
    /<measure number="1"><attributes><divisions>1<\/divisions><key>/,
  );
  assert.equal(
    (partOf(page.musicxml, 3).match(/<measure number="\d+">/g) ?? []).length,
    3,
  );
});

test("a staff placed on -1 or beyond the definition is left out", () => {
  const page = stitch(
    [[staff(G, [rest]), staff(F, [rest]), staff(F, [rest])]],
    ["G2", "perc"],
    [[0, -1, 5]],
  );
  assert.equal(page.parts, 2);
  assert.match(
    partOf(page.musicxml, 2),
    /^<measure number="1"><attributes><divisions>1<\/divisions><key><fifths>0<\/fifths><\/key><clef><sign>percussion<\/sign><\/clef><\/attributes><\/measure>$/,
  );
});

const note = (step: string, octave: number) =>
  `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>4</duration><voice>1</voice></note>`;
const C3 = "<clef><sign>C</sign><line>3</line></clef>";
const clefsOf = (part: string) => part.match(/<clef>[\s\S]*?<\/clef>/g) ?? [];

test("the recognised clef is kept with its pitches, and the page opening names it", () => {
  const page = stitch([[staff(G, [note("B", 4)])]], ["C3"], [[0]]);
  const part = partOf(page.musicxml, 1);
  assert.deepEqual(clefsOf(part), [G]);
  assert.match(part, /<step>B<\/step><octave>4<\/octave>/);
  assert.deepEqual(page.openingClefs, ["G2"]);
  // A first clef equal to the one in force is no change.
  assert.deepEqual(stitch([[staff(G, [rest])]], ["G2"], [[0]]).openingClefs, [
    null,
  ]);
});

test("a repeated system clef is dropped, a different one is kept as a change", () => {
  const page = stitch(
    [
      [staff(F, [rest])],
      [staff(F, [rest])],
      [staff(C3, [rest])],
      [staff(C3, [rest])],
    ],
    ["F4"],
    [[0], [0], [0], [0]],
  );
  assert.deepEqual(clefsOf(partOf(page.musicxml, 1)), [F, C3]);
  assert.match(
    partOf(page.musicxml, 1),
    /<measure number="3"><print new-system="yes"\/><attributes><divisions>1<\/divisions><clef><sign>C</,
  );
});

test("a staff without a clef continues in the clef in force", () => {
  const page = stitch(
    [[staff(C3, [rest])], [staff("", [rest])], [staff(C3, [rest])]],
    ["F4"],
    [[0], [0], [0]],
  );
  // The change to C3 holds through the system without a clef, so the third system repeats it.
  assert.deepEqual(clefsOf(partOf(page.musicxml, 1)), [C3]);
});

test("a part a system leaves out keeps its clef", () => {
  const page = stitch(
    [
      [staff(G, [rest]), staff(C3, [rest])],
      [staff(G, [rest])],
      [staff(G, [rest]), staff(C3, [rest])],
    ],
    ["G2", "F4"],
    [[0, 1], [0], [0, 1]],
  );
  assert.deepEqual(clefsOf(partOf(page.musicxml, 2)), [C3]);
});

test("a clef change inside a staff is in force at the next system", () => {
  const change = `<attributes>${F}</attributes>${rest}`;
  const page = stitch(
    [[staff(G, [rest, change])], [staff(F, [rest])]],
    ["G2"],
    [[0], [0]],
  );
  assert.deepEqual(clefsOf(partOf(page.musicxml, 1)), [G, F]);
});

test("an octave clef is told apart from its plain form", () => {
  const G8 =
    "<clef><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>";
  assert.deepEqual(
    stitch([[staff(G8, [rest])]], ["G2-1"], [[0]]).openingClefs,
    [null],
  );
  assert.deepEqual(stitch([[staff(G8, [rest])]], ["G2"], [[0]]).openingClefs, [
    "G2-1",
  ]);
});

const key = (fifths: number) => `<key><fifths>${fifths}</fifths></key>`;
const time = (beats: number, type: number) =>
  `<time><beats>${beats}</beats><beat-type>${type}</beat-type></time>`;
const START = { fifths: -2, time: { beats: "3", beatType: "8", symbol: "" } };

test("a key or meter is reported where a majority of the staves reads another alike", () => {
  const G2 = ["G2", "G2", "G2"];
  const read = (attributes: string[], at: PageSignatures = START) =>
    stitch(
      [attributes.map((a) => staff(a + G, [rest]))],
      G2,
      [[0, 1, 2]],
      at,
    ).changes.map((c) => c.kind);
  assert.deepEqual(read([key(-2) + time(3, 8), "", ""]), []);
  assert.deepEqual(read([key(1), key(1), ""]), ["key"]);
  assert.deepEqual(read([time(2, 4), time(2, 4), time(2, 4)]), ["meter"]);
  // One staff of three, or staves that disagree.
  assert.deepEqual(read([key(1), "", ""]), []);
  assert.deepEqual(read([key(1), key(1), key(0)]), []);
  assert.deepEqual(read([time(2, 4), time(2, 4), time(4, 4)]), []);
  // A transposing staff is compared with its own key.
  const at = { fifths: 3, keys: [3, 3, 0], time: null };
  assert.deepEqual(read([key(3), key(3), key(0)], at), []);
  assert.deepEqual(read([key(4), key(4), key(1)], at), ["key"]);
  assert.deepEqual(read([key(4), key(4), key(0)], at), []);
});

test("a page whose first system has no transcription opens at the next system", () => {
  const page = stitch(
    [
      [null, null],
      [staff(key(-2) + G, [rest]), staff(F, [rest])],
    ],
    ["G2", "G2"],
    [
      [0, 1],
      [0, 1],
    ],
    START,
  );
  assert.deepEqual(page.openingClefs, [null, "F4"]);
  const p2 = partOf(page.musicxml, 2);
  assert.match(
    p2,
    /^<measure number="1"><attributes><divisions>1<\/divisions><key><fifths>-2<\/fifths><\/key><time>[\s\S]*?<\/time><clef><sign>F</,
  );
});

test("a meter read without the symbol of the common time in force is no change", () => {
  const common = {
    fifths: 0,
    time: { beats: "4", beatType: "4", symbol: "common" },
  };
  const page = stitch(
    [[staff(time(4, 4) + G, [rest]), staff(time(4, 4) + F, [rest])]],
    ["G2", "F4"],
    [[0, 1]],
    common,
  );
  assert.deepEqual(page.changes, []);
  assert.match(partOf(page.musicxml, 1), /<time symbol="common">/);
});

test("a note without a printed accidental is spelled by the key in force, an earlier accidental in its measure or its tie", () => {
  const note = (step: string, octave: number) =>
    `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>1</duration></note>`;
  const page = stitch(
    // The staff model read no key on this staff, and one B as flat by its own reading.
    [
      [
        staff(G, [
          note("F", 5) +
            "<note><pitch><step>C</step><octave>5</octave></pitch><duration>1</duration><accidental>natural</accidental></note>" +
            note("C", 5) +
            '<note><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/></note>',
          '<note><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/></note>' +
            "<note><pitch><step>B</step><alter>-1</alter><octave>4</octave></pitch><duration>1</duration></note>" +
            "<note><pitch><step>F</step><alter>1</alter><octave>4</octave></pitch><duration>1</duration><accidental>sharp</accidental></note>",
        ]),
      ],
    ],
    ["G2"],
    [[0]],
    { fifths: 3, time: null },
  );
  const pitches = [
    ...partOf(page.musicxml, 1).matchAll(/<pitch>([\s\S]*?)<\/pitch>/g),
  ].map((m) =>
    m[1]
      .replace(/<\/?(step|octave)>/g, "")
      .replace(/<alter>(-?\d)<\/alter>/, "($1)"),
  );
  assert.deepEqual(pitches, [
    "F(1)5", // the key's F sharp
    "C5", // a printed natural
    "C5", // the natural carries through the measure
    "G(1)4", // the key's G sharp, tied over the barline
    "G(1)4",
    "B4", // the model's own flat goes: the key has none
    "F(1)4", // a printed sharp keeps the model's spelling
  ]);
});

test("a printed accidental is cautionary exactly when the key in force and earlier accidentals already give its pitch", () => {
  const printed = (
    step: string,
    alter: number,
    accidental: string,
    cautionary = false,
  ) =>
    `<note><pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ""}<octave>4</octave></pitch><duration>1</duration>` +
    `<accidental${cautionary ? ' cautionary="yes" parentheses="no"' : ""}>${accidental}</accidental></note>`;
  const page = stitch(
    // The staff model read no key, so it took every natural for cautionary.
    [
      [
        staff(G, [
          printed("F", 0, "natural", true) +
            printed("C", 1, "sharp") +
            printed("B", 0, "natural", true) +
            printed("F", 0, "natural", true),
        ]),
      ],
    ],
    ["G2"],
    [[0]],
    { fifths: 3, time: null },
  );
  const accidentals = [
    ...partOf(page.musicxml, 1).matchAll(/<accidental\b[^>]*>[^<]*/g),
  ].map((m) => m[0]);
  assert.deepEqual(accidentals, [
    "<accidental>natural", // cancels the key's F sharp
    '<accidental cautionary="yes" parentheses="no">sharp', // the key's C sharp again
    '<accidental cautionary="yes" parentheses="no">natural', // B is not in the key
    '<accidental cautionary="yes" parentheses="no">natural', // the F natural earlier in the measure
  ]);
});

test("a given key and meter are written in place of those read, which are reported", () => {
  const change =
    "<attributes><key><fifths>4</fifths></key><time><beats>2</beats><beat-type>4</beat-type></time></attributes>";
  const triplet =
    "<note><pitch><step>F</step><octave>4</octave></pitch><duration>4</duration><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification></note>";
  const own = { fifths: 1, time: { beats: "4", beatType: "4", symbol: "" } };
  const next = { fifths: 2, time: { beats: "3", beatType: "4", symbol: "" } };
  const { musicxml, changes } = stitchPage(
    [[staff(G + KEY_TIME, [triplet, change + triplet, triplet])]],
    ["G2"],
    [[0]],
    [[own, next, next]],
  );
  const measures = partOf(musicxml, 1).match(/<measure\b[\s\S]*?<\/measure>/g)!;
  assert.match(measures[0], /<fifths>1<\/fifths>/);
  assert.match(measures[0], /<beats>4<\/beats>/);
  assert.match(measures[1], /<fifths>2<\/fifths>/);
  assert.match(measures[1], /<beats>3<\/beats>/);
  assert.doesNotMatch(measures[2], /<key>|<time>/);
  assert.doesNotMatch(musicxml, /<fifths>-1<|<fifths>4</);
  // Only the attributes are replaced, not a tuplet's ratio.
  assert.equal((musicxml.match(/<time-modification>/g) ?? []).length, 3);
  assert.deepEqual(
    changes.map((c) => [c.kind, c.measure]),
    [
      ["key", 0],
      ["meter", 0],
      ["key", 1],
      ["meter", 1],
    ],
  );
});

test("a transposing part is written in its own key", () => {
  const { musicxml } = stitch(
    [[staff(G, [rest]), staff(G, [rest])]],
    ["G2", "G2"],
    [[0, 1]],
    { fifths: 3, keys: [3, 0], time: null },
  );
  assert.match(partOf(musicxml, 1), /<fifths>3<\/fifths>/);
  assert.match(partOf(musicxml, 2), /<fifths>0<\/fifths>/);
});

test("a slice of a transcription keeps the divisions in force", () => {
  const xml = staff(G, [
    rest,
    `<attributes><divisions>6</divisions></attributes>${rest}`,
    rest,
    `<attributes>${F}</attributes>${rest}`,
  ]);
  assert.equal(measureCount(xml), 4);
  assert.equal(measureCount(null), 0);
  const divisions = (from: number, to: number) =>
    measureSlice(xml, from, to)!.match(/<divisions>\d+<\/divisions>/g);
  assert.deepEqual(divisions(0, 1), ["<divisions>1</divisions>"]);
  assert.deepEqual(divisions(2, 3), ["<divisions>6</divisions>"]);
  const last = measureSlice(xml, 3, 9)!;
  assert.equal(measureCount(last), 1);
  assert.match(
    last,
    /<attributes><divisions>6<\/divisions><clef><sign>F<\/sign>/,
  );
  assert.equal(measureSlice(xml, 4, 9), null);
  assert.equal(measureSlice(null, 0, 1), null);
});

test("a given key or meter that changes at a system start is written there", () => {
  const from = { fifths: 0, time: { beats: "4", beatType: "4", symbol: "" } };
  const to = { fifths: 2, time: { beats: "3", beatType: "8", symbol: "" } };
  const { musicxml } = stitchPage(
    [[staff(G, [rest])], [staff(G, [rest])], [staff(G, [rest])]],
    ["G2"],
    [[0], [0], [0]],
    [[from], [to], [to]],
  );
  const measures = partOf(musicxml, 1).match(/<measure\b[\s\S]*?<\/measure>/g)!;
  assert.match(measures[1], /<fifths>2<\/fifths>/);
  assert.match(measures[1], /<beats>3<\/beats><beat-type>8<\/beat-type>/);
  assert.doesNotMatch(measures[2], /<key>|<time>/);
});

test("a note tied into a slice keeps the alteration it is tied from", () => {
  const fSharp = (accidental: string, tie: string) =>
    `<note><pitch><step>F</step><alter>1</alter><octave>4</octave></pitch><duration>4</duration><tie type="${tie}"/>${accidental}</note>`;
  const xml = staff(G, [
    fSharp("<accidental>sharp</accidental>", "start"),
    fSharp("", "stop"),
  ]);
  const own = { fifths: 0, time: null };
  const ties = tiesInto(xml, 1, [own], 0);
  assert.deepEqual([...ties], [["F4", 1]]);
  assert.equal(tiesInto(xml, 0, [], 0).size, 0);
  const { musicxml } = stitchPage(
    [[measureSlice(xml, 1, 2)]],
    ["G2"],
    [[0]],
    [[own]],
    [[ties]],
  );
  assert.match(musicxml, /<step>F<\/step><alter>1<\/alter>/);
});

test("a staff that starts later than its system keeps the measures before it empty", () => {
  const note =
    "<note><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration></note>";
  const systems = (clef: string): SystemTranscriptions[] => [
    [staff(G, [rest, rest, rest]), withLateStart(staff(clef, [note, rest]), 1)],
  ];
  const measures = (page: { musicxml: string }) =>
    partOf(page.musicxml, 2).match(/<measure\b[\s\S]*?<\/measure>/g)!;
  assert.equal(measureCount(systems(F)[0][1]), 2);

  // The clef in force is not written again where the box starts.
  const page = stitch(systems(F), ["G2", "F4"], [[0, 1]]);
  assert.deepEqual(page.measuresPerSystem, [3]);
  assert.deepEqual(page.openingClefs, [null, null]);
  const [first, second, third] = measures(page);
  assert.match(first, /<sign>F<\/sign>/);
  assert.doesNotMatch(first, /<note>/);
  assert.match(second, /<step>D<\/step>/);
  assert.doesNotMatch(second, /<clef>/);
  assert.match(third, /<rest/);

  // Another clef changes there, not at the start of the page.
  const other = stitch(systems(F), ["G2", "G2"], [[0, 1]]);
  assert.deepEqual(other.openingClefs, [null, null]);
  assert.deepEqual(other.changes, [{ system: 0, kind: "clef", part: 1 }]);
  assert.match(measures(other)[0], /<sign>G<\/sign>/);
  assert.match(measures(other)[1], /<sign>F<\/sign>/);
  assert.deepEqual(other.clefs, ["G2", "F4"]);

  // A key the score changes before it starts moves nothing.
  const changed = stitchPage(
    systems(F),
    ["G2", "F4"],
    [[0, 1]],
    [[PLAIN, { fifths: 2, time: null }, { fifths: -1, time: null }]],
  );
  assert.match(measures(changed)[1], /<step>D<\/step>/);
  assert.match(measures(changed)[2], /<fifths>-1<\/fifths>/);

  // A slice before it starts holds none of it.
  const [, late] = systems(F)[0];
  assert.equal(measureSlice(late, 0, 1), null);
  assert.equal(measureCount(measureSlice(late, 0, 2)), 1);
  assert.equal(measureCount(measureSlice(late, 2, 3)), 1);
});
