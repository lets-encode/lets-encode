import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildFacsimileMei,
  DEFAULT_SCORE_DEF,
  parseFacsimileMei,
  type DefChangeModel,
  type ParsedFacsimile,
  type ScoreDefModel,
  type ZoneModel,
} from "../mei-facsimile.ts";
import { BaseScoreError, spliceSegment } from "../mei-page-splice.ts";
import { scoreSegments } from "../mei-segments.ts";
import { tidyMei } from "../mei-format.ts";
import { editPagesFrom } from "../zones/edit-pages.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";
import {
  fromBuilt,
  mergeRepeats,
  mergeScoreDefinition,
  mergeSegmentation,
  mergeSetupSubmission,
  mergeStaffNaming,
  segmentsWithNotation,
  stableIds,
} from "../segment-submission.ts";
import { joinsParts, submissionPart } from "../coordinator-policy.ts";
import { assembleSubmission } from "../submission-assembly.ts";
import {
  acceptedEncoding,
  encodingContributions,
} from "../coordinator-submission.ts";
import {
  parseStateCsv,
  parseTaskCsv,
  STATE_PATH,
  TASK_PATH,
  type HistoryRow,
  type TaskRow,
} from "../campaign-tables.ts";
import { fileOf, historyRow, pathsOf, PR } from "./coordinator-fixture.ts";
import { liedModel } from "./score-fixture.ts";
import {
  encoded,
  FRAGMENT,
  segmentContent,
  staffCounts,
  zonesOf,
} from "./segment-fixture.ts";
import { stateTable, taskTable } from "./tables-fixture.ts";

const HEAD = buildPieceHead(
  { title: "Segments", composer: "" },
  emptySourceMetadata(),
);
const OTHER_HEAD = buildPieceHead(
  { title: "Other", composer: "" },
  emptySourceMetadata(),
);
const staff = DEFAULT_SCORE_DEF.staves[0];
const clarinet = { ...staff, label: "Clarinet", transDiat: -1, transSemi: -2 };

/** A file built from `mei`'s model as changed by `edit`, as an editor submits it. */
function forkOf(
  mei: string,
  edit: (zones: ZoneModel[], model: ParsedFacsimile) => void,
  head = HEAD,
): string {
  const model = parseFacsimileMei(mei);
  edit(zonesOf(model), model);
  return buildFacsimileMei({ ...model, headXml: head }, { withBreaks: true });
}

/** Set the changes of key or meter of a model to `changes`, by measure. */
function setChanges(
  model: ParsedFacsimile,
  changes: Record<number, DefChangeModel>,
) {
  zonesOf(model).forEach((zone, i) => {
    delete zone.defChange;
    if (changes[i]) zone.defChange = true;
  });
  model.defChanges = changes;
}
/** The measures of `mei` with a change, and the changes' values. */
const changesOf = (mei: string) => {
  const model = parseFacsimileMei(mei);
  return {
    places: zonesOf(model).flatMap((zone, i) => (zone.defChange ? [i] : [])),
    values: model.defChanges ?? {},
  };
};

// Four pages of three measures, as the measure correction commits them.
const corrected = tidyMei(
  buildFacsimileMei(
    { ...liedModel(3, 3, 3, 3), headXml: HEAD },
    { withBreaks: true },
  ),
);

// Movement 1 has sections 1-1 (measures 0–2), 1-2 (3–5) and 1-3 (6–8);
// movement 2 (9–11) has none.
const divide = (zones: ZoneModel[]) => {
  Object.assign(zones[0], { mdivName: "Allegro", sectionName: "A" });
  Object.assign(zones[3], { division: "section", sectionName: "B" });
  Object.assign(zones[6], { division: "section", sectionName: "C" });
  Object.assign(zones[9], { division: "mdiv", mdivName: "Finale" });
};
const segmented = tidyMei(
  mergeSegmentation(corrected, forkOf(corrected, divide)),
);

/** Whether `mei` carries HEAD, not OTHER_HEAD. */
const ownHead = (mei: string) =>
  mei.includes(">Segments<") && !mei.includes(">Other<");
const defOf = (
  staves: ScoreDefModel["staves"],
  keysig = "0",
): ScoreDefModel => ({
  ...DEFAULT_SCORE_DEF,
  staves,
  keysig,
});

// --- Segmentation -----------------------------------------------------------

test("a segmentation takes the fork's divisions and names and nothing else", () => {
  const segments = scoreSegments(segmented);
  assert.ok(segments.ok);
  assert.deepEqual(
    segments.segments.map((s) => [s.id, s.label, s.measures, s.definitions]),
    [
      ["section-1-1", "A", 3, ["scoreDef-1"]],
      ["section-1-2", "B", 3, []],
      ["section-1-3", "C", 3, []],
      ["mdiv-2", "Finale", 3, ["scoreDef-2"]],
    ],
  );
  assert.match(segmented, /<mdiv xml:id="mdiv-1" n="1" label="Allegro">/);

  // Everything else of the fork is ignored: a moved box, another label, a
  // repeat, a header, a change of key, a score definition.
  const noisy = forkOf(
    corrected,
    (zones, model) => {
      divide(zones);
      zones[1].box = { ulx: 0, uly: 0, lrx: 5, lry: 5 };
      zones[2].label = "99";
      zones[5].rptEnd = true;
      setChanges(model, { 4: { keysig: "3s" } });
      model.scoreDef = defOf([staff, staff]);
    },
    OTHER_HEAD,
  );
  const merged = tidyMei(mergeSegmentation(corrected, noisy));
  assert.equal(merged, segmented);
  assert.ok(ownHead(merged));
});

