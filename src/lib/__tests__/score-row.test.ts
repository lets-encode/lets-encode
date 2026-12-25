// The row the score definition editor draws: the opening and a measure for each
// change, with a spacer staff; and the score's key where an encoding states it
// staff by staff.

import { test } from "node:test";
import assert from "node:assert/strict";

import type { ScoreDefModel, StaffModel } from "../mei-facsimile.ts";
import { elementsNamed } from "../mei-xml.ts";
import { measureOf, scoreRowMei } from "../setup/score-row.ts";
import { plainStaff } from "../setup/score-def.ts";
import { withCommonKey } from "../encoding-movements.ts";

const staff = (value: Partial<StaffModel> = {}): StaffModel => ({
  ...plainStaff(),
  ...value,
});
const def = (
  staves: StaffModel[],
  value: Partial<ScoreDefModel> = {},
): ScoreDefModel => ({
  staves,
  groups: [],
  keysig: "0",
  meterCount: "4",
  meterUnit: "4",
  meterSym: "",
  ...value,
});
const HEAD = "<meiHead/>";
/** The `<staffDef>`s of each `<scoreDef>`, without those of the spacer. */
const staffDefs = (mei: string, spacer: number) =>
  [...elementsNamed(mei, "scoreDef", true)].map(({ inner }) =>
    [...inner.matchAll(/<staffDef[^>]*>/g)]
      .map(([tag]) => tag)
      .filter((tag) => !tag.includes(` n="${spacer}"`)),
  );

test("a change is written on the staves whose sign it changes", () => {
  const staves = [
    staff({ label: "Flauto" }),
    staff({ label: "Clarinetto in A", transDiat: -2, transSemi: -3 }),
    staff({ label: "Corno", keysig: "0" }),
  ];
  const mei = scoreRowMei(HEAD, [
    { def: def(staves, { keysig: "3s" }), music: null },
    { def: def(staves, { keysig: "2s" }), music: null },
    { def: def(staves, { keysig: "2s", meterSym: "common" }), music: null },
  ]);
  const [, key, time] = staffDefs(mei, 4);
  assert.deepEqual(key, [
    '<staffDef n="1" keysig="2s"/>',
    '<staffDef n="2" keysig="1f"/>',
  ]);
  assert.deepEqual(
    time,
    [1, 2, 3].map((n) => `<staffDef n="${n}" meter.sym="common"/>`),
  );
});

test("the spacer stands in every measure, behind the staves", () => {
  const mei = scoreRowMei(HEAD, [
    { def: def([staff(), staff()]), music: null },
    { def: def([staff(), staff()]), music: null },
  ]);
  const measures = [...elementsNamed(mei, "measure", true)];
  assert.equal(measures.length, 2);
  measures.forEach(({ inner }, i) =>
    assert.match(
      inner,
      new RegExp(`<staff xml:id="spacer-${i}" n="3"><layer n="1"/></staff>`),
    ),
  );
  assert.doesNotMatch(mei, /<label>/);
});

test("music in several measures keeps ids and references apart", () => {
  const music = `<measure xml:id="m" n="1"><staff n="1"><layer n="1"><note xml:id="a" dur="1" color="#f00"/></layer></staff><dir startid="#a">see #a</dir></measure>`;
  const mei = scoreRowMei(HEAD, [
    { def: def([staff()]), music },
    { def: def([staff()]), music },
  ]);
  const ids = [...mei.matchAll(/xml:id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.match(mei, /<dir startid="#a-c1">see #a<\/dir>/);
  assert.equal(mei.split('color="#f00"').length, 3);
  assert.equal(measureOf(`<x>${music}</x>`), music);
});

test("the key most staves are written in is the score's where it has none", () => {
  const found = withCommonKey(
    def([
      staff({ keysig: "3s" }),
      staff({ keysig: "3s" }),
      staff({ transDiat: -2, transSemi: -3, keysig: "0" }),
      staff({ transDiat: -4, transSemi: -7, keysig: "0" }),
      staff({ clefShape: "perc" }),
    ]),
  );
  assert.equal(found.keysig, "3s");
  assert.deepEqual(
    found.staves.map(({ keysig }) => keysig),
    [undefined, undefined, undefined, "0", undefined],
  );
  const stated = def([staff({ keysig: "3s" })], { keysig: "1f" });
  assert.equal(withCommonKey(stated), stated);
});
