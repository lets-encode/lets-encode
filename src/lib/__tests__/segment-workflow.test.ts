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
  initialFacsimileModel,
  parseFacsimileMei,
  withoutIds,
  type ParsedFacsimile,
  type ZoneModel,
} from "../mei-facsimile.ts";
import { spliceSegment } from "../mei-page-splice.ts";
import { divisionContents, scoreSegments } from "../mei-segments.ts";
import { tidyMei } from "../mei-format.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";
import { mergeSegmentation } from "../segment-submission.ts";
import { assembleSubmission } from "../coordinator-policy.ts";
import type { TaskRow } from "../campaign-tables.ts";
import type { CommandContext } from "../commands/core.ts";
import { scoreDefinitionScore } from "../commands/score-definition.ts";
import {
  segmentDefinitionStarts,
  type DefinitionStart,
  type DefinitionValue,
} from "../setup/segment-definitions.ts";
import { plainStaff } from "../setup/score-def.ts";
import {
  loadMeiValidator,
  validateMei,
} from "../../../scripts/mei-validate.ts";

await loadMeiValidator();

const FRAGMENT = "sources/score.mei";
const HEAD = buildPieceHead(
  { title: "Workflow", composer: "" },
  emptySourceMetadata(),
);

const zonesOf = (model: ParsedFacsimile): ZoneModel[] =>
  model.pages.flatMap((page) => page.zones);

/** A file built from `mei`'s model as changed by `edit`, as the zone editor submits it. */
function forkOf(mei: string, edit: (zones: ZoneModel[]) => void): string {
  const model = parseFacsimileMei(mei);
  edit(zonesOf(model));
  return tidyMei(buildFacsimileMei(model, { withBreaks: true }));
}

/** Throws unless `mei` passes the MEI schema check and holds each xml:id once. */
async function assertValid(mei: string, label: string): Promise<void> {
  const check = await validateMei(mei);
  assert.ok(check.ok, `${label}: ${check.error}`);
  const ids = [...mei.matchAll(/\bxml:id="([^"]*)"/g)].map((m) => m[1]);
  const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(twice, [], `${label}: xml:ids held twice`);
}

/** The campaign score after the coordinator accepts `forkMei` for the task at `locator`. */
const accepted = (baseMei: string, forkMei: string, locator: string) =>
  assembleSubmission({
    task: {
      task_id: "P1",
      subtask_id: "",
      fragment: FRAGMENT,
      locator,
      allowlist: "",
      blocklist: "",
      depends_on: "",
    },
    tasks: [],
    configYaml: null,
    baseMei,
    forkMei,
    contributions: [],
  });

/**
 * The score definition editor's submission for segment `segment` of
 * `current`, its definitions set by `edit` from the starts the editor
 * opens with (scoreDefinitionScore); with `draft`, the draft it saves.
 */
async function scoreDefinition(
  current: string,
  segment: string,
  edit: (starts: DefinitionStart[]) => DefinitionValue[],
  draft = false,
): Promise<string> {
  // The editor reads the starts from the score as the builder writes it.
  const model = parseFacsimileMei(current);
  const found = segmentDefinitionStarts(
    buildFacsimileMei(model, { withBreaks: true }),
    model.pages,
    segment,
    segment,
  );
  assert.ok(!("error" in found));
  const ctx = {
    forge: { getRepoFile: async () => current },
    owner: "o",
    repo: "r",
  } as unknown as CommandContext;
  const task = { fragment: FRAGMENT, locator: `scoredef-${segment}` };
  const built = await scoreDefinitionScore(
    ctx,
    task as TaskRow,
    edit(found.starts),
    draft,
  );
  if ("error" in built) throw new Error(built.error);
  return built.content;
}

// Movement 1 opens with one staff in no key; its definition gets a key of
// two flats and a second staff without an id, as the editor adds one.
const definition1 = (starts: DefinitionStart[]): DefinitionValue[] =>
  starts.map((start) => {
    assert.equal(start.kind, "movement");
    if (start.kind !== "movement") throw new Error();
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
  });