test("a segmentation keeps the score's changes, and the definitions where a movement still starts", () => {
  // Movement 2 has staves of its own and the change at 4 has values.
  const set = tidyMei(
    mergeScoreDefinition(
      segmented,
      forkOf(segmented, (_, model) => {
        model.movementDefs = { 9: defOf([staff, staff]) };
        setChanges(model, { 4: { keysig: "2f" } });
      }),
    ),
  );
  // Movement 2 now starts at 6; the change at 4 stays.
  const moved = tidyMei(
    mergeSegmentation(
      set,
      forkOf(set, (zones) => {
        delete zones[9].division;
        zones[6].division = "mdiv";
      }),
    ),
  );
  const model = parseFacsimileMei(moved);
  assert.deepEqual(model.defChanges, { 4: { keysig: "2f" } });
  assert.equal(model.movementDefs, undefined);
  assert.deepEqual(staffCounts(moved), Array(12).fill(1));
  // Movement 2 still starts at 9 when a section is added before it.
  const divided = tidyMei(
    mergeSegmentation(
      set,
      forkOf(set, (zones) => {
        zones[7].division = "section";
      }),
    ),
  );
  const kept = parseFacsimileMei(divided);
  assert.deepEqual(kept.defChanges, { 4: { keysig: "2f" } });
  assert.deepEqual(Object.keys(kept.movementDefs ?? {}), ["9"]);
  assert.equal(kept.movementDefs![9].staves.length, 2);
  assert.deepEqual(staffCounts(divided), [...Array(9).fill(1), 2, 2, 2]);
});

test("a submission with another measure at a position is refused, with as many on the page", () => {
  assert.throws(
    () =>
      mergeSegmentation(
        corrected,
        forkOf(corrected, (zones) => (zones[4].id = "measure-40")),
      ),
    (e) =>
      !(e instanceof BaseScoreError) &&
      /^Error: Measure 5 on page 2 of the score is another measure in the submission\.$/.test(
        String(e),
      ),
  );
});

test("a segmentation is refused when a page has other measures or a segment holds notation", () => {
  assert.throws(
    () =>
      mergeSegmentation(
        corrected,
        forkOf(corrected, (_, model) => model.pages[1].zones.pop()),
      ),
    (e) =>
      !(e instanceof BaseScoreError) &&
      /Page 2 holds 3 measures in the score and 2 in the submission/.test(
        (e as Error).message,
      ),
  );
  assert.throws(
    () =>
      mergeSegmentation(
        encoded(segmented, "mdiv-2"),
        forkOf(segmented, divide),
      ),
    /Finale already holds notation, so the segmentation can no longer change it/,
  );
});

/** The measure numbers of `mei`, as its zones and its measures give them. */
const labelsOf = (mei: string) => {
  const labels = zonesOf(parseFacsimileMei(mei)).map((zone) => zone.label);
  assert.deepEqual(
    [...mei.matchAll(/<measure\b[^>]*?\bn="([^"]*)"/g)].map((m) => m[1]),
    labels,
  );
  return labels;
};

test("a segmentation numbers the measures again: from 1 at each movement, on through a section", () => {
  assert.deepEqual(labelsOf(corrected), [
    ...["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"],
  ]);
  // Sections start at 3 and 6, movement 2 at 9.
  assert.deepEqual(labelsOf(segmented), [
    ...["1", "2", "3", "4", "5", "6", "7", "8", "9", "1", "2", "3"],
  ]);
  // The numbers the fork gives are not read.
  const renumbered = forkOf(corrected, (zones) => {
    divide(zones);
    zones.forEach((zone, i) => (zone.label = String(100 + i)));
  });
  assert.equal(tidyMei(mergeSegmentation(corrected, renumbered)), segmented);
  // Moved back into one movement, the numbers run on.
  const joined = tidyMei(
    mergeSegmentation(
      segmented,
      forkOf(segmented, (zones) => delete zones[9].division),
    ),
  );
  assert.deepEqual(labelsOf(joined), labelsOf(corrected));
});

test("a segmentation numbers a pickup at a movement start 0 and keeps the numbers entered by hand", () => {
  // The measure correction set a pickup at 9 (numbered 9a and 9b with the
  // measure before it) and entered 8x at 7 and 50 at 10.
  const base = tidyMei(
    forkOf(corrected, (zones) => {
      zones[9].pickup = true;
      zones[8].label = "9a";
      zones[9].label = "9b";
      zones[7].label = "8x";
      zones[10].label = "50";
      zones[11].label = "51";
    }),
  );
  assert.deepEqual(labelsOf(base), [
    ...["1", "2", "3", "4", "5", "6", "7", "8x", "9a", "9b", "50", "51"],
  ]);
  const merged = tidyMei(mergeSegmentation(base, forkOf(base, divide)));
  assert.deepEqual(labelsOf(merged), [
    ...["1", "2", "3", "4", "5", "6", "7", "8x", "9", "0", "50", "51"],
  ]);
  // The measure correction reads back the numbers entered by hand only.
  const pages = editPagesFrom({
    model: parseFacsimileMei(merged),
    regions: [],
    imageUrls: [],
  });
  assert.deepEqual(
    pages.flatMap((page) => page.zones.map((zone) => zone.override)),
    [null, null, null, null, null, null, null, "8x", null, null, "50", null],
  );
});

