import { test } from "node:test";
import assert from "node:assert/strict";
import { passagesOf, placementOf } from "../encoding-align.ts";
import { alignEncoding, type EncodingInput } from "../encoding-merge.ts";
import {
  differenceOf,
  findPassages,
  type Passage,
} from "../encoding-passages.ts";
import { encodingProposal } from "../encoding-proposal.ts";
import { buildFacsimileMei, initialFacsimileModel } from "../mei-facsimile.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";

// A file as a string of pitches, one measure each: "abc" is three measures.
// An upper-case letter is the same pitch with lyrics of its own.
const upload = (music: string, events: Record<number, string> = {}): string =>
  `<mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.1"><meiHead/><music><body><mdiv><score><scoreDef><staffGrp><staffDef n="1" lines="5" clef.shape="G" clef.line="2"/></staffGrp></scoreDef><section>` +
  [...music]
    .map(
      (p, i) =>
        `<measure xml:id="m${i + 1}" n="${i + 1}"><staff n="1"><layer n="1"><note xml:id="n${i + 1}" pname="${p.toLowerCase()}" oct="4" dur="1">${p === p.toLowerCase() ? "" : `<verse><syl>la</syl></verse>`}</note></layer></staff>${events[i + 1] ?? ""}</measure>`,
    )
    .join("") +
  `</section></score></mdiv></body></music></mei>`;

/** The corrected score of a piece with `boxes` measures. */
const pages = (boxes: number): string =>
  buildFacsimileMei(
    {
      ...initialFacsimileModel([
        {
          image: "img/01.jpg",
          width: boxes * 100,
          height: 200,
          measures: Array.from({ length: boxes }, (_, k) => ({
            ulx: k * 100,
            uly: 10,
            lrx: k * 100 + 90,
            lry: 90,
          })),
        },
      ]),
      headXml: buildPieceHead(
        { title: "Lied", composer: "" },
        emptySourceMetadata(),
        { date: "2026-12-22" },
      ),
    },
    { withBreaks: true },
  );

const input = (
  music: string,
  boxes: number,
  more: Partial<EncodingInput> = {},
): EncodingInput => ({
  current: pages(boxes),
  corrected: null,
  upload: upload(music),
  preparation: "measure-detection",
  division: "segment",
  pins: [],
  ...more,
});

/** The pitches the merged score holds, per measure; "-" for none. */
const music = (mei: string): string =>
  [...mei.matchAll(/<measure\b[\s\S]*?<\/measure>/g)]
    .map((m) => /pname="(.)"/.exec(m[0])?.[1] ?? "-")
    .join("");
const spans = (passages: Passage[]) =>
  passages.map(
    ({ first, second }) => `${second.join(" ")} = ${first.join(" ")}`,
  );

test("a passage written out again goes to the measures of its first time, each ending to its own", () => {
  // Pages: abcd e f | g, with e and f as endings 1 and 2.
  const a = alignEncoding(input("abcdeabcdfg", 7));
  assert.deepEqual(spans(a.passages), ["m6 m7 m8 m9 = m1 m2 m3 m4"]);
  assert.equal(music(a.merged.mei), "abcdefg");
  assert.equal(a.summary.kind, "complete");
  assert.equal(a.merged.droppedMeasures, 0);
  assert.deepEqual(a.foundPassages, []);

  const marks = encodingProposal(
    a.merged.mei,
    input("abcdeabcdfg", 7).upload,
    a.record,
  );
  assert.deepEqual(
    marks.map((m) =>
      [
        m.rptStart && "start",
        m.ending && `ending ${m.ending}`,
        m.rptEnd && "end",
      ]
        .filter(Boolean)
        .join(" "),
    ),
    ["", "", "", "", "ending 1 end", "ending 2", ""],
  );
});

test("a passage without endings, later in the piece, and one written three times", () => {
  const once = alignEncoding(input("gabcdabcdf", 6));
  assert.equal(music(once.merged.mei), "gabcdf");
  const marks = encodingProposal(
    once.merged.mei,
    input("gabcdabcdf", 6).upload,
    once.record,
  );
  assert.deepEqual(
    marks.map((m) => [!!m.rptStart, !!m.rptEnd]),
    [
      [false, false],
      [true, false],
      [false, false],
      [false, false],
      [false, true],
      [false, false],
    ],
  );

  const thrice = alignEncoding(input("abcdabceabcf", 6));
  assert.equal(music(thrice.merged.mei), "abcdef");
  assert.deepEqual(
    encodingProposal(
      thrice.merged.mei,
      input("abcdabceabcf", 6).upload,
      thrice.record,
    ).map((m) => [m.ending, !!m.rptEnd]),
    [
      [undefined, false],
      [undefined, false],
      [undefined, false],
      ["1", true],
      ["2", true],
      ["3", false],
    ],
  );
});

