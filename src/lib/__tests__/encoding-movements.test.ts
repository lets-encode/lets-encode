// The staves of an uploaded encoding, chosen per movement in the score
// definition task: the two cases of staff-check.design.md and the guards of
// the merge (mergeScoreDefinition).

import { test } from "node:test";
import assert from "node:assert/strict";

import { movementStavesOf, withMovementStaves } from "../encoding-align.ts";
import { encodingProposal } from "../encoding-proposal.ts";
import {
  encodingMovement,
  lostGroups,
  measurePreview,
  mergeMovement,
  movedStaves,
  placedEncoding,
  proposedDefinition,
  sourcesOf,
  staffKeyOf,
  takenBackPlace,
  sourcesProblem,
  withSources,
  type StaffSources,
} from "../encoding-movements.ts";
import {
  buildFacsimileMei,
  DEFAULT_SCORE_DEF,
  parseFacsimileMei,
  type ParsedFacsimile,
  type ZoneModel,
} from "../mei-facsimile.ts";
import { tidyMei } from "../mei-format.ts";
import { BaseScoreError } from "../mei-page-splice.ts";
import { divisionContents, scoreSegments } from "../mei-segments.ts";
import {
  mergeRepeats,
  type UploadedEncoding,
  mergeScoreDefinition,
} from "../segment-submission.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";
import {
  loadMeiValidator,
  validateMei,
} from "../../../scripts/mei-validate.ts";
import { HEAD, alignTo, skeleton, upload } from "./encoding-fixture.ts";
import { mergeDefinitions } from "./segment-fixture.ts";

await loadMeiValidator();

const staffDef = (n: number, name: string, clef: string, line: number) =>
  `<staffDef n="${n}" lines="5" clef.shape="${clef}" clef.line="${line}"><label>${name}</label></staffDef>`;
const scoreDef = (names: [string, string, number][]) =>
  `<scoreDef meter.count="4" meter.unit="4"><staffGrp>${names.map(([name, clef, line], i) => staffDef(i + 1, name, clef, line)).join("")}</staffGrp></scoreDef>`;

/** A measure with a note per staff, each staff on an octave of its own, so
    the staff a note comes from can be told; `marks` are control events. */
const bar = (id: string, staves: number, marks = "", attrs = "") =>
  `<measure xml:id="${id}" n="${id}"${attrs}>${Array.from(
    { length: staves },
    (_, s) =>
      `<staff n="${s + 1}"><layer n="1"><note xml:id="${id}-n${s + 1}" pname="c" oct="${s + 1}" dur="1"/></layer></staff>`,
  ).join("")}${marks}</measure>`;

const VIOLIN: [string, string, number] = ["Violino", "G", 2];
const VIOLA: [string, string, number] = ["Viola", "C", 3];
const CONTINUO: [string, string, number] = ["Continuo", "F", 4];

const ONE = upload(
  bar(
    "a",
    3,
    '<tempo staff="3" tstamp="1">Allegro</tempo><dynam startid="#a-n3">f</dynam>',
  ) +
    bar("b", 3, '<slur startid="#b-n1" endid="#c-n1"/>') +
    bar("c", 3, "", ' right="end"'),
  scoreDef([VIOLIN, VIOLA, CONTINUO]),
);

// Two movements, the second with a flute above and a bass below.
const TWO = upload(
  bar("a", 3) + bar("b", 3, "", ' right="end"'),
  scoreDef([VIOLIN, VIOLA, CONTINUO]),
).replace(
  "</mdiv>",
  () =>
    `</mdiv><mdiv><score>${scoreDef([["Flauto", "G", 2], VIOLIN, VIOLA, CONTINUO, ["Basso", "F", 4]])}<section>${bar("d", 5, '<dynam staff="2" tstamp="1">p</dynam>')}${bar("e", 5, "", ' right="end"')}</section></score></mdiv>`,
);

const head = buildPieceHead(
  { title: "T", composer: "" },
  emptySourceMetadata(),
);

/** The piece's score with rests as the segmentation leaves it, and the
    alignment record of `file`. */