test("a movement's only section goes through every setup task and an encoding, and stays one segment", () => {
  const single = (zones: ZoneModel[]) => {
    Object.assign(zones[0], { firstSection: true, sectionName: "Vivace" });
    Object.assign(zones[6], { division: "mdiv", mdivName: "Finale" });
  };
  let score = tidyMei(mergeSegmentation(corrected, forkOf(corrected, single)));
  const check = (label: string) => {
    const read = scoreSegments(score);
    assert.ok(read.ok, label);
    assert.deepEqual(
      read.segments.map((s) => s.id),
      ["mdiv-1", "mdiv-2"],
      label,
    );
    const zones = zonesOf(parseFacsimileMei(score));
    assert.deepEqual(
      [0, 6].map((i) => [zones[i].firstSection, zones[i].sectionName]),
      [
        [true, "Vivace"],
        [undefined, undefined],
      ],
      label,
    );
    assert.equal(
      score.match(/<section\b[^>]* n="1" label="Vivace"/g)?.length,
      1,
    );
  };
  check("segmentation");
  score = tidyMei(
    mergeRepeats(
      score,
      forkOf(score, (zones) => (zones[1].rptEnd = true)),
    ),
  );
  check("repeats");
  score = tidyMei(
    mergeScoreDefinition(
      score,
      forkOf(score, (_, model) => (model.scoreDef = defOf([staff, staff]))),
    ),
  );
  check("score definition");
  score = encoded(score, "mdiv-1");
  assert.match(score, /<note\b/);
  check("encoding");
  // Taken back, the score is the one without it.
  const plain = (zones: ZoneModel[]) =>
    Object.assign(zones[6], { division: "mdiv", mdivName: "Finale" });
  const marked = tidyMei(
    mergeSegmentation(corrected, forkOf(corrected, single)),
  );
  assert.equal(
    tidyMei(mergeSegmentation(marked, forkOf(corrected, plain))),
    tidyMei(mergeSegmentation(corrected, forkOf(corrected, plain))),
  );
});

// --- Repeats and endings ----------------------------------------------------

const repeatsOf = (zones: ZoneModel[]) => {
  Object.assign(zones[3], { rptStart: true, signs: ["segno"] });
  Object.assign(zones[4], { ending: "1", rptEnd: true });
  // At the end of a section, and below at the end of a movement.
  Object.assign(zones[5], { ending: "2", barline: "dbl", signs: ["fine"] });
};

test("a repeats and endings task takes the marks of every segment and nothing else", () => {
  const fork = forkOf(
    segmented,
    (zones, model) => {
      repeatsOf(zones);
      zones[0].rptStart = true;
      zones[11].barline = "end";
      zones[10].rptBoth = true;
      // Outside the task: a moved box, another name, another definition.
      zones[4].box = { ulx: 0, uly: 0, lrx: 5, lry: 5 };
      zones[9].mdivName = "Rondo";
      setChanges(model, { 4: { keysig: "4s" } });
      model.scoreDef = defOf([staff, staff]);
    },
    OTHER_HEAD,
  );
  const merged = tidyMei(mergeRepeats(segmented, fork));
  const zones = zonesOf(parseFacsimileMei(merged));
  assert.deepEqual(
    zones.flatMap((z, i) => {
      const marks = [
        z.rptStart && "start",
        z.rptEnd && "end",
        z.rptBoth && "both",
        z.barline,
        z.ending && `ending ${z.ending}`,
        ...(z.signs ?? []),
      ].filter(Boolean);
      return marks.length ? [`${i}: ${marks.join(", ")}`] : [];
    }),
    [
      "0: start",
      "3: start, segno",
      "4: end, ending 1",
      "5: dbl, ending 2, fine",
      "10: both",
      "11: end",
    ],
  );
  assert.equal(
    segmentContent(merged, "section-1-3"),
    segmentContent(segmented, "section-1-3"),
  );
  assert.equal(zones[4].box.lrx, 190);
  assert.equal(zones[9].mdivName, "Finale");
  assert.ok(ownHead(merged));
  assert.equal(parseFacsimileMei(merged).scoreDef.staves.length, 1);
  // A mark the submission lacks is taken away.
  assert.equal(
    tidyMei(
      mergeRepeats(
        merged,
        forkOf(segmented, () => {}),
      ),
    ),
    segmented,
  );
});

test("a repeats and endings task is refused when a segment holds notation", () => {
  assert.throws(
    () =>
      mergeRepeats(
        encoded(segmented, "section-1-3"),
        forkOf(segmented, repeatsOf),
      ),
    /C already holds notation, so the repeats and endings task can no longer change it/,
  );
});

// --- Score definition -------------------------------------------------------

test("a score definition task takes every definition and nothing else", () => {
  const fork = forkOf(
    segmented,
    (zones, model) => {
      model.scoreDef = defOf([staff, clarinet], "2s");
      setChanges(model, { 4: { keysig: "3f", meterSym: "cut" } });
      model.movementDefs = { 9: defOf([staff, staff, staff]) };
      // Outside the task: a repeat and a moved box.
      zones[4].rptEnd = true;
      zones[2].box = { ulx: 0, uly: 0, lrx: 5, lry: 5 };
    },
    OTHER_HEAD,
  );
  const merged = tidyMei(mergeScoreDefinition(segmented, fork));
  const model = parseFacsimileMei(merged);
  assert.equal(model.scoreDef.keysig, "2s");
  assert.equal(model.scoreDef.staves[1].label, "Clarinet");
  assert.deepEqual(model.defChanges, { 4: { keysig: "3f", meterSym: "cut" } });
  assert.deepEqual(Object.keys(model.movementDefs ?? {}), ["9"]);
  assert.deepEqual(staffCounts(merged), [...Array(9).fill(2), 3, 3, 3]);
  assert.equal(zonesOf(model)[4].rptEnd, undefined);
  assert.equal(zonesOf(model)[2].box.lrx, 290);
  assert.ok(ownHead(merged));
  const ids = [...merged.matchAll(/xml:id="([^"]*)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  // A definition or change the submission lacks is taken away.
  const again = parseFacsimileMei(
    mergeScoreDefinition(
      merged,
      forkOf(merged, (_, m) => {
        delete m.movementDefs;
        setChanges(m, {});
      }),
    ),
  );
  assert.equal(again.movementDefs, undefined);
  assert.equal(again.defChanges, undefined);
});

