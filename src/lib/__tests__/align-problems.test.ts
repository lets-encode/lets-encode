import { test } from "node:test";
import assert from "node:assert/strict";

import { alignmentProblems, leftOutText } from "../align/problems.ts";
import type { AlignedEncoding } from "../encoding-merge.ts";

const measures = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ label: String(i + 1) }));

/** An aligned encoding with nothing to report, changed by `over`. */
const aligned = (over: Record<string, unknown> = {}): AlignedEncoding =>
  ({
    summary: { kind: "complete" },
    upload: "",
    layout: measures(4),
    file: measures(4),
    alignment: { ambiguous: [], conflicts: [null, null, null, null] },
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
    [["File measures 2–4: no place on the pages", [1, 2, 3]]],
  );
});

test("alignmentProblems lists uncertain, differing and unplaced measures with their layout measures", () => {
  const out = alignmentProblems(
    aligned({
      alignment: { ambiguous: [1, 2], conflicts: [null, null, null, {}] },
    }),
    new Set([0, 1, 2]),
  );
  assert.deepEqual(
    out.map((p) => [p.text, p.measures]),
    [
      ["Measures 2–3: placement not certain", [1, 2]],
      ["Measure 4: differs from the file", [3]],
      ["File measure 4: no place on the pages", []],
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
      ["1 mark moved to the first staff from the file", []],
      ["2 cross-staff notes returned to their own staff", []],
      ["Staff 3 is named but missing", []],
      ["Measure 2 names a missing element", [1]],
    ],
  );
});

test("leftOutText names what is left out", () => {
  assert.equal(
    leftOutText(["hairpin", "annot", "trill", "dynam", "hairpin", "turn"]),
    "6 marks left out: 1 dynamic, 2 hairpins, 2 ornaments, 1 other mark",
  );
  assert.equal(leftOutText(["dynam"]), "1 mark left out: 1 dynamic");
});
