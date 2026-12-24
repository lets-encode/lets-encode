// A piece divided into segments walked through its setup tasks the way a
// campaign runs them: the segmentation, the score definitions and the
// repeats and endings of its segments, each submission built as its editor
// builds it and accepted as the coordinator assembles it, then an encoding
// of a segment. After every step the score must pass the MEI schema check
// and hold each xml:id once.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildFacsimileMei,
  parseFacsimileMei,
  withoutIds,
  type ZoneModel,
} from "../mei-facsimile.ts";
import { tidyMei } from "../mei-format.ts";
import type { TaskRow } from "../campaign-tables.ts";
import type { CommandContext } from "../commands/core.ts";
import { scoreDefinitionScore } from "../commands/score-definition.ts";
import {
  definitionStarts,
  type ChangeStart,
  type MovementStart,
  type DefinitionValue,
} from "../setup/segment-definitions.ts";
import { plainStaff } from "../setup/score-def.ts";
import { loadMeiValidator } from "../../../scripts/mei-validate.ts";
import { liedModel, scoreOf } from "./score-fixture.ts";
import {
  accepted,
  assertValid,
  encoded,
  FRAGMENT,
  staffCounts,
  zonesOf,
} from "./segment-fixture.ts";

await loadMeiValidator();

/** A file built from `mei`'s model as changed by `edit`, as the zone editor submits it. */
function forkOf(mei: string, edit: (zones: ZoneModel[]) => void): string {
  const model = parseFacsimileMei(mei);
  edit(zonesOf(model));
  return tidyMei(buildFacsimileMei(model, { withBreaks: true }));
}

/**
 * The score definition editor's submission on `current`, its definitions set
 * by `edit` from the starts the editor opens with (scoreDefinitionScore); with
 * `draft`, the draft it saves.
 */
async function scoreDefinition(
  current: string,
  edit: (starts: Starts) => DefinitionValue[],
  draft = false,
): Promise<string> {
  // The editor reads the starts from the score as the builder writes it.
  const ctx = {
    forge: { getRepoFile: async () => current },
    owner: "o",
    repo: "r",
  } as unknown as CommandContext;
  const built = await scoreDefinitionScore(
    ctx,
    { fragment: FRAGMENT, locator: "scoredef" } as TaskRow,
    null,
    edit(startsIn(current)),
    draft,
  );
  if ("error" in built) throw new Error(built.error);
  return built.content;
}
type Starts = { movements: MovementStart[]; changes: ChangeStart[] };
/** The definitions of `mei` as the editor reads them. */
function startsIn(mei: string): Starts {
  const model = parseFacsimileMei(mei);
  const found = definitionStarts(
    buildFacsimileMei(model, { withBreaks: true }),
    model.pages,
  );
  assert.ok(!("error" in found));
  return found;
}

// Movement 1 opens with one staff in no key; its definition gets a key of
// two flats and a second staff without an id, as the editor adds one.
const definition1 = (start: MovementStart): DefinitionValue => {
  return {
    kind: "movement",
    measure: start.measure,
    scoreDef: {
      ...start.scoreDef,
      keysig: "2f",
      staves: [
        ...start.scoreDef.staves,
        { ...plainStaff(), clefShape: "F", clefLine: 4 },
      ],
    },
  };
};

// Movement 2 starts from a copy of movement 1's definition without its ids,
// as the editor makes it, gets a third staff, and a change to one sharp in 3/4
// at its third measure.
const definitions = ({ movements }: Starts): DefinitionValue[] => {
  const [movement1, movement2] = movements;
  const one = definition1(movement1);
  assert.ok(one.kind === "movement");
  return [
    one,
    {
      kind: "movement",
      measure: movement2.measure,
      scoreDef: {
        ...withoutIds(one.scoreDef),
        staves: [...withoutIds(one.scoreDef).staves, plainStaff()],
      },
    },
    {
      kind: "change",
      measure: movement2.measure + 2,
      change: { keysig: "1s", meterCount: "3", meterUnit: "4" },
    },
  ];
};

const repeats = (zones: ZoneModel[]) => {
  Object.assign(zones[3], { rptStart: true });
  Object.assign(zones[4], { ending: "1", rptEnd: true });
  Object.assign(zones[5], { ending: "2" });
  Object.assign(zones[6], { rptStart: true });
  Object.assign(zones[11], { rptEnd: true, signs: ["daCapo"] });
};

// Two pages of six measures, as the measure correction commits them.
const corrected = tidyMei(scoreOf(liedModel(6, 6)));