// Movement 2 opens with a copy of movement 1's definition, gets a third
// staff, and its change becomes one sharp in 3/4.
const definition2 = (starts: DefinitionStart[]): DefinitionValue[] =>
  starts.map((start) => {
    if (start.kind === "change")
      return {
        kind: "change",
        measure: start.measure,
        change: { keysig: "1s", meterCount: "3", meterUnit: "4" },
      };
    assert.equal(start.scoreDef.keysig, "2f");
    assert.equal(start.scoreDef.staves.length, 2);
    return {
      kind: "movement",
      measure: start.measure,
      scoreDef: {
        ...start.scoreDef,
        staves: [...start.scoreDef.staves, plainStaff()],
      },
    };
  });

const repeats12 = (zones: ZoneModel[]) => {
  Object.assign(zones[3], { rptStart: true });
  Object.assign(zones[4], { ending: "1", rptEnd: true });
  Object.assign(zones[5], { ending: "2" });
};
const repeatsM2 = (zones: ZoneModel[]) => {
  Object.assign(zones[6], { rptStart: true });
  Object.assign(zones[11], { rptEnd: true, signs: ["daCapo"] });
};

// Two pages of six measures, as the measure correction commits them.
const corrected = tidyMei(
  buildFacsimileMei(
    {
      ...initialFacsimileModel(
        [1, 2].map((p) => ({
          image: `img/0${p}.jpg`,
          width: 800,
          height: 200,
          measures: Array.from({ length: 6 }, (_, i) => ({
            ulx: 10 + 120 * i,
            uly: 10,
            lrx: 120 + 120 * i,
            lry: 90,
          })),
        })),
      ),
      headXml: HEAD,
    },
    { withBreaks: true },
  ),
);

// Movement 1 with sections A (measures 0–2) and B (3–5); movement 2
// (6–11) with a change of key or meter at 8.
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
      Object.assign(zones[8], { defChange: true });
    }),
    "segmentation",
  ),
);

/** How many staves each measure of `mei` has, in order. */
const staffCounts = (mei: string) =>
  [...mei.matchAll(/<measure\b[\s\S]*?<\/measure>/g)].map(
    ([m]) => (m.match(/<staff\b/g) ?? []).length,
  );

/** `mei` with every seed rest of segment `id` replaced by a note, spliced as an encoding. */
function encoded(mei: string, id: string): string {
  const read = scoreSegments(mei);
  assert.ok(read.ok);
  const content = read.segments.find((s) => s.id === id)!.content;
  const [found] = divisionContents(mei, content);
  const fork =
    mei.slice(0, found.from) +
    mei
      .slice(found.from, found.to)
      .replace(/<mRest\b[^>]*\/>/g, '<note dur="1" oct="3" pname="c"/>') +
    mei.slice(found.to);
  return tidyMei(spliceSegment(mei, fork, id));
}

test("the movement 1 score definition of the live test campaign merges into a valid score", async () => {
  // The live failure: the parsed staff keeps its id, the added staff gets
  // one from the builder, and both were named scoreDef-1-staffDef-1.
  await assertValid(segmented, "segmentation");
  const submitted = await scoreDefinition(
    segmented,
    "section-1-1",
    definition1,
  );
  await assertValid(submitted, "score definition of movement 1");
});

type Step = {
  label: string;
  run: (current: string) => Promise<string>;
  owned: (merged: string) => void;
};

const STEPS: Record<string, Step> = {
  definition1: {
    label: "score definition of movement 1",
    run: async (current) =>
      accepted(
        current,
        await scoreDefinition(current, "section-1-1", definition1),
        "scoredef-section-1-1",
      ),
    owned: (merged) => {
      const model = parseFacsimileMei(merged);
      assert.equal(model.scoreDef.keysig, "2f");
      assert.equal(model.scoreDef.staves.length, 2);
      assert.equal(model.scoreDef.staves[1].clefShape, "F");
      assert.deepEqual(staffCounts(merged).slice(0, 6), Array(6).fill(2));
    },
  },
  repeats12: {
    label: "repeats of section B",
    run: async (current) =>
      accepted(current, forkOf(current, repeats12), "repeats-section-1-2"),
    owned: (merged) => {
      const zones = zonesOf(parseFacsimileMei(merged));
      assert.equal(zones[3].rptStart, true);
      assert.equal(zones[4].ending, "1");
      assert.equal(zones[5].ending, "2");
    },
  },
  definition2: {
    label: "score definition of movement 2",
    run: async (current) =>
      accepted(
        current,
        await scoreDefinition(current, "mdiv-2", definition2),
        "scoredef-mdiv-2",
      ),
    owned: (merged) => {
      const model = parseFacsimileMei(merged);
      assert.equal(model.movementDefs?.[6]?.staves.length, 3);
      assert.deepEqual(model.defChanges, {
        8: { keysig: "1s", meterCount: "3", meterUnit: "4" },
      });
      assert.deepEqual(staffCounts(merged).slice(6), Array(6).fill(3));
    },
  },
  repeatsM2: {
    label: "repeats of movement 2",
    run: async (current) =>
      accepted(current, forkOf(current, repeatsM2), "repeats-mdiv-2"),
    owned: (merged) => {
      const zones = zonesOf(parseFacsimileMei(merged));
      assert.equal(zones[6].rptStart, true);
      assert.deepEqual(zones[11].signs, ["daCapo"]);
    },
  },
};