test("a key change restates the key of a transposing staff", () => {
  const withClarinet = tidyMei(
    mergeScoreDefinition(
      segmented,
      forkOf(segmented, (_, model) => {
        model.scoreDef = defOf([staff, clarinet], "2s");
      }),
    ),
  );
  const merged = tidyMei(
    mergeScoreDefinition(
      withClarinet,
      forkOf(withClarinet, (_, model) => {
        setChanges(model, { 4: { keysig: "3f" } });
      }),
    ),
  );
  assert.match(
    merged,
    /<scoreDef xml:id="scoredef-change-1" keysig="3f">\s*<staffGrp xml:id="[^"]*">\s*<staffDef xml:id="[^"]*" n="2" keysig="1f"\/>\s*<\/staffGrp>\s*<\/scoreDef>/,
  );
  assert.deepEqual(parseFacsimileMei(merged).defChanges, {
    4: { keysig: "3f" },
  });

  // An encoding submission may not change the restated key; other ids of
  // the marker's children and other whitespace between its tags pass.
  const withKey = (keysig: string) =>
    merged.replace(
      /(<staffDef xml:id=")[^"]*(" n="2" keysig=")1f"/,
      (_, a, b) => `${a}other-id${b}${keysig}"`,
    );
  assert.throws(
    () => spliceSegment(merged, withKey("2f"), "section-1-2"),
    /The key or time signature at measure 5 of B was changed\. It is set in "Score definition"\./,
  );
  const respaced = withKey("1f").replace(
    /<staffGrp xml:id="[^"]*">\s*/,
    '<staffGrp xml:id="grp">',
  );
  assert.doesNotThrow(() => spliceSegment(merged, respaced, "section-1-2"));
  // The score definition task changes them.
  const again = tidyMei(
    mergeScoreDefinition(
      merged,
      forkOf(merged, (_, model) => {
        setChanges(model, { 4: { keysig: "4f" } });
      }),
    ),
  );
  assert.match(again, /<staffDef xml:id="[^"]*" n="2" keysig="2f"\/>/);
});

test("a change of meter moves the signs after it", () => {
  const base = tidyMei(
    mergeRepeats(
      segmented,
      forkOf(segmented, (zones) => {
        zones[7].signs = ["fine"];
      }),
    ),
  );
  const tstamp = (mei: string) =>
    /<repeatMark xml:id="repeatMark-8-1" func="fine" staff="1" tstamp="(\d+)"/.exec(
      mei,
    )?.[1];
  assert.equal(tstamp(base), "5");
  const merged = mergeScoreDefinition(
    base,
    forkOf(base, (_, model) => {
      setChanges(model, { 4: { meterCount: "3" } });
    }),
  );
  assert.equal(tstamp(tidyMei(merged)), "4");
});

test("a score definition task is refused when a segment holds notation", () => {
  const fork = forkOf(segmented, (_, model) => {
    setChanges(model, { 4: { keysig: "1s" } });
  });
  for (const [id, name] of [
    ["section-1-1", "A"],
    ["mdiv-2", "Finale"],
  ])
    assert.throws(
      () => mergeScoreDefinition(encoded(segmented, id), fork),
      new RegExp(
        `${name} already holds notation, so the score definition task can no longer change it`,
      ),
    );
});

test("a movement without a definition of its own has a copy of the one before it", () => {
  // Movements of three measures each; movement 4 has a definition of its own.
  const four = tidyMei(
    mergeSegmentation(
      corrected,
      forkOf(corrected, (zones) => {
        for (const i of [3, 6, 9]) zones[i].division = "mdiv";
      }),
    ),
  );
  const merged = tidyMei(
    mergeScoreDefinition(
      four,
      forkOf(four, (_, model) => {
        model.scoreDef = defOf([staff, clarinet], "2s");
        model.movementDefs = { 9: defOf([staff, staff, staff]) };
      }),
    ),
  );
  const model = parseFacsimileMei(merged);
  assert.deepEqual(Object.keys(model.movementDefs ?? {}), ["9"]);
  assert.deepEqual(staffCounts(merged), [...Array(9).fill(2), 3, 3, 3]);
  // Movements 2 and 3 open with a copy: the key and the clarinet.
  for (const k of [2, 3]) {
    const opening = new RegExp(
      `<scoreDef xml:id="scoreDef-${k}"[\\s\\S]*?</scoreDef>`,
    ).exec(merged)![0];
    assert.match(opening, /^<scoreDef xml:id="scoreDef-\d" keysig="2s">/);
    assert.match(opening, />Clarinet</);
  }
});

test("a failure of the rebuilt score is the campaign score's when its own rebuild fails too", () => {
  // The score's measure 5 has another xml:id than the builder gives it.
  const renamed = segmented.replace(
    'xml:id="measure-5"',
    'xml:id="measure-five"',
  );
  assert.throws(
    () => mergeRepeats(renamed, forkOf(renamed, repeatsOf)),
    (e) =>
      e instanceof BaseScoreError &&
      (e as Error).message ===
        "The score does not match the score built again from its own measures: Measure 5 of B is missing from the rebuilt score.",
  );
  // A failure with the submitted fields only is the submission's.
  const base = parseFacsimileMei(segmented);
  const merged = structuredClone(base);
  zonesOf(merged)[4].rptEnd = true;
  assert.throws(
    () =>
      fromBuilt(base, merged, (built) => {
        if (built.includes('right="rptend"')) throw new Error("Refused.");
        return built;
      }),
    (e) =>
      !(e instanceof BaseScoreError) &&
      (e as Error).message ===
        "The submission cannot be written into the score: Refused.",
  );
  assert.throws(
    () =>
      fromBuilt(base, merged, () => {
        throw new Error("Refused.");
      }),
    (e) =>
      e instanceof BaseScoreError &&
      (e as Error).message ===
        "The score does not match the score built again from its own measures: Refused.",
  );
});