test("a passage is assigned by itself only where both sides then hold as many measures", () => {
  // Printed twice on the pages: nothing to assign.
  const printed = alignEncoding(input("abcdabcd", 8));
  assert.deepEqual(printed.passages, []);
  assert.deepEqual(printed.foundPassages, []);
  assert.equal(music(printed.merged.mei), "abcdabcd");
  // Boxes are missing as well: the passage is found, not assigned.
  const short = alignEncoding(input("abcdabcdefga", 7));
  assert.deepEqual(short.passages, []);
  assert.deepEqual(spans(short.foundPassages), ["m5 m6 m7 m8 = m1 m2 m3 m4"]);
  // Rests in a row are no passage.
  assert.deepEqual(findPassages(upload("cccccccc"), [], 2).passages, []);
});

test("a differing measure at the start or end of the second time does not shift the passage", () => {
  // Two notes per measure: a variant keeps one of them.
  const two = (measures: string[]) =>
    upload(measures.join("")).replace(
      /<measure[\s\S]*<\/measure>/,
      measures
        .map(
          (pair, i) =>
            `<measure xml:id="m${i + 1}" n="${i + 1}"><staff n="1"><layer n="1">${[...pair].map((p) => `<note pname="${p}" oct="4" dur="2"/>`).join("")}</layer></staff></measure>`,
        )
        .join(""),
    );
  const found = (measures: string[]) =>
    spans(alignEncoding(input("", 6, { upload: two(measures) })).passages);
  const first = ["ab", "cd", "ef", "ga"];
  const [before, after] = [["gg"], ["bb"]];
  const want = ["m6 m7 m8 m9 = m2 m3 m4 m5"];
  assert.deepEqual(
    found([...before, ...first, "ac", "cd", "ef", "ga", ...after]),
    want,
  );
  assert.deepEqual(
    found([...before, ...first, "ab", "cd", "ef", "gc", ...after]),
    want,
  );
});

test("passages chosen by hand are kept in the record, also none", () => {
  const none = alignEncoding(input("abcdabcde", 5, { passages: [] }));
  assert.deepEqual(none.passages, []);
  assert.deepEqual(spans(none.foundPassages), ["m5 m6 m7 m8 = m1 m2 m3 m4"]);
  assert.deepEqual(passagesOf(none.record), { passages: [], chosen: true });

  // A return after other measures, as a written-out da capo.
  const chosen = [{ first: ["m1", "m2", "m3"], second: ["m8", "m9", "m10"] }];
  const back = alignEncoding(input("abcdefgabc", 7, { passages: chosen }));
  assert.equal(music(back.merged.mei), "abcdefg");
  assert.equal(back.summary.unplaced, 0);
  assert.deepEqual(passagesOf(back.record), { passages: chosen, chosen: true });
  assert.ok(
    encodingProposal(
      back.merged.mei,
      input("abcdefgabc", 7).upload,
      back.record,
    ).every((m) => !m.rptEnd && !m.rptStart),
  );
  // Found by itself, the record says so.
  const found = alignEncoding(input("abcdabcde", 5));
  assert.equal(passagesOf(found.record).chosen, false);
  assert.equal(passagesOf(found.record).passages.length, 1);
  assert.equal(placementOf(found.record).matches.length, 5);
});

test("a measure that repeats one without a place has none either", () => {
  const a = alignEncoding(
    input("abcdabcd", 3, {
      passages: [
        { first: ["m1", "m2", "m3", "m4"], second: ["m5", "m6", "m7", "m8"] },
      ],
    }),
  );
  assert.deepEqual(
    a.alignment.unplaced.map((s) => s.measure),
    [3, 7],
  );
});

test("a slur from the second time into the second ending starts at the first time's note", () => {
  const slur = (from: number, to: number) =>
    `<slur xml:id="s${from}" startid="#n${from}" endid="#n${to}" staff="1"/>`;
  const a = alignEncoding(
    input("abcdeabcdfg", 7, {
      upload: upload("abcdeabcdfg", {
        4: slur(4, 5),
        5: slur(5, 6),
        9: slur(9, 10),
      }),
    }),
  );
  assert.deepEqual(
    [
      ...a.merged.mei.matchAll(/<slur [^>]*startid="([^"]*)" endid="([^"]*)"/g),
    ].map((m) => `${m[1]} ${m[2]}`),
    ["#n4 #n5", "#n4 #n10"],
  );
  assert.deepEqual(a.problems, []);
});

test("differenceOf tells other notes from other lyrics and other marks", () => {
  const m = (text: string) =>
    `<measure n="1"><staff n="1"><layer n="1">${text}</layer></staff></measure>`;
  const note = (more = "", inner = "") =>
    `<note xml:id="x${Math.random()}" pname="c" dur="4"${more}>${inner}</note>`;
  assert.equal(differenceOf(m(note()), m(note())), null);
  assert.equal(differenceOf(m(note()), m(note(' dots="1"'))), "notes");
  assert.equal(
    differenceOf(
      m(note("", "<verse><syl>a</syl></verse>")),
      m(note("", "<verse><syl>b</syl></verse>")),
    ),
    "lyrics",
  );
  assert.equal(differenceOf(m(note()), m(note(' stem.dir="up"'))), "marks");
});
