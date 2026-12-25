import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildFacsimileMei,
  parseFacsimileMei,
  scoreDefinitions,
  type DefChangeModel,
  type FacsimileModel,
  type ScoreDefModel,
  type ZoneModel,
} from "../mei-facsimile.ts";
import { plainStaff } from "../setup/score-def.ts";
import {
  appliedChange,
  changeValues,
  settledChange,
  definitionStarts,
  emptyChange,
  withDefinition,
  type DefinitionValue,
} from "../setup/segment-definitions.ts";

const HEAD =
  "<meiHead><fileDesc><titleStmt><title>T</title></titleStmt><pubStmt/></fileDesc></meiHead>";

const zone = (
  label: string,
  i: number,
  extra: Partial<ZoneModel> = {},
): ZoneModel => ({
  box: { ulx: 100 * i, uly: 100, lrx: 100 * i + 90, lry: 200 },
  label,
  pb: false,
  sb: false,
  ...extra,
});

const first: ScoreDefModel = {
  staves: [plainStaff()],
  groups: [],
  keysig: "1s",
  meterCount: "3",
  meterUnit: "4",
  meterSym: "",
};
const second: ScoreDefModel = {
  staves: [plainStaff(), { ...plainStaff(), clefShape: "F", clefLine: 4 }],
  groups: [],
  keysig: "0",
  meterCount: "4",
  meterUnit: "4",
  meterSym: "common",
};

// Movement 1: measures 1–4 on page 1, changes at measures 3 and 4.
// Movement 2: measures 1–5 on page 2 in three sections (measures 1–2, 3–4
// with a change at 4, and 5).
const model: FacsimileModel = {
  headXml: HEAD,
  scoreDef: first,
  movementDefs: { 4: second },
  defChanges: { 2: { meterCount: "2", meterUnit: "4" } },
  pages: [
    {
      image: "p1.jpg",
      width: 1000,
      height: 1000,
      zones: [
        zone("1", 0, { pb: true }),
        zone("2", 1),
        zone("3", 2, { defChange: true }),
        zone("4", 3, { defChange: true }),
      ],
    },
    {
      image: "p2.jpg",
      width: 1000,
      height: 1000,
      zones: [
        zone("1", 0, { pb: true, division: "mdiv" }),
        zone("2", 1),
        zone("3", 2, { division: "section" }),
        zone("4", 3, { defChange: true }),
        zone("5", 4, { division: "section" }),
      ],
    },
  ],
};
const mei = buildFacsimileMei(model, { withBreaks: true });
const parsed = parseFacsimileMei(mei);
const found = definitionStarts(mei, parsed.pages);
if ("error" in found) throw new Error(found.error);
const { movements, changes, segments } = found;

test("the definitions of a score: each movement's, and each change with its measure and values", () => {
  assert.deepEqual(
    movements.map((s) => [s.measure, s.label, s.at, s.scoreDef.keysig]),
    [
      [0, "1", { page: 0, zone: 0 }, "1s"],
      [4, "1", { page: 1, zone: 0 }, "0"],
    ],
  );
  assert.equal(movements[1].scoreDef.staves.length, 2);
  // One without values is listed with none.
  assert.deepEqual(
    changes.map((s) => [s.measure, s.label, s.at, s.change]),
    [
      [2, "3", { page: 0, zone: 2 }, { meterCount: "2", meterUnit: "4" }],
      [3, "4", { page: 0, zone: 3 }, {}],
      [7, "4", { page: 1, zone: 3 }, {}],
    ],
  );
});

test("every segment is listed with its measures; a score without definitions is an error", () => {
  assert.deepEqual(
    segments.map((s) => [s.id, s.from, s.to]),
    [
      ["mdiv-1", 0, 4],
      ["section-2-1", 4, 6],
      ["section-2-2", 6, 8],
      ["section-2-3", 8, 9],
    ],
  );
  const bare = mei.replace(/<scoreDef\b[\s\S]*?(?:\/>|<\/scoreDef>)/g, "");
  assert.deepEqual(definitionStarts(bare, parsed.pages), {
    error: "The score has no score definition.",
  });
});

test("a change writes only the key and the time signature that differ from those in force", () => {
  const before = {
    keysig: "1s",
    meterCount: "3",
    meterUnit: "4",
    meterSym: "",
  };
  assert.deepEqual(changeValues(before, before), {});
  assert.deepEqual(changeValues(before, { ...before, keysig: "0" }), {
    keysig: "0",
  });
  assert.deepEqual(changeValues(before, { ...before, meterCount: " 6 " }), {
    meterCount: "6",
    meterUnit: "4",
  });
  assert.deepEqual(
    changeValues(before, {
      ...before,
      meterCount: "2",
      meterUnit: "2",
      meterSym: "cut",
    }),
    { meterSym: "cut" },
  );
  // From common time to 4/4 in numbers: the numbers are written.
  const common = { ...before, meterCount: "4", meterSym: "common" };
  assert.deepEqual(changeValues(common, { ...common, meterSym: "" }), {
    meterCount: "4",
    meterUnit: "4",
  });
  // The values a change states, applied, write back as themselves.
  const stated = { keysig: "2f", meterSym: "common" };
  assert.deepEqual(changeValues(before, appliedChange(before, stated)), stated);
  assert.deepEqual(appliedChange(before, {}), before);
});

