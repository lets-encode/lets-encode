import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildFacsimileMei,
  parseFacsimileMei,
  scoreDefinitions,
  type FacsimileModel,
  type ScoreDefModel,
  type ZoneModel,
} from "../mei-facsimile.ts";
import { mergeSetupSubmission } from "../segment-submission.ts";
import { plainStaff } from "../setup/score-def.ts";
import {
  appliedChange,
  changeValues,
  settledChange,
  definitionStarts,
  readOver,
  startName,
  withDefinitions,
  type DefinitionStart,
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
const { starts: allStarts, segments } = found;
const startsOf = (id: string) => allStarts.filter((s) => s.segment === id);

test("a movement's first segment holds its definition and the changes in it, each with the key and meter in force before it", () => {
  const starts = startsOf("mdiv-1");
  assert.deepEqual(
    starts.map((s) => [s.kind, s.measure, s.label, s.movement, s.at]),
    [
      ["movement", 0, "1", 1, { page: 0, zone: 0 }],
      ["change", 2, "3", 1, { page: 0, zone: 2 }],
      ["change", 3, "4", 1, { page: 0, zone: 3 }],
    ],
  );
  const [movement, change, next] = starts;
  assert.equal(movement.kind === "movement" && movement.scoreDef.keysig, "1s");
  assert.ok(change.kind === "change" && next.kind === "change");
  assert.deepEqual(change.change, { meterCount: "2", meterUnit: "4" });
  assert.deepEqual(change.before, {
    keysig: "1s",
    meterCount: "3",
    meterUnit: "4",
    meterSym: "",
  });
  // The change before it in the movement is in force.
  assert.deepEqual(next.change, {});
  assert.deepEqual(next.before, {
    keysig: "1s",
    meterCount: "2",
    meterUnit: "4",
    meterSym: "",
  });
  assert.deepEqual(startName(movement), "Movement 1 · measure 1");
  assert.deepEqual(startName(change), "Key / time signature · measure 3");
});

test("a later movement's sections: the first holds the movement's definition, a later one its change", () => {
  const [movement] = startsOf("section-2-1");
  assert.equal(movement.kind, "movement");
  assert.equal(movement.measure, 4);
  assert.equal(movement.movement, 2);
  assert.equal(
    movement.kind === "movement" && movement.scoreDef.staves.length,
    2,
  );
  const [change] = startsOf("section-2-2");
  assert.ok(change.kind === "change");
  assert.equal(change.measure, 7);
  assert.equal(change.movementDef.staves.length, 2);
  // A new movement starts from its own definition, not the changes before.
  assert.deepEqual(change.before, {
    keysig: "0",
    meterCount: "4",
    meterUnit: "4",
    meterSym: "common",
  });
});

test("the segments a definition starts in, with their measures; a score without definitions is an error", () => {
  assert.deepEqual(
    segments.map((s) => [s.id, s.from, s.to]),
    [
      ["mdiv-1", 0, 4],
      ["section-2-1", 4, 6],
      ["section-2-2", 6, 8],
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

test("the submitted model sets the definitions given; the built score keeps every other one", () => {
  const values = (starts: DefinitionStart[]) =>
    starts.map((s) =>
      s.kind === "movement"
        ? {
            kind: s.kind,
            measure: s.measure,
            scoreDef: { ...second, keysig: "3s" },
          }
        : { kind: s.kind, measure: s.measure, change: { keysig: "2f" } },
    );
  const before = scoreDefinitions(mei);

  const starts = startsOf("section-2-2");
  const changed = withDefinitions(parsed, starts, values(starts));
  assert.ok(!("error" in changed));
  const after = scoreDefinitions(
    buildFacsimileMei(changed, { withBreaks: true }),
  );
  assert.equal(after.length, before.length);
  after.forEach((s, i) => {
    if (s.measure === 7)
      assert.deepEqual(s.kind === "change" && s.change, { keysig: "2f" });
    else
      assert.deepEqual(
        { ...s, id: "" },
        { ...before[i], id: "" },
        `measure ${s.measure}`,
      );
  });

  const opening = startsOf("section-2-1");
  const moved = withDefinitions(parsed, opening, values(opening));
  assert.ok(!("error" in moved));
  assert.deepEqual(moved.scoreDef, parsed.scoreDef);
  assert.deepEqual(moved.defChanges, parsed.defChanges);
  const built = scoreDefinitions(
    buildFacsimileMei(moved, { withBreaks: true }),
  );
  const movement2 = built.find((s) => s.measure === 4);
  assert.equal(
    movement2?.kind === "movement" && movement2.scoreDef.keysig,
    "3s",
  );
  assert.deepEqual(
    built.filter((s) => s.measure !== 4).map((s) => ({ ...s, id: "" })),
    before.filter((s) => s.measure !== 4).map((s) => ({ ...s, id: "" })),
  );
});

test("a later movement without a value gets no definition of its own and copies the one before", () => {
  const model = withDefinitions(parsed, startsOf("section-2-1"), []);
  assert.ok(!("error" in model));
  assert.equal(model.movementDefs, undefined);
  const [, movement2] = scoreDefinitions(
    buildFacsimileMei(model, { withBreaks: true }),
  ).filter((s) => s.kind === "movement");
  assert.equal(
    movement2.kind === "movement" && movement2.scoreDef.keysig,
    "1s",
  );
  // The first movement needs its value.
  assert.deepEqual(withDefinitions(parsed, startsOf("mdiv-1"), []), {
    error: "The values for measure 1 are missing.",
  });
});

test("a submission without a start's values, or with a change that changes nothing, is refused", () => {
  const starts = startsOf("section-2-2");
  assert.deepEqual(withDefinitions(parsed, starts, []), {
    error: "The values for measure 4 are missing.",
  });
  assert.deepEqual(
    withDefinitions(parsed, starts, [
      { kind: "change", measure: 7, change: {} },
    ]),
    {
      error:
        'Measure 4: enter the key signature or time signature that changes here, or choose "No change here".',
    },
  );
  // That nothing changes is kept with the change, and read back.
  const none = withDefinitions(
    { ...parsed, defChanges: { ...parsed.defChanges, 7: { keysig: "2f" } } },
    starts,
    [{ kind: "change", measure: 7, change: { unchanged: true } }],
  );
  assert.ok(!("error" in none));
  const answered = scoreDefinitions(
    buildFacsimileMei(none, { withBreaks: true }),
  ).find((s) => s.measure === 7);
  assert.deepEqual(answered?.kind === "change" && answered.change, {
    unchanged: true,
  });
  // A draft leaves a change that changes nothing without values.
  const draft = withDefinitions(
    { ...parsed, defChanges: { ...parsed.defChanges, 7: { keysig: "2f" } } },
    starts,
    [{ kind: "change", measure: 7, change: {} }],
    true,
  );
  assert.ok(!("error" in draft));
  assert.equal(draft.defChanges?.[7], undefined);
});

test("the coordinator's merge takes the submitted definitions into the campaign's score", () => {
  const starts = startsOf("section-2-2");
  const fork = withDefinitions(parsed, starts, [
    { kind: "change", measure: 7, change: { meterSym: "cut" } },
  ]);
  assert.ok(!("error" in fork));
  const merged = mergeSetupSubmission(
    "scoredef",
    mei,
    buildFacsimileMei(fork, { withBreaks: true }),
  );
  const change = scoreDefinitions(merged!).find((s) => s.measure === 7);
  assert.deepEqual(change?.kind === "change" && change.change, {
    meterSym: "cut",
  });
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
  assert.match(built, /<staffDef [^>]*n="1" keysig="0"\/>/);
  assert.match(built, /<staffDef [^>]*n="2" keysig="2f"\/>/);
  assert.deepEqual(parseFacsimileMei(built).defChanges, { 7: change });
});

test("a movement read from the transcription keeps the names and transpositions of the one before it", () => {
  const named = {
    ...first,
    staves: [
      { ...plainStaff(), label: "Clarinet", transDiat: -1, transSemi: -2 },
      { ...plainStaff(), label: "Bass", keysig: "2f" },
    ],
    groups: [
      {
        start: 1,
        end: 2,
        symbol: "bracket",
        label: "",
        barThru: true,
        oneInstrument: false,
      },
    ],
  };
  // Read before the staves were named and with one staff in another key.
  const read = {
    ...second,
    staves: [{ ...second.staves[0], keysig: "1f" }, second.staves[1]],
  };
  const def = readOver(read, named);
  assert.deepEqual(
    def.staves.map((s) => [s.label, s.clefShape, s.keysig, s.transSemi]),
    [
      ["Clarinet", "G", "1f", -2],
      ["Bass", "F", undefined, undefined],
    ],
  );
  assert.equal(def.keysig, "0");
  assert.equal(def.meterSym, "common");
  assert.deepEqual(def.groups, named.groups);
});
