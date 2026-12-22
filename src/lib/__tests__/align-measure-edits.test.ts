import { test } from "node:test";
import assert from "node:assert/strict";

import {
  measureName,
  withEdits,
  withoutEdits,
  type MeasureChoices,
} from "../align/measure-edits.ts";
import {
  editedFileIds,
  fileEditsOf,
  pinsOf,
  shiftPins,
  type FileEdits,
} from "../encoding-align.ts";
import type { MeasureEdit } from "../encoding-measures.ts";
import { alignEncoding, type EncodingInput } from "../encoding-merge.ts";
import { encodingProposal } from "../encoding-proposal.ts";
import { addXmlIds } from "../mei-ids.ts";
import { skeleton, upload } from "./encoding-fixture.ts";

const DEF = `<scoreDef meter.count="4" meter.unit="4"><staffGrp><staffDef n="1"/></staffGrp></scoreDef>`;
/** A measure of quarter notes, one per letter. */
const measure = (n: number, notes: string, attrs = "") =>
  `<measure n="${n}"${attrs}><staff n="1"><layer n="1">${[...notes]
    .map((pname) => `<note pname="${pname}" oct="4" dur="4"/>`)
    .join("")}</layer></staff></measure>`;
const file = (...notes: string[]) =>
  upload(notes.map((text, i) => measure(i + 1, text)).join(""), DEF);
const input = (
  boxes: number,
  mei: string,
  over: Partial<EncodingInput> = {},
): EncodingInput => ({
  current: skeleton([boxes]),
  corrected: null,
  upload: mei,
  preparation: "measure-detection",
  pins: [],
  ...over,
});
/** The notes each measure of a score holds. */
const notes = (mei: string) =>
  [...mei.matchAll(/<measure\b[\s\S]*?<\/measure>/g)].map(([text]) =>
    [...text.matchAll(/pname="(\w)"/g)].map((m) => m[1]).join(""),
  );

const divide = (id: string, beat: number, newId: string): MeasureEdit => ({
  kind: "divide",
  id,
  beat,
  newId,
});
const merge = (first: string, second: string): MeasureEdit => ({
  kind: "merge",
  first,
  second,
});
const m = (n: number) => `u-measure-${n}`;

test("alignEncoding places divided and merged measures and records them", () => {
  const mei = file("cdef", "gabc", "de", "fg");
  const changed = [divide(m(1), 3, "divided-measure-1"), merge(m(3), m(4))];
  const pins = [{ box: 1, slot: { measure: 1, part: 0 } }];
  const aligned = alignEncoding(
    input(4, mei, { pins, fileEdits: { removed: [], added: [], changed } }),
  );
  assert.deepEqual(notes(aligned.merged.mei), ["cd", "ef", "gabc", "defg"]);
  assert.deepEqual(aligned.alignment.unplaced, []);
  assert.deepEqual(fileEditsOf(aligned.record).changed, changed);
  assert.deepEqual(pinsOf(aligned.record), pins);
  // The merge can be made again from the record and the uploaded file.
  const again = alignEncoding(
    input(4, mei, {
      pins: pinsOf(aligned.record),
      fileEdits: fileEditsOf(aligned.record),
    }),
  );
  assert.equal(again.merged.mei, aligned.merged.mei);
  assert.equal(again.record, aligned.record);
});

