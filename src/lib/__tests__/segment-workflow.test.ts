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
  segmentContent,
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
 * The score definition editor's submission for `movement` (from 1) on
 * `current`, set by `edit` from the starts of the score (scoreDefinitionScore);
 * with `draft`, the draft it saves.
 */
async function scoreDefinition(
  current: string,
  movement: number,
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
    { fragment: FRAGMENT, locator: `scoredef-mdiv-${movement}` } as TaskRow,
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
const definitions2 = ({ movements }: Starts): DefinitionValue[] => {
  const [movement1, movement2] = movements;
  const one = movement1;
  return [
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

const defined1 = (current: string) =>
  scoreDefinition(current, 1, ({ movements }) => [definition1(movements[0])]);

test("a score definition whose added staff has no id is valid", async () => {
  // The parsed staff keeps its id, the added staff gets one from the builder.
  await assertValid(segmented, "segmentation");
  await assertValid(await defined1(segmented), "score definition");
});

test("a piece walked through its setup tasks in any order is valid after every step, and the first movement is encoded before the second is defined", async () => {
  const steps = {
    first: async (current: string) =>
      accepted(current, await defined1(current), "scoredef-mdiv-1"),
    second: async (current: string) =>
      accepted(
        current,
        await scoreDefinition(current, 2, definitions2),
        "scoredef-mdiv-2",
      ),
    repeats: async (current: string) =>
      accepted(current, forkOf(current, repeats), "repeats"),
    // Section A, notes in every staff of its measures.
    encoding: async (current: string) => encoded(current, "section-1-1"),
  };
  const finals: string[] = [];
  for (const order of [
    ["first", "second", "repeats", "encoding"],
    ["repeats", "first", "encoding", "second"],
    ["first", "repeats", "encoding", "second"],
  ] as const) {
    let current = segmented;
    for (const name of order) {
      const before = current;
      current = await steps[name](current);
      await assertValid(current, `${order.join(", ")}: ${name}`);
      // Defining one movement leaves the text of the other as it is.
      const others = {
        first: ["mdiv-2"],
        second: ["section-1-1", "section-1-2"],
      };
      if (name === "first" || name === "second")
        for (const id of others[name])
          assert.equal(segmentContent(current, id), segmentContent(before, id));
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
    assert.equal((current.match(/<note\b/g) ?? []).length, 3 * 2);

    // The definition of the movement that holds notation is refused.
    const stale = forkOf(current, () => {});
    assert.throws(
      () => accepted(current, stale, "scoredef-mdiv-1"),
      /already holds notation, so the score definition task can no longer change it/,
    );
  }
  assert.equal(finals[1], finals[0]);
  assert.equal(finals[2], finals[0]);
});

test("a score definition draft gives the editor back its definition", async () => {
  // A change without values yet.
  const draft = await scoreDefinition(
    segmented,
    1,
    ({ movements }) => [
      definition1(movements[0]),
      { kind: "change", measure: 2, change: {} },
    ],
    true,
  );
  await assertValid(draft, "draft");
  const { movements, changes } = startsIn(draft);
  assert.equal(movements[0].scoreDef.staves.length, 2);
  // The other movement is as it was.
  assert.deepEqual(
    movements[1].scoreDef.staves.length,
    startsIn(segmented).movements[1].scoreDef.staves.length,
  );
  assert.deepEqual(
    changes.map((c) => [c.measure, c.change]),
    [[2, {}]],
  );

  // With its values set, the draft reads back as entered and is submitted as a
  // valid score.
  const base = accepted(
    segmented,
    await defined1(segmented),
    "scoredef-mdiv-1",
  );
  let values: DefinitionValue[] = [];
  const full = await scoreDefinition(
    base,
    2,
    (starts) => (values = definitions2(starts)),
    true,
  );
  const read = startsIn(full);
  const reread: DefinitionValue[] = [
    {
      kind: "movement",
      measure: read.movements[1].measure,
      scoreDef: read.movements[1].scoreDef,
    },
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
    await scoreDefinition(base, 2, () => reread),
    "submission from the draft",
  );
});

test("breaks an encoder sets or takes away in one movement do not count as notation of the next", async () => {
  // Movement 2 starts within a system, which the first movement's last measure
  // is in.
  // Notes for the rests, or in the empty layers.
  const noted = (mei: string, id: string) => {
    const content = segmentContent(mei, id);
    const note = '<note dur="1" oct="4" pname="c"/>';
    return mei.replace(content, () =>
      content
        .replace(/<mRest\b[^>]*\/>/g, note)
        .replace(
          /(<layer\b[^>]*?)\s*\/>/g,
          (_, tag) => `${tag}>${note}</layer>`,
        ),
    );
  };
  const seeds = {
    rests: {},
    "empty layers": { emptyMeasures: true },
  };
  for (const [name, seed] of Object.entries(seeds)) {
    const model = parseFacsimileMei(segmented);
    zonesOf(model)[2].sb = true;
    zonesOf(model)[8].sb = true;
    Object.assign(zonesOf(model)[6], { sb: false, pb: false });
    const start = tidyMei(
      buildFacsimileMei(model, { withBreaks: true, ...seed }),
    );
    const own = await scoreDefinition(start, 1, ({ movements }) => [
      { kind: "movement", measure: 0, scoreDef: movements[0].scoreDef },
    ]);
    const base = noted(accepted(start, own, "scoredef-mdiv-1"), "section-1-1");
    const sb = /<sb\b[^>]*\/>/;
    const edits: Record<string, string> = {
      // As scores were numbered before each movement counted its own.
      "numbered through": base.replace(
        /(<sb xml:id="sb-2-3" n=")1"/,
        (_, tag) => `${tag}2"`,
      ),
      added: base.replace(/<measure xml:id="measure-2"/, (m) => `<sb/>${m}`),
      "taken away": base.replace(sb, ""),
      "after the last measure": base.replace(
        /(<measure xml:id="measure-6"[\s\S]*?<\/measure>)/,
        "$1<sb/>",
      ),
    };
    for (const [edit, score] of Object.entries(edits)) {
      assert.notEqual(score, base, `${name}, ${edit}`);
      const second = accepted(
        score,
        await scoreDefinition(score, 2, ({ movements }) => [
          {
            kind: "movement",
            measure: 6,
            scoreDef: { ...movements[1].scoreDef, keysig: "3f" },
          },
        ]),
        "scoredef-mdiv-2",
      );
      await assertValid(second, `${name}, ${edit}`);
      const after = parseFacsimileMei(second);
      assert.equal(after.movementDefs?.[6]?.keysig, "3f");
      // Its own breaks stay, numbered within it.
      assert.equal(!!zonesOf(after)[6].sb, false);
      assert.equal(zonesOf(after)[8].sb, true);
      assert.deepEqual(
        segmentContent(second, "mdiv-2").match(/<sb\b[^>]* n="\d+"/g),
        ['<sb xml:id="sb-2-3" n="1"'],
      );
      assert.equal(
        segmentContent(second, "section-1-1"),
        segmentContent(tidyMei(score), "section-1-1"),
      );
      // Notation in the movement itself is still found.
      assert.throws(
        () => accepted(noted(score, "mdiv-2"), score, "scoredef-mdiv-2"),
        /Movement 2|Andante/,
      );
    }
  }
});