function piece(
  file: string,
  measures: number,
  flags: Record<number, Partial<ZoneModel>> = {},
) {
  const score = tidyMei(
    buildFacsimileMei(
      parseFacsimileMei(
        skeleton([measures], 1, flags).replace(HEAD, () => head),
      ),
      { withBreaks: true },
    ),
  );
  const { record } = alignTo(score, file);
  return { score, record };
}

/** `score` after the score definition task: per movement (by the ordinal of its
    first measure) the encoding's definition with the staves `sources`. */
function defined(
  score: string,
  file: string,
  record: string,
  sources: Record<number, StaffSources>,
  change: (model: ParsedFacsimile) => void = () => {},
) {
  const placed = placedEncoding(file, record);
  const model = parseFacsimileMei(score);
  const zones = model.pages.flatMap((page) => page.zones);
  const starts = Object.keys(sources).map(Number);
  const staves: UploadedEncoding["staves"] = {};
  starts.forEach((from, i) => {
    const movement = encodingMovement(placed, {
      from,
      to: starts[i + 1] ?? zones.length,
    });
    const full = proposedDefinition(movement);
    const def = {
      ...full,
      groups: [],
      staves: sources[from].map((s) => ({
        ...full.staves[(s ?? 1) - 1],
        ...(s === null ? { label: "Empty" } : {}),
      })),
    };
    if (from === 0) model.scoreDef = def;
    else model.movementDefs = { ...model.movementDefs, [from]: def };
    staves[zones[from].id!] = sources[from];
  });
  change(model);
  const mei = tidyMei(
    mergeDefinitions(score, buildFacsimileMei(model, { withBreaks: true }), {
      upload: file,
      record,
      staves,
    }),
  );
  return { mei, record: withMovementStaves(record, staves) };
}

/** Per measure, the octaves of its notes by staff ("" for an empty staff). */
const octaves = (mei: string) =>
  [...mei.matchAll(/<measure\b[\s\S]*?<\/measure>/g)].map(([text]) =>
    [...text.matchAll(/<staff\b[\s\S]*?<\/staff>/g)]
      .map(([staff]) => /\boct="(\d)"/.exec(staff)?.[1] ?? "-")
      .join(""),
  );

async function assertValid(mei: string) {
  const check = await validateMei(mei);
  assert.ok(check.ok, check.error);
  const ids = [...mei.matchAll(/\bxml:id="([^"]*)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, "an xml:id is held twice");
}

const segmentText = (mei: string, i: number) => {
  const read = scoreSegments(mei);
  assert.ok(read.ok);
  const [at] = divisionContents(mei).get(read.segments[i].content) ?? [];
  return mei.slice(at.from, at.to);
};

test("one movement, one staff too many: the staff is left out, then chosen again after requested changes", async () => {
  const { score, record } = piece(ONE, 3);
  assert.match(score, /<mRest/);

  const first = defined(score, ONE, record, { 0: [1, 2] });
  await assertValid(first.mei);
  assert.deepEqual(octaves(first.mei), ["12", "12", "12"]);
  // The tempo moves to the violin, the dynamic of the continuo note is gone.
  assert.match(first.mei, /<tempo\b[^>]*staff="1"[^>]*>Allegro/);
  assert.doesNotMatch(first.mei, /<dynam/);
  assert.match(first.mei, /<slur\b[^>]*startid="#b-n1"/);
  assert.deepEqual(movementStavesOf(first.record), { "measure-1": [1, 2] });

  // A repeat accepted in between.
  const marked = parseFacsimileMei(first.mei);
  marked.pages[0].zones[2].rptEnd = true;
  const repeated = tidyMei(
    mergeRepeats(first.mei, buildFacsimileMei(marked, { withBreaks: true })),
  );
  assert.deepEqual(octaves(repeated), ["12", "12", "12"]);

  const second = defined(repeated, ONE, first.record, { 0: [1, 3] });
  await assertValid(second.mei);
  assert.deepEqual(octaves(second.mei), ["13", "13", "13"]);
  assert.match(second.mei, /<tempo\b[^>]*staff="2"[^>]*>Allegro/);
  assert.match(second.mei, /<dynam\b[^>]*startid="#a-n3"/);
  assert.match(second.mei, /right="rptend"/);
  assert.deepEqual(
    parseFacsimileMei(second.mei).scoreDef.staves.map((s) => s.label),
    ["Violino", "Continuo"],
  );
});