test("segmentsWithNotation finds the segments that hold more than the builder writes", () => {
  const read = scoreSegments(segmented);
  assert.ok(read.ok);
  const model = parseFacsimileMei(segmented);
  assert.deepEqual(segmentsWithNotation(segmented, model, read.segments), []);
  const directed = segmented.replace(
    /(<measure xml:id="measure-8"[^>]*>)/,
    '$1<dynam staff="1" tstamp="1">p</dynam>',
  );
  assert.deepEqual(
    segmentsWithNotation(directed, parseFacsimileMei(directed), read.segments),
    ["section-1-3"],
  );
});

// --- Submissions made from the same score, applied in either order ----------

/** The score after `first` and then `second`, each made from `base`, as each is committed. */
const inOrder = (
  base: string,
  first: (base: string, fork: string) => string,
  firstFork: string,
  second: (base: string, fork: string) => string,
  secondFork: string,
) => tidyMei(second(tidyMei(first(base, firstFork)), secondFork));

test("repeats and definitions made from the same score give the same score in either order", () => {
  const repeats = forkOf(segmented, (zones) => {
    repeatsOf(zones);
    Object.assign(zones[7], { signs: ["daCapo"] });
    Object.assign(zones[9], { rptStart: true });
    Object.assign(zones[11], { rptEnd: true, ending: "1" });
    // Before the change of meter at 4, and at the end of movement 1.
    Object.assign(zones[3], { barline: "dbl" });
    Object.assign(zones[8], { barline: "end" });
  });
  const definitions = forkOf(segmented, (_, model) => {
    model.scoreDef = defOf([staff, clarinet, staff], "1s");
    setChanges(model, {
      4: { meterCount: "3", meterUnit: "4" },
      10: { keysig: "2f" },
    });
    model.movementDefs = { 9: defOf([staff, staff]) };
  });
  const one = inOrder(
    segmented,
    mergeRepeats,
    repeats,
    mergeScoreDefinition,
    definitions,
  );
  const other = inOrder(
    segmented,
    mergeScoreDefinition,
    definitions,
    mergeRepeats,
    repeats,
  );
  assert.equal(one, other);
  // Each submission's part is in the result.
  assert.equal(tidyMei(mergeRepeats(one, repeats)), one);
  assert.equal(tidyMei(mergeScoreDefinition(one, definitions)), one);
  assert.notEqual(one, tidyMei(mergeRepeats(segmented, repeats)));
  assert.notEqual(one, tidyMei(mergeScoreDefinition(segmented, definitions)));
  assert.deepEqual(changesOf(one).places, [4, 10]);
  assert.deepEqual(
    zonesOf(parseFacsimileMei(one)).flatMap((z, i) =>
      z.barline ? [`${i}: ${z.barline}`] : [],
    ),
    ["3: dbl", "5: dbl", "8: end"],
  );
});

test("a score definition sets, moves and takes away the places of changes, in several movements", () => {
  const define = (base: string, changes: Record<number, DefChangeModel>) =>
    tidyMei(
      mergeScoreDefinition(
        base,
        forkOf(base, (_, model) => setChanges(model, changes)),
      ),
    );
  // In a later section, at the start of a section, and in movement 2.
  const first = {
    1: { keysig: "1s" },
    6: { meterSym: "cut" },
    10: { keysig: "2f", meterCount: "3", meterUnit: "8" },
  };
  const one = define(segmented, first);
  assert.deepEqual(changesOf(one), { places: [1, 6, 10], values: first });
  const segments = scoreSegments(one);
  assert.ok(segments.ok);
  assert.deepEqual(
    segments.segments.map((s) => s.definitions),
    [
      ["scoreDef-1", "scoredef-change-1"],
      [],
      ["scoredef-change-2"],
      ["scoreDef-2", "scoredef-change-3"],
    ],
  );
  // The one at 1 moves to 2, those at 6 and 10 go.
  const two = define(one, { 2: { keysig: "1s" } });
  assert.deepEqual(changesOf(two), {
    places: [2],
    values: { 2: { keysig: "1s" } },
  });
  // Without changes the score is what it was before.
  assert.equal(define(two, {}), define(segmented, {}));
  // A repeats and endings task keeps them, wherever they stand.
  assert.deepEqual(
    changesOf(tidyMei(mergeRepeats(one, forkOf(segmented, repeatsOf)))),
    changesOf(one),
  );
});

test("a score definition with a change that changes nothing is refused", () => {
  const define = (changes: Record<number, DefChangeModel>) => () =>
    mergeScoreDefinition(
      segmented,
      forkOf(segmented, (_, model) => setChanges(model, changes)),
    );
  const refusal = (label: string) =>
    new RegExp(
      `Measure ${label}: the key and time signature are the same as before it\\. Enter what changes here, or remove the change\\.`,
    );
  assert.throws(define({ 4: {} }), refusal("5"));
  assert.throws(define({ 4: { keysig: "0" } }), refusal("5"));
  // The same key again after a change to it; back to the first key is one.
  assert.throws(
    define({ 1: { keysig: "2s" }, 4: { keysig: "2s" } }),
    refusal("5"),
  );
  assert.doesNotThrow(define({ 1: { keysig: "2s" }, 4: { keysig: "0" } }));
  // Movement 2 starts with its own key: the change before it does not count.
  assert.doesNotThrow(define({ 8: { keysig: "2s" }, 10: { keysig: "2s" } }));
  // One at a movement start is left out.
  const start = mergeScoreDefinition(
    segmented,
    forkOf(segmented, (_, model) => setChanges(model, { 9: {} })),
  );
  assert.deepEqual(changesOf(start).places, []);
});

