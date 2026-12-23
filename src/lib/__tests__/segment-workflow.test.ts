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
  definitionStarts,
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
 * The score definition editor's submission on `current`, its definitions set
 * by `edit` from the starts the editor opens with (scoreDefinitionScore); with
 * `draft`, the draft it saves.
 */
async function scoreDefinition(
  current: string,
  edit: (starts: DefinitionStart[]) => DefinitionValue[],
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
    edit(startsIn(current)),
    draft,
  );
  if ("error" in built) throw new Error(built.error);
  return built.content;
}
/** The definition starts of `mei` as the editor reads them. */
function startsIn(mei: string): DefinitionStart[] {
  const model = parseFacsimileMei(mei);
  const found = definitionStarts(
    buildFacsimileMei(model, { withBreaks: true }),
    model.pages,
  );
  assert.ok(!("error" in found));
  return found.starts;
}

// Movement 1 opens with one staff in no key; its definition gets a key of
// two flats and a second staff without an id, as the editor adds one.
const definition1 = (start: DefinitionStart): DefinitionValue => {
  assert.ok(start.kind === "movement");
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
// as the editor makes it, gets a third staff, and its change becomes one
// sharp in 3/4.
const definitions = (starts: DefinitionStart[]): DefinitionValue[] => {
  const [movement1, movement2, change] = starts;
  const one = definition1(movement1);
  assert.ok(one.kind === "movement");
  assert.equal(movement2.kind, "movement");
  assert.equal(change.kind, "change");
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
      measure: change.measure,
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
    ([movement1, , change]) => [
      definition1(movement1),
      { kind: "change", measure: change.measure, change: {} },
    ],
    true,
  );
  await assertValid(draft, "draft");
  const reopened = parseFacsimileMei(draft);
  assert.equal(reopened.movementDefs, undefined);
  const [movement1, movement2, change] = startsIn(draft);
  assert.ok(movement1.kind === "movement" && movement2.kind === "movement");
  assert.equal(movement1.scoreDef.staves.length, 2);
  // It shows movement 1's definition as it is now.
  assert.deepEqual(
    withoutIds(movement2.scoreDef),
    withoutIds(movement1.scoreDef),
  );
  assert.deepEqual(change.kind === "change" && change.change, {});

  // With every definition set, the draft reads back as entered and is
  // submitted as a valid score.
  let values: DefinitionValue[] = [];
  const full = await scoreDefinition(
    segmented,
    (starts) => (values = definitions(starts)),
    true,
  );
  const reread = startsIn(full).map(
    (start): DefinitionValue =>
      start.kind === "movement"
        ? {
            kind: "movement",
            measure: start.measure,
            scoreDef: start.scoreDef,
          }
        : { kind: "change", measure: start.measure, change: start.change },
  );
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
