import { test } from "node:test";
import assert from "node:assert/strict";

import {
  alignmentProblems,
  emptyTexts,
  leftOutText,
  submitQuestion,
} from "../align/problems.ts";
import type { MeasureInfo, Pin } from "../encoding-align.ts";
import type { AlignedEncoding } from "../encoding-merge.ts";

const measures = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    label: String(i + 1),
    events: new Map([[1, 1]]),
  }));

/** An aligned encoding with nothing to report, changed by `over`. */
const aligned = (over: Record<string, unknown> = {}): AlignedEncoding =>
  ({
    summary: { kind: "complete" },
    upload: "",
    layout: measures(4),
    file: measures(4),
    alignment: {
      ambiguous: [],
      conflicts: [null, null, null, null],
      matches: [0, 1, 2, 3].map((measure) => ({ measure, part: 0 })),
    },
    merged: {
      movedEvents: 0,
      crossStaffRemoved: 0,
      neighbourRemoved: 0,
    },
    problems: [],
    ...over,
  }) as unknown as AlignedEncoding;

const all = new Set([0, 1, 2, 3]);

test("alignmentProblems reports nothing for a clean alignment", () => {
  assert.deepEqual(alignmentProblems(aligned(), all), []);
});

test("alignmentProblems lists only the measures without a place for another piece", () => {
  const out = alignmentProblems(
    aligned({
      summary: { kind: "different" },
      problems: [{ text: "x", measure: 0 }],
    }),
    new Set([0]),
  );
  assert.deepEqual(
    out.map((p) => [p.text, p.unplaced]),
    [["Encoding measures 2–4: no place on the pages", [1, 2, 3]]],
  );
});

test("alignmentProblems lists uncertain, empty, differing and unplaced measures with their layout measures", () => {
  const out = alignmentProblems(
    aligned({
      alignment: {
        ambiguous: [1, 2],
        conflicts: [null, null, null, {}],
        matches: [null, ...[0, 1, 2].map((measure) => ({ measure, part: 0 }))],
      },
    }),
    new Set([0, 1, 2]),
  );
  assert.deepEqual(
    out.map((p) => [p.text, p.measures]),
    [
      ["Measures 2–3: placement not certain", [1, 2]],
      ["Measure 1: empty", [0]],
      ["Measure 4: differs from the encoding", [3]],
      ["Encoding measure 4: no place on the pages", []],
    ],
  );
});

test("alignmentProblems counts the moved marks and the cross-staff notes", () => {
  const out = alignmentProblems(
    aligned({
      merged: {
        movedEvents: 1,
        crossStaffRemoved: 1,
        neighbourRemoved: 1,
        changedAt: { dropped: [], moved: [2], crossStaff: [0, 1] },
      },
      problems: [
        { text: "Staff 3 is named but missing", measure: null },
        { text: "Measure 2 names a missing element", measure: 1 },
      ],
    }),
    all,
  );
  assert.deepEqual(
    out.map((p) => [p.text, p.measures]),
    [
      ["1 mark moved to the first staff from the encoding", []],
      ["2 cross-staff notes returned to their own staff", []],
      ["Staff 3 is named but missing", []],
      ["Measure 2 names a missing element", [1]],
    ],
  );
});

test("submitQuestion names the uncertain placements and the empty measures", () => {
  const ask = (ambiguous: number[], empty: number) =>
    submitQuestion(aligned({ alignment: { ambiguous }, summary: { empty } }));
  assert.equal(ask([], 0), null);
  assert.equal(
    ask([0, 1], 1),
    "2 placements are not certain, 1 measure is empty. Submit?",
  );
  assert.equal(ask([0], 0), "1 placement is not certain. Submit?");
  assert.equal(ask([], 2), "2 measures are empty. Submit?");
  assert.equal(
    submitQuestion(
      aligned({ alignment: { ambiguous: [] }, summary: { empty: 0 } }),
      true,
    ),
    "The score could not be shown. Submit?",
  );
});

test("leftOutText names what is left out", () => {
  assert.equal(
    leftOutText(["hairpin", "annot", "trill", "dynam", "hairpin", "turn"]),
    "6 marks left out: 1 dynamic, 2 hairpins, 2 ornaments, 1 other mark",
  );
  assert.equal(leftOutText(["dynam"]), "1 mark left out: 1 dynamic");
});

test("emptyTexts says why a measure is empty and what is to be done", () => {
  const layout = measures(8) as unknown as MeasureInfo[];
  const pin = (box: number, measure: number | null): Pin => ({
    box,
    slot: measure === null ? null : { measure, part: 0 },
  });
  // Every other measure holds one of the encoding.
  const texts = (boxes: number[], pins: Pin[], ways = true, empty = boxes) =>
    emptyTexts(
      boxes,
      layout,
      layout.map((_, i) =>
        empty.includes(i) ? null : { measure: i, part: 0 },
      ),
      pins,
      ways,
    );
  const advice =
    'If the page has music there, leave it: the notes are entered in the encoding task. If not, remove its box with "Correct boxes".';
  assert.deepEqual(texts([5], []), [
    `Measure 6 is empty: no encoding measure fits. ${advice}`,
  ]);
  assert.deepEqual(texts([2], [pin(3, 3), pin(4, 4)]), [
    `Measure 3 is empty: the anchored measure after it does not move up. ${advice}`,
  ]);
  // An anchored measure further on is not the reason.
  assert.deepEqual(texts([2], [pin(4, 4)], false), [
    "Measure 3 is empty: no encoding measure fits.",
  ]);
  // The next measure is empty as well; the one after it is anchored.
  assert.deepEqual(texts([2], [pin(4, 4)], false, [2, 3]), [
    "Measure 3 is empty: the anchored measure after it does not move up.",
  ]);
  assert.deepEqual(texts([1, 5], [pin(2, 2), pin(6, 6)], false), [
    "Measures 2, 6 are empty: the anchored measures after them do not move up.",
  ]);
  assert.deepEqual(texts([2, 7], [pin(2, null)]), [
    `Measure 3 is empty: it is anchored without an encoding measure. ${advice}`,
    `Measure 8 is empty: no encoding measure fits. ${advice}`,
  ]);
  assert.deepEqual(texts([6, 7], [pin(0, 0)]), [
    'Measures 7–8 are empty: no encoding measure fits. If the page has music there, leave them: the notes are entered in the encoding task. If not, remove their boxes with "Correct boxes".',
  ]);
  assert.deepEqual(texts([], [pin(3, 3)]), []);
});