test("a repeat set and taken back does not count as an edit, and the encoding's barline returns", () => {
  const { score, record } = piece(ONE, 3);
  const first = defined(score, ONE, record, { 0: [1, 2, 3] });
  const with_ = (rptEnd: boolean, mei: string) => {
    const model = parseFacsimileMei(mei);
    model.pages[0].zones[2].rptEnd = rptEnd;
    return tidyMei(
      mergeRepeats(mei, buildFacsimileMei(model, { withBreaks: true })),
    );
  };
  const back = with_(false, with_(true, first.mei));
  assert.doesNotMatch(back, /right="/);
  const again = defined(back, ONE, first.record, { 0: [1, 2, 3] });
  assert.match(again.mei, /right="end"/);
});

test("two movements, the second with other staves: each takes its own, a change to one leaves the other", async () => {
  const { score, record } = piece(TWO, 4, { 2: { division: "mdiv" } });
  const first = defined(score, TWO, record, {
    0: [1, 2, 3],
    2: [2, 1, 3, null, 5],
  });
  await assertValid(first.mei);
  assert.deepEqual(octaves(first.mei), ["123", "123", "213-5", "213-5"]);
  // The dynamic of the violin follows it.
  assert.match(first.mei, /<dynam\b[^>]*staff="1"/);
  const model = parseFacsimileMei(first.mei);
  assert.deepEqual(
    model.movementDefs?.[2].staves.map((s) => s.label),
    ["Violino", "Flauto", "Viola", "Empty", "Basso"],
  );
  assert.deepEqual(movementStavesOf(first.record), {
    "measure-1": [1, 2, 3],
    "measure-3": [2, 1, 3, null, 5],
  });

  const second = defined(first.mei, TWO, first.record, {
    0: [1, 2, 3],
    2: [1, 2, 3, 4, 5],
  });
  await assertValid(second.mei);
  assert.deepEqual(octaves(second.mei), ["123", "123", "12345", "12345"]);
  assert.equal(segmentText(second.mei, 0), segmentText(first.mei, 0));
});

test("the name of a movement's only section stays with an encoding's notation, and the encoding's own does not come in", async () => {
  const file = ONE.replace("<section", '<section n="1" label="Marsch"');
  assert.notEqual(file, ONE);
  const only = (mei: string) => /<section\b[^>]*>/.exec(mei)![0];
  // Nothing set in the segmentation.
  const plain = piece(file, 3);
  assert.ok(
    encodingProposal(file, plain.record).every(
      (m) => !m.sectionName && !m.division,
    ),
  );
  const bare = defined(plain.score, file, plain.record, { 0: [1, 2, 3] });
  assert.doesNotMatch(only(bare.mei), / n=| label=/);
  // A first section set there.
  const set = piece(file, 3, {
    0: { firstSection: true, sectionName: "Vivace" },
  });
  const first = defined(set.score, file, set.record, { 0: [1, 2, 3] });
  await assertValid(first.mei);
  assert.deepEqual(octaves(first.mei), ["123", "123", "123"]);
  assert.match(only(first.mei), / n="1" label="Vivace"/);
  // A repeats and endings task after it.
  const marked = parseFacsimileMei(first.mei);
  marked.pages[0].zones[1].rptEnd = true;
  const repeated = tidyMei(
    mergeRepeats(first.mei, buildFacsimileMei(marked, { withBreaks: true })),
  );
  assert.deepEqual(octaves(repeated), ["123", "123", "123"]);
  assert.match(only(repeated), / n="1" label="Vivace"/);
  const names = (mei: string) => {
    const read = scoreSegments(mei);
    assert.ok(read.ok);
    return read.segments.map((s) => [s.id, s.label]);
  };
  assert.deepEqual(names(repeated), names(bare.mei));
});

test("notation entered by hand in one movement stays, and does not keep another from being defined", async () => {
  const { score, record } = piece(TWO, 4, { 2: { division: "mdiv" } });
  const both = defined(score, TWO, record, { 0: [1, 2, 3], 2: [1, 2] });
  const model = parseFacsimileMei(both.mei);
  const define = (mei: string, movement: string, sources: StaffSources[]) =>
    tidyMei(
      mergeScoreDefinition(
        mei,
        buildFacsimileMei(model, { withBreaks: true }),
        movement,
        {
          upload: TWO,
          record,
          staves: { "measure-1": sources[0], "measure-3": sources[1] },
        },
      ),
    );
  const chosen: StaffSources[] = [
    [1, 2, 3],
    [1, 2],
  ];
  // The first movement is defined and then edited; one of its notes has an id
  // the encoding uses in the second, and a slur names a note it lacks.
  const first = define(score, "mdiv-1", chosen);
  assert.deepEqual(octaves(first).slice(2), octaves(score).slice(2));
  const taken = /<note\b[^>]*xml:id="([^"]*)"/.exec(
    segmentText(both.mei, 1),
  )![1];
  const edited = first
    .replace(/(<note\b[^>]*xml:id=")[^"]*"/, (_, a) => `${a}${taken}"`)
    .replace("</measure>", '<slur startid="#gone"/></measure>');
  assert.notEqual(edited, first);
  assert.throws(() => define(edited, "mdiv-1", chosen), /Movement 1 holds/);

  const second = define(edited, "mdiv-2", chosen);
  assert.equal(segmentText(second, 0), segmentText(tidyMei(edited), 0));
  assert.deepEqual(octaves(second), octaves(both.mei));
  await assertValid(second);
});

test("breaks set in one movement's notation do not keep the next from being defined", () => {
  const { score, record } = piece(TWO, 6, {
    1: { sb: true },
    2: { division: "mdiv" },
    4: { sb: true },
  });
  const both = defined(score, TWO, record, { 0: [1, 2, 3], 2: [1, 2] });
  const fork = buildFacsimileMei(parseFacsimileMei(both.mei), {
    withBreaks: true,
  });
  const files = {
    upload: TWO,
    record,
    staves: { "measure-1": [1, 2, 3], "measure-3": [1, 2] },
  };
  const first = tidyMei(mergeScoreDefinition(score, fork, "mdiv-1", files));
  // The second is defined again after a change request too.
  const requested = tidyMei(mergeScoreDefinition(first, fork, "mdiv-2", files));
  for (const mei of [first, requested])
    for (const edited of [
      mei.replace(/<sb\b[^>]*\/>/, ""),
      mei.replace(
        /(<measure xml:id="measure-2"[\s\S]*?<\/measure>)/,
        "$1<sb/>",
      ),
    ]) {
      assert.notEqual(edited, mei);
      const again = mergeScoreDefinition(edited, fork, "mdiv-2", {
        ...files,
        record: both.record,
      });
      assert.deepEqual(octaves(again), octaves(both.mei));
    }
});

test("a movement edited outside the app is refused", () => {
  const { score, record } = piece(TWO, 4, { 2: { division: "mdiv" } });
  const first = defined(score, TWO, record, { 0: [1, 2, 3], 2: [1, 2] });
  const again = (mei: string) =>
    defined(mei, TWO, first.record, { 0: [1, 2], 2: [1, 2] });
  again(first.mei);
  assert.throws(
    () => again(first.mei.replace('oct="2"', 'oct="6"')),
    /holds notation that does not come from the uploaded encoding/,
  );
  // Notation in a score whose record names no staves.
  assert.throws(
    () => defined(first.mei, TWO, record, { 0: [1, 2], 2: [1, 2] }),
    /holds notation that does not come from the uploaded encoding/,
  );
});

test("the staves chosen have to fit the definition and the encoding", () => {
  const { score, record } = piece(ONE, 3);
  const placed = placedEncoding(ONE, record);
  const movement = encodingMovement(placed, { from: 0, to: 3 });
  assert.equal(sourcesProblem([3, null, 1], 3, movement), null);
  assert.match(sourcesProblem([1, 2], 3, movement)!, /for 2 staves.*has 3/);
  assert.match(sourcesProblem([1, 4], 2, movement)!, /has no staff 4/);
  assert.match(sourcesProblem([1, 1], 2, movement)!, /staff 1 .* twice/);
  assert.match(sourcesProblem(undefined, 1, movement)!, /does not say/);
  assert.throws(
    () => mergeDefinitions(score, score, { upload: ONE, record, staves: {} }),
    /does not say which staves/,
  );
});

test("a record that does not fit the score or the encoding is the campaign's fault", () => {
  const { score, record } = piece(ONE, 3);
  const merge = (changed: string) => () =>
    mergeDefinitions(score, score, {
      upload: ONE,
      record: changed,
      staves: { "measure-1": [1] },
    });
  const fields = JSON.parse(record);
  const refused = (change: object, message: RegExp) =>
    assert.throws(merge(JSON.stringify({ ...fields, ...change })), (e) => {
      assert.ok(e instanceof BaseScoreError);
      assert.match(e.message, message);
      return true;
    });
  refused({ matches: [[0, 0]] }, /places 1 measures, the score has 3/);
  refused(
    {
      matches: [
        [0, 0],
        [1, 0],
        [7, 0],
      ],
    },
    /does not have/,
  );
  refused(
    {
      fileMeasures: {
        removed: [],
        added: [],
        changed: [{ kind: "divide", id: "gone", beat: 2, newId: "x" }],
      },
    },
    /cannot be merged/,
  );
  // The score holds the notation, the files are not given.
  const { mei } = defined(score, ONE, record, { 0: [1] });
  assert.throws(() => mergeDefinitions(mei, mei), BaseScoreError);
});

test("proposedDefinition: the encoding's staves, and the choice before where they are the same", () => {
  const same = TWO.replace(/<mdiv><score><scoreDef[\s\S]*?<\/scoreDef>/g, (x) =>
    x.replace(
      /<scoreDef[\s\S]*<\/scoreDef>/,
      scoreDef([VIOLIN, VIOLA, CONTINUO]),
    ),
  );
  const definitions = (file: string) => {
    const { record } = piece(file, 4, { 2: { division: "mdiv" } });
    const placed = placedEncoding(file, record);
    const one = encodingMovement(placed, { from: 0, to: 2 });
    const two = encodingMovement(placed, { from: 2, to: 4 });
    const first = proposedDefinition(one);
    assert.deepEqual(sourcesOf(first), [1, 2, 3]);
    const [violin, viola] = first.staves;
    const def = withSources(
      { ...first, staves: [violin, { ...violin, label: "Oboe" }, viola] },
      [1, null, 2],
    );
    return { two, second: proposedDefinition(two, { movement: one, def }) };
  };
  const { second, two } = definitions(same);
  assert.deepEqual(sourcesOf(second), [1, null, 2]);
  assert.deepEqual(
    second.staves.map((s) => s.label),
    ["Violino", "Oboe", "Viola"],
  );
  // The notes of staves 4 and 5 are there without a definition.
  assert.deepEqual(
    two.staves.map(({ n, defined }) => [n, defined]),
    [
      [1, true],
      [2, true],
      [3, true],
      [4, false],
      [5, false],
    ],
  );
  assert.deepEqual(sourcesOf(definitions(TWO).second), [1, 2, 3, 4, 5]);
});

test("mergeMovement names the measures whose marks change", () => {
  const { score, record } = piece(ONE, 3);
  const { changedAt, movedEvents, droppedEvents } = mergeMovement(
    score,
    placedEncoding(ONE, record),
    { from: 0, to: 3 },
    [1, 2],
  );
  assert.deepEqual([movedEvents, droppedEvents], [1, ["dynam"]]);
  assert.deepEqual(changedAt, { dropped: [0], moved: [0], crossStaff: [] });
});

test("movedStaves: the staves outside the longest run in the encoding's order", () => {
  assert.deepEqual([...movedStaves([1, 2, null, 3])], []);
  assert.deepEqual([...movedStaves([null, 1, 3, 2, 4])], [3]);
  assert.deepEqual([...movedStaves([5, 1, 2, 3])], [0]);
});

test("lostGroups: a group counts as kept where its staves are joined in the definition", () => {
  const { record } = piece(ONE, 3);
  const movement = encodingMovement(placedEncoding(ONE, record), {
    from: 0,
    to: 3,
  });
  const group = {
    start: 1,
    end: 2,
    symbol: "bracket",
    label: "",
    barThru: true,
    oneInstrument: false,
  };
  movement.def.groups = [group];
  const lost = (sources: StaffSources) =>
    lostGroups(
      movement,
      proposedDefinition(movement, {
        movement,
        def: withSources(
          {
            ...movement.def,
            staves: sources.map(() => movement.def.staves[0]),
          },
          sources,
        ),
      }),
    );
  assert.equal(lost([1, 2, 3]), 0);
  assert.equal(lost([3, 1, 2]), 0);
  assert.equal(lost([1, 3, 2]), 1);
  assert.equal(lost([1, 3]), 1);
});

test("measurePreview: one measure with its music, under the clef in force there", async () => {
  // The continuo changes its clef in the first measure.
  const file = ONE.replace(
    'oct="3" dur="1"/>',
    () => 'oct="3" dur="1"/><clef shape="C" line="4"/>',
  );
  const { record } = piece(file, 3);
  const placed = placedEncoding(file, record);
  const movement = encodingMovement(placed, { from: 0, to: 3 });
  const def = withSources(
    {
      ...movement.def,
      staves: [2, 0, 1].map((i) => movement.def.staves[i]),
    },
    [3, null, 2],
  );
  const clefs = (mei: string) =>
    parseFacsimileMei(mei).scoreDef.staves.map(
      (s) => `${s.clefShape}${s.clefLine}`,
    );
  const [first, second] = [0, 1].map((at) =>
    measurePreview(placed, movement, at, def, head),
  );
  assert.deepEqual(octaves(first), ["3-2"]);
  assert.deepEqual(clefs(first), ["F4", "G2", "C3"]);
  assert.deepEqual(clefs(second), ["C4", "G2", "C3"]);
  await assertValid(second);
});

test("takenBackPlace: where the staff stood before, else as in the encoding", () => {
  const staff = (source: number | null) => ({
    ...DEFAULT_SCORE_DEF.staves[0],
    source,
  });
  const [one, two, three, four, empty] = [1, 2, 3, 4, null].map(staff);
  /** The place of the staff at `i` of `staves` in `left`, once removed. */
  const back = (staves: (typeof one)[], i: number, left: (typeof one)[]) => {
    const keys = staves.map(staffKeyOf);
    return takenBackPlace(staves[i].source!, left, {
      above: keys.slice(0, i).reverse(),
      below: keys.slice(i + 1),
    });
  };
  assert.equal(takenBackPlace(2, [one, three]), 1);
  assert.equal(takenBackPlace(1, [three, two]), 0);
  // Moved to the end and removed there; first, and removed there.
  assert.equal(back([one, three, four, two], 3, [one, three, four]), 3);
  assert.equal(back([four, one, two], 0, [one, two]), 0);
  // Beside an empty staff.
  assert.equal(back([one, empty, two], 2, [one, empty]), 2);
  assert.equal(back([one, two, empty], 1, [one, empty]), 1);
  // A neighbour is gone; both are gone; they stand the other way round.
  assert.equal(back([three, one, two], 1, [two]), 0);
  assert.equal(back([one, two, three], 1, [four]), 0);
  assert.equal(back([one, three, two], 1, [two, four, one]), 3);
});