/** The definition of movement `i` as it stands, with the changes `changes`. */
const valuesOf = (
  i: number,
  changes: Record<number, DefChangeModel>,
): DefinitionValue[] => [
  {
    kind: "movement",
    measure: movements[i].measure,
    scoreDef: movements[i].scoreDef,
  },
  ...Object.entries(changes).map(([measure, change]) => ({
    kind: "change" as const,
    measure: Number(measure),
    change,
  })),
];
const changesIn = (built: FacsimileModel) =>
  scoreDefinitions(buildFacsimileMei(built, { withBreaks: true })).flatMap(
    (s) => (s.kind === "change" ? [[s.measure, s.change]] : []),
  );

test("the submitted model has the movement's changes in place of its own, and leaves the other movement's", () => {
  const model = withDefinition(
    parsed,
    movements,
    1,
    valuesOf(1, { 7: { meterSym: "cut" } }),
  );
  assert.ok(!("error" in model));
  assert.deepEqual(changesIn(model), [
    ...changesIn(parsed).filter(([measure]) => Number(measure) < 4),
    [7, { meterSym: "cut" }],
  ]);
  assert.deepEqual(model.scoreDef, parsed.scoreDef);
  // The score it is made from stays as it is.
  assert.equal(parsed.pages[0].zones[2].defChange, true);
  const none = withDefinition(parsed, movements, 0, valuesOf(0, {}));
  assert.ok(!("error" in none));
  assert.deepEqual(
    changesIn(none),
    changesIn(parsed).filter(([measure]) => Number(measure) > 4),
  );
});

test("a movement that had the same definition as the one before keeps it when that one changes", () => {
  const { movementDefs: _, ...same } = parsed;
  const model = withDefinition(same, movements, 0, [
    { kind: "movement", measure: 0, scoreDef: second },
  ]);
  assert.ok(!("error" in model));
  const openings = scoreDefinitions(
    buildFacsimileMei(model, { withBreaks: true }),
  ).flatMap((s) => (s.kind === "movement" ? [s.scoreDef.staves.length] : []));
  assert.deepEqual(openings, [2, 1]);
  // The movement needs its value.
  assert.deepEqual(withDefinition(parsed, movements, 1, valuesOf(0, {})), {
    error: "The score definition of the movement is missing.",
  });
});

test("a submission with a change that changes nothing, or stands at no measure within the movement, is refused", () => {
  const refused = (changes: Record<number, DefChangeModel>) =>
    withDefinition(parsed, movements, 1, valuesOf(1, changes));
  const problem = {
    error:
      "Measure 4: the key and time signature are the same as before it. Enter what changes here, or remove the change.",
  };
  assert.deepEqual(refused({ 7: {} }), problem);
  assert.deepEqual(refused({ 7: { keysig: "0" } }), problem);
  const outside = {
    error:
      "A change of key or time signature stands at no measure within the movement.",
  };
  for (const measure of [1, 4, 9])
    assert.deepEqual(refused({ [measure]: { keysig: "2f" } }), outside);
  // A draft keeps the place of a change without values.
  const draft = withDefinition(
    parsed,
    movements,
    1,
    valuesOf(1, { 7: {} }),
    true,
  );
  assert.ok(!("error" in draft));
  assert.deepEqual(changesIn(draft).at(-1), [7, {}]);
  assert.equal(emptyChange(draft, 4), "4");
});

test("the key of a single staff alone is a change", () => {
  const model = withDefinition(
    parsed,
    movements,
    1,
    valuesOf(1, { 7: { staffKeys: { 2: "3f" } } }),
  );
  assert.ok(!("error" in model));
  assert.equal(emptyChange(model, 4), null);
});

test("the keys of single staves hold until the next change of key, and those a staff has anyway are left out", () => {
  const before = {
    keysig: "0",
    meterCount: "3",
    meterUnit: "4",
    meterSym: "",
  };
  // Staff 2 is a clarinet in B flat, two sharps above the score's key.
  const staves = [
    plainStaff(),
    { ...plainStaff(), transDiat: -1, transSemi: -2 },
  ];
  const stated = { keysig: "2f", staffKeys: { 1: "1s", 2: "0" } };
  const change = settledChange(before, stated, staves);
  assert.deepEqual(change, { keysig: "2f", staffKeys: { 1: "1s" } });
  const after = appliedChange(before, change);
  assert.deepEqual(changeValues(before, after), change);
  // A change of meter keeps them, a change of key does not.
  assert.deepEqual(
    appliedChange(after, { meterCount: "2", meterUnit: "4" }).staffKeys,
    { 1: "1s" },
  );
  assert.equal(appliedChange(after, { keysig: "3f" }).staffKeys, undefined);
  assert.deepEqual(
    settledChange(after, { staffKeys: { 1: "1s" } }, staves),
    {},
  );
});

test("a change's keys of single staves are written into the score and read back", () => {
  const change = { keysig: "2f", staffKeys: { 1: "0", 2: "2f" } };
  const built = buildFacsimileMei(
    {
      ...model,
      movementDefs: {
        4: {
          ...second,
          staves: [
            plainStaff(),
            { ...plainStaff(), transDiat: -1, transSemi: -2 },
          ],
        },
      },
      defChanges: { 7: change },
    },
    { withBreaks: true },
  );
  assert.match(
    built,
    /<staffDef [^>]*n="1" keysig="0" keysig.visible="false"\/>/,
  );
  assert.match(built, /<staffDef [^>]*n="2" keysig="2f"\/>/);
  assert.deepEqual(parseFacsimileMei(built).defChanges, { 7: change });
});