test("a score with an empty mark of an earlier segmentation can still be read and defined", () => {
  const marked = (type = "") =>
    segmented.replace(
      '<measure xml:id="measure-5"',
      (tag) => `<scoreDef xml:id="scoredef-change-1"${type}/>${tag}`,
    );
  assert.deepEqual(changesOf(marked(' type="unchanged"')).places, [4]);
  const base = marked();
  assert.deepEqual(changesOf(base), { places: [4], values: {} });
  const merged = mergeScoreDefinition(
    base,
    forkOf(base, (_, model) => setChanges(model, { 7: { keysig: "1f" } })),
  );
  assert.deepEqual(changesOf(merged), {
    places: [7],
    values: { 7: { keysig: "1f" } },
  });
  // The segmentation and the repeats and endings leave it where it is.
  for (const merge of [mergeSegmentation, mergeRepeats])
    assert.deepEqual(
      changesOf(
        merge(
          base,
          forkOf(base, () => {}),
        ),
      ).places,
      [4],
    );
});

// --- Ids ---------------------------------------------------------------------

test("stableIds numbers the builder's ids within their measure or definition", () => {
  const mei = stableIds(
    '<mei><meiHead><label xml:id="label-1"/></meiHead><music><body><mdiv xml:id="mdiv-1"><score><scoreDef xml:id="scoreDef-1"><staffGrp xml:id="staffGrp-1"/></scoreDef><section xml:id="section-1"><measure xml:id="measure-1"><staff xml:id="staff-1"><layer xml:id="layer-1"/></staff><staff xml:id="staff-2"><layer xml:id="layer-2"/></staff></measure><measure xml:id="measure-2"><staff xml:id="staff-3"><layer xml:id="own"/></staff></measure></section></score></mdiv></body></music></mei>',
  );
  for (const id of [
    "label-1",
    "scoreDef-1-staffGrp-1",
    "measure-1-staff-1",
    "measure-1-layer-1",
    "measure-1-staff-2",
    "measure-1-layer-2",
    "measure-2-staff-1",
    "own",
  ])
    assert.ok(mei.includes(`xml:id="${id}"`), id);
  // An id the model carries, numbered within its definition or another, is
  // numbered again by position next to a new one.
  assert.equal(
    stableIds(
      '<body><mdiv xml:id="mdiv-1"><scoreDef xml:id="scoreDef-2"><staffDef xml:id="scoreDef-1-staffDef-1"/><staffDef xml:id="staffDef-1"/><staffDef xml:id="violin"/><staffDef xml:id="scoreDef-2-staffDef-1"/></scoreDef></mdiv></body>',
    ),
    '<body><mdiv xml:id="mdiv-1"><scoreDef xml:id="scoreDef-2"><staffDef xml:id="scoreDef-2-staffDef-1"/><staffDef xml:id="scoreDef-2-staffDef-2"/><staffDef xml:id="violin"/><staffDef xml:id="scoreDef-2-staffDef-3"/></scoreDef></mdiv></body>',
  );
});

// --- Assembly and acceptance -------------------------------------------------

const row = (task_id: string, locator: string) =>
  taskTable(`${task_id},,${FRAGMENT},${locator}`)[0];

test("assembleSubmission joins each kind of task by its locator", () => {
  const assemble = (locator: string, baseMei: string, forkMei: string) =>
    assembleSubmission({
      task: row("P0002", locator),
      tasks: [row("P0001", "measure-zones"), row("P0002", locator)],
      baseMei,
      forkMei,
      contributions: [],
    });
  const segmentationFork = forkOf(corrected, divide);
  assert.equal(
    assemble("segmentation", corrected, segmentationFork),
    tidyMei(mergeSegmentation(corrected, segmentationFork)),
  );
  const repeatsFork = forkOf(segmented, repeatsOf);
  assert.equal(
    assemble("repeats", segmented, repeatsFork),
    tidyMei(mergeRepeats(segmented, repeatsFork)),
  );
  const definitionFork = forkOf(segmented, (_, model) => {
    model.movementDefs = { 9: defOf([staff, staff]) };
  });
  assert.equal(
    assemble("scoredef", segmented, definitionFork),
    tidyMei(mergeScoreDefinition(segmented, definitionFork)),
  );
  // An encoding task of a segment takes that segment's content only.
  const noted = encoded(segmented, "mdiv-2");
  const fork = noted.replace('label="Allegro"', 'label="Presto"');
  const spliced = assemble("segment-mdiv-2", segmented, fork);
  assert.equal(spliced, tidyMei(spliceSegment(segmented, fork, "mdiv-2")));
  assert.match(spliced, /label="Allegro"/);
  const changed = tidyMei(
    mergeScoreDefinition(
      segmented,
      forkOf(segmented, (_, model) =>
        setChanges(model, { 4: { keysig: "2s" } }),
      ),
    ),
  );
  assert.throws(
    () =>
      assemble(
        "segment-section-1-2",
        changed,
        changed.replace(
          '<scoreDef xml:id="scoredef-change-1" keysig="2s"/>',
          '<scoreDef xml:id="scoredef-change-1" keysig="1s"/>',
        ),
      ),
    /key or time signature at measure 5 of B was changed/,
  );
  // A measure correction takes the fork with the score's header, until the
  // piece has tasks of its segments.
  const measures = forkOf(corrected, () => {}, OTHER_HEAD);
  assert.ok(ownHead(assemble("measure-zones", corrected, measures)));
  assert.throws(
    () =>
      assembleSubmission({
        task: row("P0001", "measure-zones"),
        tasks: [row("P0001", "measure-zones"), row("T0001", "segment-mdiv-2")],
        baseMei: segmented,
        forkMei: measures,
        contributions: [],
      }),
    /cannot change once the piece is divided into segments/,
  );
});