// The score definition of movement 2 follows that of movement 1; the
// repeats and endings tasks follow the segmentation only.
const ORDERS = [
  ["definition1", "repeats12", "definition2", "repeatsM2"],
  ["repeats12", "definition1", "repeatsM2", "definition2"],
  ["repeats12", "repeatsM2", "definition1", "definition2"],
  ["definition1", "definition2", "repeatsM2", "repeats12"],
];

test("a piece walked through its setup tasks in any allowed order is valid after every step", async () => {
  const finals: string[] = [];
  for (const order of ORDERS) {
    let current = segmented;
    const done: Step[] = [];
    for (const name of order) {
      const step = STEPS[name];
      current = await step.run(current);
      const label = `${order.join(", ")}: ${step.label}`;
      await assertValid(current, label);
      // Every change accepted so far is still in the score.
      for (const before of [...done, step]) before.owned(current);
      done.push(step);
    }
    finals.push(current);

    // An encoding of section A, notes in every staff of its measures.
    const withNotes = encoded(current, "section-1-1");
    await assertValid(withNotes, `${order.join(", ")}: encoding`);
    assert.equal((withNotes.match(/<note\b/g) ?? []).length, 3 * 2);
    for (const step of done) step.owned(withNotes);

    // A score definition of movement 1 submitted from the state before the
    // encoding is refused now that section A holds notation.
    const stale = await scoreDefinition(current, "section-1-1", (starts) =>
      definition1(starts).map((value) =>
        value.kind === "movement"
          ? { ...value, scoreDef: { ...value.scoreDef, keysig: "3f" } }
          : value,
      ),
    );
    assert.throws(
      () => accepted(withNotes, stale, "scoredef-section-1-1"),
      /already holds notation, so the score definition task can no longer change it/,
    );
  }
  // The order of the tasks does not change the score.
  for (const final of finals.slice(1)) assert.equal(final, finals[0]);
});

test("a score definition draft is valid and gives the editor back its definitions", async () => {
  for (const [segment, edit, from] of [
    ["section-1-1", definition1, segmented],
    ["mdiv-2", definition2, await STEPS.definition1.run(segmented)],
  ] as const) {
    let values: DefinitionValue[] = [];
    const draft = await scoreDefinition(
      from,
      segment,
      (starts) => (values = edit(starts)),
      true,
    );
    await assertValid(draft, `draft of ${segment}`);
    // Reopened on the draft, the editor reads the same definitions.
    const model = parseFacsimileMei(draft);
    const reread = segmentDefinitionStarts(
      buildFacsimileMei(model, { withBreaks: true }),
      model.pages,
      segment,
      segment,
    );
    assert.ok(!("error" in reread));
    assert.deepEqual(
      reread.starts.map((start) =>
        start.kind === "movement"
          ? withoutIds(start.scoreDef)
          : { ...start.change },
      ),
      values.map((value) =>
        value.kind === "movement" ? withoutIds(value.scoreDef) : value.change,
      ),
    );
    // Submitted from the reopened draft, the definitions merge into the
    // campaign's score as a valid score.
    const resubmitted = await scoreDefinition(from, segment, () =>
      reread.starts.map((start) =>
        start.kind === "movement"
          ? {
              kind: "movement",
              measure: start.measure,
              scoreDef: start.scoreDef,
            }
          : { kind: "change", measure: start.measure, change: start.change },
      ),
    );
    await assertValid(resubmitted, `submission from the draft of ${segment}`);
  }
});
