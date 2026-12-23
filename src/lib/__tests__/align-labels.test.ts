import { test } from "node:test";
import assert from "node:assert/strict";

import { movementNames, numberingText, sharedLabels } from "../align/labels.ts";
import { alignMeasures, readMeasures } from "../encoding-align.ts";
import { measure, skeleton, upload } from "./encoding-fixture.ts";

/** A file with the movements `names`, of two measures each, numbered from 1. */
const movements = (names: string[]) =>
  upload(measure(1)).replace(
    /<mdiv\b[\s\S]*<\/mdiv>/,
    names
      .map(
        (name) =>
          `<mdiv${name ? ` label="${name}"` : ""}><score><section>${measure(1)}${measure(2)}</section></score></mdiv>`,
      )
      .join(""),
  );
const aligned = (mei: string, measures: number) => {
  const [layout, file] = [
    readMeasures(skeleton([measures])),
    readMeasures(mei),
  ];
  return {
    layout,
    file,
    alignment: alignMeasures(layout, file, [], { labels: false }),
  };
};

test("a movement that counts from 1 again is named with its measures", () => {
  const mei = movements(["Menuetto", "Im Mai"]);
  const at = aligned(mei, 4);
  const names = movementNames(mei, at.file);
  assert.deepEqual(names, ["Menuetto", "Menuetto", "Im Mai", "Im Mai"]);
  assert.equal(
    numberingText(at, names),
    "Im Mai is numbered from 1 in the encoding: 3–4",
  );
  at.layout[1].label = "1a";
  assert.equal(
    numberingText(at, names),
    "Numbered differently: 1a. Im Mai is numbered from 1 in the encoding: 3–4",
  );
});

test("movements without a name of their own go by their number", () => {
  const mei = movements(["", "Trio", "Trio"]);
  assert.deepEqual(
    [...new Set(movementNames(mei, readMeasures(mei)))],
    ["Movement 1", "Trio", "Movement 3"],
  );
  const one = movements(["Menuetto"]);
  assert.equal(movementNames(one, readMeasures(one)), null);
});

test("shared labels are told apart by movement, else by place", () => {
  const file = ["1", "2", "1", "1", "3"].map((label, i) => ({
    id: `m${i}`,
    label,
  }));
  assert.deepEqual(
    [...sharedLabels(file, ["A", "A", "B", "B", "B"])],
    [
      ["m0", "A"],
      ["m2", null],
      ["m3", null],
    ],
  );
  assert.deepEqual(
    [...sharedLabels(file, null)].map(([, movement]) => movement),
    [null, null, null],
  );
});