const segmentTasks = taskTable(
  `P0001,,${FRAGMENT},measure-zones`,
  `P0001,S0001,${FRAGMENT},measure-zones`,
  `P0002,,${FRAGMENT},segmentation,,,P0001`,
  `P0002,S0001,${FRAGMENT},segmentation`,
);
const acceptedState = () =>
  stateTable(
    "P0001,,completed,9,2026-06-24T10:00:00Z",
    "P0001,S0001,completed,,,pass|8|2026-06-24T11:00:00Z",
    "P0002,,validation_required,42,2026-06-25T10:00:00Z",
    "P0002,S0001,validation_required",
  );
const accept = (
  task: TaskRow,
  tasks: TaskRow[],
  mei: string,
  pastHistory: HistoryRow[] = [],
) =>
  acceptedEncoding({
    pr: PR,
    task,
    tasks,
    mei,
    sideFiles: [],
    accepted: {
      state: acceptedState(),
      locks: [],
      history: historyRow("submit_encoding", "accepted", "", {
        task_id: task.task_id,
      }),
    },
    held: [],
    pastHistory,
  });

test("an accepted segmentation plans the tasks of the piece's segments in the same commit", () => {
  const decision = accept(segmentTasks[2], segmentTasks, segmented);
  assert.equal(decision.ok, true);
  const files = decision.files!;
  assert.equal(fileOf(files, FRAGMENT), segmented);
  const tasks = parseTaskCsv(fileOf(files, TASK_PATH)!)
    .filter((t) => t.subtask_id === "")
    .map((t) => [t.task_id, t.locator, t.depends_on]);
  assert.deepEqual(tasks, [
    ["P0001", "measure-zones", ""],
    ["P0002", "segmentation", "P0001"],
    ["P0003", "repeats", "P0002"],
    ["P0004", "scoredef", "P0002"],
    ["T0001", "segment-section-1-1", "P0003 P0004"],
    ["T0002", "segment-section-1-2", "P0003 P0004"],
    ["T0003", "segment-section-1-3", "P0003 P0004"],
    ["T0004", "segment-mdiv-2", "P0003 P0004"],
  ]);
  const state = parseStateCsv(fileOf(files, STATE_PATH)!);
  assert.equal(state.rows.length, 16);
  assert.deepEqual(
    state.rows.find((r) => r.task_id === "T0004" && r.subtask_id === "")
      ?.status,
    "encoding_required",
  );
});

test("a movement's only section changes no segment, no name and no task, whoever wrote its number and label", () => {
  const plain = tidyMei(
    mergeSegmentation(
      corrected,
      forkOf(corrected, (zones) =>
        Object.assign(zones[6], { division: "mdiv", mdivName: "Finale" }),
      ),
    ),
  );
  const planned = (mei: string) => {
    const read = scoreSegments(mei);
    assert.ok(read.ok);
    const decision = accept(segmentTasks[2], segmentTasks, mei);
    assert.equal(decision.ok, true);
    return {
      segments: read.segments.map(({ id, kind, label, measures }) => [
        id,
        kind,
        label,
        measures,
      ]),
      tasks: fileOf(decision.files!, TASK_PATH),
    };
  };
  const without = planned(plain);
  for (const attributes of [' n="1"', ' label="A"', ' n="1" label="A"']) {
    const written = plain.replace(/<section\b/, `<section${attributes}`);
    assert.notEqual(written, plain);
    assert.deepEqual(planned(written), without, attributes);
    // Nor does a submission that says nothing of it, which takes it away.
    assert.equal(
      tidyMei(
        mergeSegmentation(
          written,
          forkOf(plain, () => {}),
        ),
      ),
      plain,
      attributes,
    );
  }
});

test("a segmentation that takes a movement start back leaves no mark of its section", () => {
  const start = { division: "mdiv", firstSection: true, sectionName: "Trio" };
  const marked = tidyMei(
    mergeSegmentation(
      corrected,
      forkOf(corrected, (zones) => Object.assign(zones[6], start)),
    ),
  );
  assert.match(marked, /<section\b[^>]* n="1" label="Trio"/);
  const moved = tidyMei(
    mergeSegmentation(
      marked,
      forkOf(corrected, (zones) =>
        Object.assign(zones[9], { division: "mdiv" }),
      ),
    ),
  );
  assert.doesNotMatch(moved, /Trio|<section\b[^>]* n=/);
  assert.ok(
    zonesOf(parseFacsimileMei(moved)).every((zone) => !zone.firstSection),
  );
});

test("a segmentation whose plan is refused is rejected with the reason in words", () => {
  // The first segmentation planned a task for segment section-1-3, which a
  // volunteer has claimed; the new segmentation removes the segment.
  const planned = [
    ...segmentTasks,
    ...taskTable(
      `T0003,,${FRAGMENT},segment-section-1-3,,,P0002`,
      `T0003,S0001,${FRAGMENT},segment-section-1-3`,
    ),
  ];
  const merged = tidyMei(
    mergeSegmentation(
      segmented,
      forkOf(segmented, (zones) => delete zones[6].division),
    ),
  );
  const decision = accept(planned[2], planned, merged, [
    historyRow("submit_encoding", "accepted", "", {
      task_id: "T0003",
      user_id: "7",
    }),
  ]);
  assert.equal(decision.ok, false);
  assert.equal(decision.reason, "segments_unplanned");
  assert.match(
    decision.detail!,
    /A task of a segment that this segmentation removes or changes has already been started/,
  );
  assert.equal(decision.history?.outcome, "rejected");
  assert.equal(decision.files, undefined);
});