// Movement 1 with sections A (measures 0–2) and B (3–5); movement 2 (6–11).
const segmented = tidyMei(
  accepted(
    corrected,
    forkOf(corrected, (zones) => {
      Object.assign(zones[0], { mdivName: "Allegro", sectionName: "A" });
      Object.assign(zones[3], { division: "section", sectionName: "B" });
      Object.assign(zones[6], {
        division: "mdiv",
        mdivName: "Andante da capo",
      });
    }),
    "segmentation",
  ),
);

test("a score definition whose added staff has no id is valid", async () => {
  // The parsed staff keeps its id, the added staff gets one from the builder.
  await assertValid(segmented, "segmentation");
  await assertValid(
    await scoreDefinition(segmented, definitions),
    "score definition",
  );
});

test("a piece walked through its setup tasks in either order is valid after every step", async () => {
  const steps = {
    definitions: async (current: string) =>
      accepted(
        current,
        await scoreDefinition(current, definitions),
        "scoredef",
      ),
    repeats: async (current: string) =>
      accepted(current, forkOf(current, repeats), "repeats"),
  };
  const finals: string[] = [];
  for (const order of [
    ["definitions", "repeats"],
    ["repeats", "definitions"],
  ] as const) {
    let current = segmented;
    for (const name of order) {
      current = await steps[name](current);
      await assertValid(current, `${order.join(", ")}: ${name}`);
    }
    finals.push(current);

    const model = parseFacsimileMei(current);
    assert.equal(model.scoreDef.keysig, "2f");
    assert.equal(model.scoreDef.staves[1].clefShape, "F");
    assert.equal(model.movementDefs?.[6]?.staves.length, 3);
    assert.deepEqual(model.defChanges, {
      8: { keysig: "1s", meterCount: "3", meterUnit: "4" },
    });
    assert.deepEqual(staffCounts(current), [
      ...Array(6).fill(2),
      ...Array(6).fill(3),
    ]);
    const zones = zonesOf(model);
    assert.equal(zones[3].rptStart, true);
    assert.equal(zones[4].ending, "1");
    assert.equal(zones[5].ending, "2");
    assert.equal(zones[6].rptStart, true);
    assert.deepEqual(zones[11].signs, ["daCapo"]);

    // An encoding of section A, notes in every staff of its measures.
    const withNotes = encoded(current, "section-1-1");
    await assertValid(withNotes, `${order.join(", ")}: encoding`);
    assert.equal((withNotes.match(/<note\b/g) ?? []).length, 3 * 2);

    // A submission made before the encoding is refused now that section A
    // holds notation.
    const stale = await scoreDefinition(current, definitions);
    assert.throws(
      () => accepted(withNotes, stale, "scoredef"),
      /already holds notation, so the score definition task can no longer change it/,
    );
  }
  assert.equal(finals[1], finals[0]);
});

test("a score definition draft gives the editor back its definitions, and an unchanged movement still follows", async () => {
  // Movement 2 was not changed: the draft holds no value for it, and a
  // change without values yet.
  const draft = await scoreDefinition(
    segmented,
    ({ movements }) => [
      definition1(movements[0]),
      { kind: "change", measure: 8, change: {} },
    ],
    true,
  );
  await assertValid(draft, "draft");
  const reopened = parseFacsimileMei(draft);
  assert.equal(reopened.movementDefs, undefined);
  const { movements, changes } = startsIn(draft);
  const [movement1, movement2] = movements;
  assert.equal(movement1.scoreDef.staves.length, 2);
  // It shows movement 1's definition as it is now.
  assert.deepEqual(
    withoutIds(movement2.scoreDef),
    withoutIds(movement1.scoreDef),
  );
  assert.deepEqual(
    changes.map((c) => [c.measure, c.change]),
    [[8, {}]],
  );

  // With every definition set, the draft reads back as entered and is
  // submitted as a valid score.
  let values: DefinitionValue[] = [];
  const full = await scoreDefinition(
    segmented,
    (starts) => (values = definitions(starts)),
    true,
  );
  const read = startsIn(full);
  const reread: DefinitionValue[] = [
    ...read.movements.map(({ measure, scoreDef }) => ({
      kind: "movement" as const,
      measure,
      scoreDef,
    })),
    ...read.changes.map(({ measure, change }) => ({
      kind: "change" as const,
      measure,
      change,
    })),
  ];
  const plain = (list: DefinitionValue[]) =>
    list.map((v) =>
      v.kind === "movement" ? withoutIds(v.scoreDef) : v.change,
    );
  assert.deepEqual(plain(reread), plain(values));
  await assertValid(
    await scoreDefinition(segmented, () => reread),
    "submission from the draft",
  );
});