test("an edit that cannot be made stops the merge and the proposal", () => {
  const mei = file("cdef", "gabc");
  const good = alignEncoding(input(2, mei));
  const fileEdits: FileEdits = {
    removed: [],
    added: [],
    changed: [merge(m(1), "gone")],
  };
  assert.throws(
    () => alignEncoding(input(2, mei, { fileEdits })),
    /cannot be changed as recorded \(The two measures cannot be merged/,
  );
  const record = JSON.stringify({
    ...JSON.parse(good.record),
    fileMeasures: fileEdits,
  });
  assert.throws(
    () => encodingProposal(good.merged.mei, mei, record),
    /cannot be changed as recorded/,
  );
});

test("fileEditsOf refuses divisions and merges it cannot read", () => {
  const read = (changed: unknown) =>
    fileEditsOf(
      JSON.stringify({ fileMeasures: { removed: [], added: [], changed } }),
    );
  assert.deepEqual(read([]), { removed: [], added: [] });
  for (const changed of [
    {},
    [null],
    [{ kind: "merge", first: "a" }],
    [{ kind: "divide", id: "a", newId: "b", beat: "2" }],
    [{ kind: "other" }],
  ])
    assert.throws(() => read(changed), /cannot be read/);
});

test("the proposal reads the measures after the record's edits", () => {
  const mei = upload(
    measure(1, "cdef") +
      measure(2, "gabc", ` right="rptend"`) +
      measure(3, "defg"),
    DEF,
  );
  const aligned = alignEncoding(
    input(4, mei, {
      division: "segment",
      fileEdits: {
        removed: [],
        added: [],
        changed: [divide(m(1), 3, "divided-measure-1")],
      },
    }),
  );
  assert.deepEqual(
    encodingProposal(aligned.merged.mei, mei, aligned.record).map(
      (marks) => marks.rptEnd ?? false,
    ),
    [false, false, true, false],
  );
});

test("the pins stay on their file measures when one is divided or merged", () => {
  const ids = [m(1), m(2), m(3)];
  const none: FileEdits = { removed: [], added: [] };
  const pins = [0, 1, 2].map((i) => ({
    box: i,
    slot: { measure: i, part: 0 },
  }));
  const cut = { ...none, changed: [divide(m(1), 2, "x")] };
  assert.deepEqual(editedFileIds(ids, cut), [m(1), "x", m(2), m(3)]);
  const held = (list: typeof pins) => list.map((p) => [p.box, p.slot.measure]);
  const after = shiftPins(pins, ids, none, cut) as typeof pins;
  assert.deepEqual(held(after), [
    [0, 0],
    [1, 2],
    [2, 3],
  ]);
  assert.deepEqual(held(shiftPins(after, ids, cut, none) as typeof pins), [
    [0, 0],
    [1, 1],
    [2, 2],
  ]);
  const joined = { ...none, changed: [merge(m(1), m(2))] };
  assert.deepEqual(held(shiftPins(pins, ids, none, joined) as typeof pins), [
    [0, 0],
    [2, 1],
  ]);
});

const UPLOAD = addXmlIds(file("cdef", "gabc", "defg", "cdef", "gabc"), "u-");
const start = (over: Partial<MeasureChoices> = {}): MeasureChoices => ({
  fileEdits: { removed: [], added: [] },
  passages: undefined,
  ...over,
});

test("dividing and merging both times of a passage keeps it, and so does the undo", () => {
  const passages = [{ first: [m(1), m(2)], second: [m(4), m(5)] }];
  const choices = start({ passages });
  const both = [divide(m(1), 3, "x"), divide(m(4), 3, "y")];
  const divided = withEdits(choices, both);
  assert.deepEqual(divided.passages, [
    { first: [m(1), "x", m(2)], second: [m(4), "y", m(5)] },
  ]);
  assert.deepEqual(withoutEdits(divided, both, UPLOAD), choices);
  const joined = withEdits(choices, [merge(m(1), m(2)), merge(m(4), m(5))]);
  assert.deepEqual(joined.passages, [{ first: [m(1)], second: [m(4)] }]);
  assert.deepEqual(
    withoutEdits(joined, joined.fileEdits.changed!, UPLOAD),
    choices,
  );
});

test("undoing an edit undoes the later ones that need it, and no others", () => {
  const first = divide(m(1), 3, "x");
  const other = divide(m(3), 2, "z");
  const edited = withEdits(start(), [first, divide("x", 2, "y"), other]);
  assert.deepEqual(withoutEdits(edited, [first], UPLOAD).fileEdits, {
    removed: [],
    added: [],
    changed: [other],
  });
  // A division merged back later comes back when only the merge is undone.
  const back = merge(m(1), "x");
  const merged = withEdits(start(), [first, other, back]);
  assert.deepEqual(withoutEdits(merged, [back], UPLOAD).fileEdits.changed, [
    first,
    other,
  ]);
  assert.deepEqual(withoutEdits(merged, [first], UPLOAD).fileEdits.changed, [
    other,
  ]);
});

test("measures added after or removed from an edited measure follow it", () => {
  const added = [{ after: m(1), id: "added-measure-1" }];
  const edit = divide(m(1), 3, "x");
  const divided = withEdits(start({ fileEdits: { removed: [], added } }), [
    edit,
  ]);
  assert.deepEqual(divided.fileEdits.added, [
    { after: "x", id: "added-measure-1" },
  ]);
  const undo = (removed: string[]) =>
    withoutEdits(
      { ...divided, fileEdits: { ...divided.fileEdits, removed } },
      [edit],
      UPLOAD,
    ).fileEdits;
  assert.deepEqual(undo([]).added, added);
  // One part left out comes back with the whole; both parts stay out.
  assert.deepEqual(undo(["x"]).removed, []);
  assert.deepEqual(undo([m(1)]).removed, []);
  assert.deepEqual(undo([m(1), "x"]).removed, [m(1)]);
});

test("measureName says where a part begins and what was merged", () => {
  const edits = [
    divide(m(1), 3, "x"),
    divide("x", 2, "y"),
    merge(m(2), m(3)),
    merge("y", m(2)),
  ];
  const name = (id: string) =>
    measureName(id, edits, (own) => own.replace("u-measure-", ""));
  assert.equal(name(m(1)), "1");
  assert.equal(name("x"), "1 (from beat 3)");
  assert.equal(name(m(2)), "2+3");
  assert.equal(name("y"), "1 (from beat 4)+2+3");
  assert.equal(name(m(4)), "4");
});