test("an accepted measure correction of a piece keeps the task table", () => {
  const decision = accept(segmentTasks[0], segmentTasks, corrected);
  assert.equal(decision.ok, true);
  assert.ok(!pathsOf(decision.files!).includes(TASK_PATH));
});

test("the tasks of a segment are named, joined and credited by their kind", () => {
  const kinds = [
    ["segmentation", "the segmentation", true, undefined],
    ["repeats", "the repeats and endings", true, undefined],
    ["scoredef", "the score definition", true, undefined],
    ["segment-section-2-1", "Movement 2 · Section 1", true, "mei-friend"],
    ["measure-zones", "the encoding", false, undefined],
  ] as const;
  for (const [locator, part, joins, application] of kinds) {
    assert.equal(submissionPart(locator), part);
    assert.equal(joinsParts(locator), joins, locator);
    const [contribution] = encodingContributions({
      task: row("P0002", locator),
      kept: [],
      commitMessages: [],
      pr: PR,
      pastHistory: [],
      now: "2026-06-25T10:00:00Z",
    });
    assert.equal(contribution.application, application, locator);
  }
});

// --- A piece prepared by OMR ------------------------------------------------

test("the measures of a piece prepared by OMR stay empty and its definitions keep @optimize through the setup tasks", () => {
  const omr = tidyMei(
    buildFacsimileMei(
      { ...parseFacsimileMei(corrected), headXml: HEAD },
      { withBreaks: true, emptyMeasures: true, optimize: true },
    ),
  );
  const empty = (mei: string) => {
    assert.doesNotMatch(mei, /<mRest\b/);
    const opening = mei.match(/<scoreDef\b[^>]*xml:id="scoreDef-[^>]*>/g) ?? [];
    assert.ok(opening.length);
    for (const tag of opening) assert.match(tag, /optimize="true"/);
  };
  let score = tidyMei(mergeSegmentation(omr, forkOf(omr, divide)));
  empty(score);
  assert.equal(scoreSegments(score).ok, true);
  score = tidyMei(
    mergeRepeats(
      score,
      forkOf(score, (zones) => {
        zones[2].rptEnd = true;
        zones[3].barline = "dbl";
      }),
    ),
  );
  empty(score);
  assert.match(score, /right="rptend"/);
  score = tidyMei(
    mergeScoreDefinition(
      score,
      forkOf(score, (_, model) => {
        model.scoreDef = defOf([{ ...staff, label: "Flute" }], "2s");
      }),
    ),
  );
  empty(score);
  assert.match(score, /Flute/);
  assert.match(score, /right="dbl"/);
  // The staves come from the layout correction.
  assert.throws(
    () =>
      mergeScoreDefinition(
        score,
        forkOf(score, (_, model) => {
          model.scoreDef = defOf([staff, staff]);
        }),
      ),
    /come from the naming of its staves, which gives 1; the submission defines 2/,
  );
  // Once a segment holds notation, the refusal names it, not an empty one.
  const content = segmentContent(score, "section-1-2");
  const noted = score.replace(
    content,
    content.replace(
      /<layer\b([^>]*?)\s*\/>/,
      '<layer$1><note dur="1" oct="4" pname="c"/></layer>',
    ),
  );
  assert.notEqual(noted, score);
  assert.throws(
    () =>
      mergeSegmentation(
        noted,
        forkOf(noted, () => {}),
      ),
    /Section 2.* already holds notation|B.* already holds notation/,
  );
});

test("a staff naming gives every movement its staves and keeps what other tasks set meanwhile", () => {
  const omr = tidyMei(
    buildFacsimileMei(
      { ...parseFacsimileMei(corrected), headXml: HEAD },
      { withBreaks: true, emptyMeasures: true },
    ),
  );
  const divided = tidyMei(mergeSegmentation(omr, forkOf(omr, divide)));
  // The naming is made on the divided score; repeats are accepted meanwhile.
  const named = buildFacsimileMei(
    {
      ...parseFacsimileMei(divided),
      headXml: OTHER_HEAD,
      scoreDef: defOf(
        [
          { ...staff, id: "s-flute", label: "Flute" },
          { ...staff, id: "s-bass", label: "Bass", clefShape: "F" },
        ],
        "2s",
      ),
    },
    { withBreaks: true, emptyMeasures: true, optimize: true },
  );
  const score = tidyMei(
    mergeRepeats(
      divided,
      forkOf(divided, (zones) => Object.assign(zones[2], { rptEnd: true })),
    ),
  );
  assert.equal(mergeSetupSubmission("staff-layout", score, named), score);
  const merged = tidyMei(mergeStaffNaming(score, named));
  assert.ok(ownHead(merged));
  assert.deepEqual(new Set(staffCounts(merged)), new Set([2]));
  assert.match(merged, /right="rptend"/);
  assert.match(merged, /optimize="true"/);
  assert.doesNotMatch(merged, /<mRest\b/);
  const model = parseFacsimileMei(merged);
  assert.deepEqual(
    model.scoreDef.staves.map((s) => s.label),
    ["Flute", "Bass"],
  );
  // The second movement opens with the same staves.
  assert.equal(model.movementDefs, undefined);
  assert.equal(merged.match(/<label[^>]*>Flute</g)?.length, 2);
  const read = scoreSegments(merged);
  assert.ok(read.ok);
  assert.equal(read.segments.length, 4);
  // Not once a segment holds notation.
  const noted = merged.replace(
    /<layer\b([^>]*?)\s*\/>/,
    '<layer$1><note dur="1" oct="4" pname="c"/></layer>',
  );
  assert.notEqual(noted, merged);
  assert.throws(() => mergeStaffNaming(noted, named), /already holds notation/);
});
