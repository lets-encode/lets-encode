import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildFacsimileMei,
  DEFAULT_SCORE_DEF,
  initialFacsimileModel,
  parseFacsimileMei,
  type ParsedFacsimile,
  type ScoreDefModel,
  type ZoneModel,
} from "../mei-facsimile.ts";
import { BaseScoreError, spliceSegment } from "../mei-page-splice.ts";
import { divisionContents, scoreSegments } from "../mei-segments.ts";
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
import {
  assembleSubmission,
  joinsParts,
  submissionPart,
} from "../coordinator-policy.ts";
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

const HEAD = buildPieceHead(
  { title: "Segments", composer: "" },
  emptySourceMetadata(),
);
const OTHER_HEAD = buildPieceHead(
  { title: "Other", composer: "" },
  emptySourceMetadata(),
);
const box = (i: number) => ({
  ulx: 10 + 100 * i,
  uly: 10,
  lrx: 100 + 100 * i,
  lry: 90,
});
const staff = DEFAULT_SCORE_DEF.staves[0];
const clarinet = { ...staff, label: "Clarinet", transDiat: -1, transSemi: -2 };

/** The measures of a model in score order. */
const zonesOf = (model: ParsedFacsimile): ZoneModel[] =>
  model.pages.flatMap((page) => page.zones);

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

// Four pages of three measures, as the measure correction commits them.
const corrected = tidyMei(
  buildFacsimileMei(
    {
      ...initialFacsimileModel(
        [1, 2, 3, 4].map((p) => ({
          image: `img/0${p}.jpg`,
          width: 400,
          height: 200,
          measures: [box(0), box(1), box(2)],
        })),
      ),
      headXml: HEAD,
    },
    { withBreaks: true },
  ),
);

// Movement 1 has sections 1-1 (measures 0–2), 1-2 (3–5, the key or meter
// changes at 4) and 1-3 (6–8); movement 2 (9–11) has none.
const divide = (zones: ZoneModel[]) => {
  Object.assign(zones[0], { mdivName: "Allegro", sectionName: "A" });
  Object.assign(zones[3], { division: "section", sectionName: "B" });
  Object.assign(zones[4], { defChange: true });
  Object.assign(zones[6], { division: "section", sectionName: "C" });
  Object.assign(zones[9], { division: "mdiv", mdivName: "Finale" });
};
const segmented = tidyMei(
  mergeSegmentation(corrected, forkOf(corrected, divide)),
);

/** Whether `mei` carries HEAD, not OTHER_HEAD. */
const ownHead = (mei: string) =>
  mei.includes(">Segments<") && !mei.includes(">Other<");
/** The content of the element `id` in `mei`. */
const contentOf = (mei: string, id: string) => {
  const [found] = divisionContents(mei, id);
  return mei.slice(found.from, found.to);
};
/** The content of segment `id` of `mei`. */
const segmentContent = (mei: string, id: string) => {
  const read = scoreSegments(mei);
  assert.ok(read.ok);
  return contentOf(mei, read.segments.find((s) => s.id === id)!.content);
};
/** How many staves each measure of `mei` has, in order. */
const staffCounts = (mei: string) =>
  [...mei.matchAll(/<measure\b[\s\S]*?<\/measure>/g)].map(
    ([m]) => (m.match(/<staff\b/g) ?? []).length,
  );
/** `mei` with the seed rests of segment `id` replaced by notes. */
const encoded = (mei: string, id: string) => {
  const fork = mei.replace(
    segmentContent(mei, id),
    segmentContent(mei, id).replace(
      /<mRest\b[^>]*\/>/g,
      '<note dur="1" oct="4" pname="c"/>',
    ),
  );
  return tidyMei(spliceSegment(mei, fork, id));
};
const defOf = (
  staves: ScoreDefModel["staves"],
  keysig = "0",
): ScoreDefModel => ({
  ...DEFAULT_SCORE_DEF,
  staves,
  keysig,
});

// --- Segmentation -----------------------------------------------------------

test("a segmentation takes the fork's divisions, names and change marks and nothing else", () => {
  const segments = scoreSegments(segmented);
  assert.ok(segments.ok);
  assert.deepEqual(
    segments.segments.map((s) => [s.id, s.label, s.measures, s.definitions]),
    [
      ["section-1-1", "A", 3, ["scoreDef-1"]],
      ["section-1-2", "B", 3, ["scoredef-change-1"]],
      ["section-1-3", "C", 3, []],
      ["mdiv-2", "Finale", 3, ["scoreDef-2"]],
    ],
  );
  assert.match(segmented, /<mdiv xml:id="mdiv-1" n="1" label="Allegro">/);

  // Everything else of the fork is ignored: a moved box, another label, a
  // repeat, a header, a change's values, a score definition.
  const noisy = forkOf(
    corrected,
    (zones, model) => {
      divide(zones);
      zones[1].box = { ulx: 0, uly: 0, lrx: 5, lry: 5 };
      zones[2].label = "99";
      zones[5].rptEnd = true;
      model.defChanges = { 4: { keysig: "3s" } };
      model.scoreDef = defOf([staff, staff]);
    },
    OTHER_HEAD,
  );
  const merged = tidyMei(mergeSegmentation(corrected, noisy));
  assert.equal(merged, segmented);
  assert.ok(ownHead(merged));
});

test("a segmentation keeps the score's definitions where a movement or change still starts", () => {
  // Movement 2 has staves of its own and the change at 4 has values.
  const set = tidyMei(
    mergeScoreDefinition(
      tidyMei(
        mergeScoreDefinition(
          segmented,
          forkOf(segmented, (_, model) => {
            model.movementDefs = { 9: defOf([staff, staff]) };
          }),
          "mdiv-2",
        ),
      ),
      forkOf(segmented, (_, model) => {
        model.defChanges = { 4: { keysig: "2f" } };
      }),
      "section-1-2",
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

// --- Repeats and endings ----------------------------------------------------

const repeatsOf = (zones: ZoneModel[]) => {
  Object.assign(zones[3], { rptStart: true, signs: ["segno"] });
  Object.assign(zones[4], { ending: "1", rptEnd: true });
  Object.assign(zones[5], { ending: "2", signs: ["fine"] });
};

test("a repeats and endings task takes the marks of its segment and nothing else", () => {
  const fork = forkOf(
    segmented,
    (zones, model) => {
      repeatsOf(zones);
      // Outside the task: a repeat in another segment, a moved box, another
      // name, another definition.
      zones[0].rptStart = true;
      zones[10].rptBoth = true;
      zones[4].box = { ulx: 0, uly: 0, lrx: 5, lry: 5 };
      zones[9].mdivName = "Rondo";
      model.defChanges = { 4: { keysig: "4s" } };
      model.scoreDef = defOf([staff, staff]);
    },
    OTHER_HEAD,
  );
  const merged = tidyMei(mergeRepeats(segmented, fork, "section-1-2"));
  const zones = zonesOf(parseFacsimileMei(merged));
  assert.deepEqual(
    zones.map((z) => [
      z.rptStart ?? false,
      z.rptEnd ?? false,
      z.rptBoth ?? false,
      z.ending ?? "",
      z.signs ?? [],
    ]),
    zonesOf(parseFacsimileMei(segmented)).map((_, i) =>
      i === 3
        ? [true, false, false, "", ["segno"]]
        : i === 4
          ? [false, true, false, "1", []]
          : i === 5
            ? [false, false, false, "2", ["fine"]]
            : [false, false, false, "", []],
    ),
  );
  for (const id of ["section-1-1", "section-1-3", "mdiv-2"])
    assert.equal(segmentContent(merged, id), segmentContent(segmented, id));
  assert.equal(zones[4].box.lrx, 200);
  assert.equal(zones[9].mdivName, "Finale");
  assert.ok(ownHead(merged));
  assert.equal(parseFacsimileMei(merged).scoreDef.staves.length, 1);
});

test("a repeats and endings task is refused when its segment holds notation or does not exist", () => {
  assert.throws(
    () =>
      mergeRepeats(
        encoded(segmented, "section-1-2"),
        forkOf(segmented, repeatsOf),
        "section-1-2",
      ),
    /B already holds notation/,
  );
  assert.throws(
    () => mergeRepeats(segmented, forkOf(segmented, repeatsOf), "section-9"),
    BaseScoreError,
  );
});

// --- Score definition -------------------------------------------------------

test("a score definition task takes the definitions that start in its segment and nothing else", () => {
  const fork = forkOf(
    segmented,
    (zones, model) => {
      model.defChanges = { 4: { keysig: "3f", meterSym: "cut" } };
      // Outside the task: the opening definitions and a repeat.
      model.scoreDef = defOf([staff, staff], "2s");
      model.movementDefs = { 9: defOf([staff, staff, staff]) };
      zones[4].rptEnd = true;
      zones[2].box = { ulx: 0, uly: 0, lrx: 5, lry: 5 };
    },
    OTHER_HEAD,
  );
  const merged = tidyMei(mergeScoreDefinition(segmented, fork, "section-1-2"));
  const model = parseFacsimileMei(merged);
  assert.deepEqual(model.defChanges, { 4: { keysig: "3f", meterSym: "cut" } });
  assert.equal(model.scoreDef.staves.length, 1);
  assert.equal(model.scoreDef.keysig, "0");
  assert.equal(model.movementDefs, undefined);
  assert.equal(zonesOf(model)[4].rptEnd, undefined);
  assert.equal(zonesOf(model)[2].box.lrx, 300);
  // The range is this segment and the one after it, up to movement 2.
  assert.equal(
    segmentContent(merged, "section-1-1"),
    segmentContent(segmented, "section-1-1"),
  );
  assert.equal(
    segmentContent(merged, "mdiv-2"),
    segmentContent(segmented, "mdiv-2"),
  );
  assert.ok(ownHead(merged));
});

test("a score definition with other staves regenerates the staves of its movement and of no other", () => {
  // Movement 2 has a definition of its own and is encoded.
  const ownMovement2 = tidyMei(
    mergeScoreDefinition(
      segmented,
      forkOf(segmented, (_, model) => {
        model.movementDefs = { 9: defOf([staff, staff, staff]) };
      }),
      "mdiv-2",
    ),
  );
  const encodedMovement2 = encoded(ownMovement2, "mdiv-2");
  const fork = forkOf(encodedMovement2, (_, model) => {
    model.scoreDef = defOf([staff, clarinet], "2s");
    model.defChanges = { 4: { keysig: "3f" } };
  });
  const merged = tidyMei(
    mergeScoreDefinition(encodedMovement2, fork, "section-1-1"),
  );
  assert.deepEqual(staffCounts(merged), [...Array(9).fill(2), 3, 3, 3]);
  const model = parseFacsimileMei(merged);
  assert.equal(model.scoreDef.keysig, "2s");
  assert.equal(model.scoreDef.staves[1].label, "Clarinet");
  // The change at 4 belongs to section 1-2's task and keeps having no values.
  assert.equal(model.defChanges, undefined);
  // A movement with its own definition, encoded, is untouched byte for
  // byte from its opening definition on.
  const fromMovement2 = (mei: string) =>
    mei.slice(mei.indexOf('<mdiv xml:id="mdiv-2"'));
  assert.equal(fromMovement2(merged), fromMovement2(encodedMovement2));
  const ids = [...merged.matchAll(/xml:id="([^"]*)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
});

test("a key change restates the key of a transposing staff", () => {
  const withClarinet = tidyMei(
    mergeScoreDefinition(
      segmented,
      forkOf(segmented, (_, model) => {
        model.scoreDef = defOf([staff, clarinet], "2s");
      }),
      "section-1-1",
    ),
  );
  const merged = tidyMei(
    mergeScoreDefinition(
      withClarinet,
      forkOf(withClarinet, (_, model) => {
        model.defChanges = { 4: { keysig: "3f" } };
      }),
      "section-1-2",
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
    /The submission changes the key or time signature at measure 5 of B; it is set in the score definition task\./,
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
        model.defChanges = { 4: { keysig: "4f" } };
      }),
      "section-1-2",
    ),
  );
  assert.match(again, /<staffDef xml:id="[^"]*" n="2" keysig="2f"\/>/);
});

test("a change of meter moves the signs of the following segments up to the next change of meter", () => {
  // Section 1-3 has a change at measure 7 and a sign at the end of measure 8.
  const marked = tidyMei(
    mergeSegmentation(
      corrected,
      forkOf(corrected, (zones) => {
        divide(zones);
        zones[7].defChange = true;
      }),
    ),
  );
  const base = tidyMei(
    mergeRepeats(
      marked,
      forkOf(marked, (zones) => {
        zones[7].signs = ["fine"];
      }),
      "section-1-3",
    ),
  );
  const tstamp = (mei: string) =>
    /<repeatMark xml:id="repeatMark-8-1" func="fine" staff="1" tstamp="(\d+)"/.exec(
      mei,
    )?.[1];
  const withChangeAt7 = (change: { keysig: string; meterCount?: string }) =>
    tidyMei(
      mergeScoreDefinition(
        base,
        forkOf(base, (_, model) => {
          model.defChanges = { 7: change };
        }),
        "section-1-3",
      ),
    );
  const threeFour = (mei: string) =>
    tidyMei(
      mergeScoreDefinition(
        mei,
        forkOf(mei, (_, model) => {
          model.defChanges = { ...model.defChanges, 4: { meterCount: "3" } };
        }),
        "section-1-2",
      ),
    );
  assert.equal(tstamp(base), "5");

  // A key-only change at 7: the sign follows the meter of 4.
  const keyOnly = withChangeAt7({ keysig: "1s" });
  assert.equal(tstamp(keyOnly), "5");
  const merged = threeFour(keyOnly);
  assert.equal(tstamp(merged), "4");
  assert.deepEqual(parseFacsimileMei(merged).defChanges, {
    4: { meterCount: "3" },
    7: { keysig: "1s" },
  });
  // Movement 2 lies outside the range.
  assert.equal(
    segmentContent(merged, "mdiv-2"),
    segmentContent(keyOnly, "mdiv-2"),
  );
  // Such a segment holding notation is refused.
  assert.throws(
    () => threeFour(encoded(keyOnly, "section-1-3")),
    /C already holds notation/,
  );

  // A change of meter at 7 ends the range: section 1-3 stays as it is.
  const meter = withChangeAt7({ keysig: "1s", meterCount: "2" });
  assert.equal(tstamp(meter), "3");
  const after = threeFour(meter);
  assert.equal(
    segmentContent(after, "section-1-3"),
    segmentContent(meter, "section-1-3"),
  );
  assert.doesNotThrow(() => threeFour(encoded(meter, "section-1-3")));
});

test("a score definition task is refused when a segment of its range holds notation", () => {
  const fork = forkOf(segmented, (_, model) => {
    model.defChanges = { 4: { keysig: "1s" } };
  });
  assert.throws(
    () =>
      mergeScoreDefinition(
        encoded(segmented, "section-1-3"),
        fork,
        "section-1-2",
      ),
    /C already holds notation, so the score definition task can no longer change it/,
  );
  // A segment outside the range may hold notation.
  assert.doesNotThrow(() =>
    mergeScoreDefinition(
      encoded(segmented, "section-1-1"),
      fork,
      "section-1-2",
    ),
  );
  assert.throws(
    () => mergeScoreDefinition(segmented, fork, "section-1-3"),
    BaseScoreError,
  );
});

test("a movement's definition is copied to the following movements without one of their own", () => {
  // Movements of three measures each; movement 4 has a definition of its
  // own and is encoded.
  const four = tidyMei(
    mergeSegmentation(
      corrected,
      forkOf(corrected, (zones) => {
        for (const i of [3, 6, 9]) zones[i].division = "mdiv";
      }),
    ),
  );
  const own4 = tidyMei(
    mergeScoreDefinition(
      four,
      forkOf(four, (_, model) => {
        model.movementDefs = { 9: defOf([staff, staff, staff]) };
      }),
      "mdiv-4",
    ),
  );
  const base = encoded(own4, "mdiv-4");
  const defineFirst = (mei: string) =>
    mergeScoreDefinition(
      mei,
      forkOf(mei, (_, model) => {
        model.scoreDef = defOf([staff, clarinet], "2s");
      }),
      "mdiv-1",
    );
  const merged = tidyMei(defineFirst(base));
  const model = parseFacsimileMei(merged);
  assert.deepEqual(Object.keys(model.movementDefs ?? {}), ["9"]);
  assert.deepEqual(staffCounts(merged), [...Array(9).fill(2), 3, 3, 3]);
  // Movements 2 and 3 open with a copy: the key and the clarinet, no ids
  // of staves.
  for (const k of [2, 3]) {
    const opening = new RegExp(
      `<scoreDef xml:id="scoreDef-${k}"[\\s\\S]*?</scoreDef>`,
    ).exec(merged)![0];
    assert.match(opening, /^<scoreDef xml:id="scoreDef-\d" keysig="2s">/);
    assert.match(opening, />Clarinet</);
  }
  // Movement 4, with its own definition, and everything after it are
  // untouched byte for byte.
  const fromMovement4 = (mei: string) =>
    mei.slice(mei.indexOf('<mdiv xml:id="mdiv-4"'));
  assert.equal(fromMovement4(merged), fromMovement4(base));
  // A movement that would take the copy and holds notation is refused.
  assert.throws(
    () => defineFirst(encoded(own4, "mdiv-3")),
    /^Error: Movement 3 already holds notation, so the score definition task can no longer change it\.$/,
  );
});

test("a failure of the rebuilt score is the campaign score's when its own rebuild fails too", () => {
  // The score's measure 5 has another xml:id than the builder gives it.
  const renamed = segmented.replace(
    'xml:id="measure-5"',
    'xml:id="measure-five"',
  );
  assert.throws(
    () => mergeRepeats(renamed, forkOf(renamed, repeatsOf), "section-1-2"),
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

test("submissions made from the same score give the same score in either order", () => {
  const repeatsA = (b: string, f: string) => mergeRepeats(b, f, "section-1-2");
  const repeatsB = (b: string, f: string) => mergeRepeats(b, f, "section-1-3");
  const repeatsM2 = (b: string, f: string) => mergeRepeats(b, f, "mdiv-2");
  const definitionA = (b: string, f: string) =>
    mergeScoreDefinition(b, f, "section-1-2");
  const definitionM1 = (b: string, f: string) =>
    mergeScoreDefinition(b, f, "section-1-1");
  const forkA = forkOf(segmented, repeatsOf);
  const forkB = forkOf(segmented, (zones) => {
    Object.assign(zones[6], { ending: "1", rptEnd: true });
    Object.assign(zones[7], { ending: "2", signs: ["daCapo"] });
  });
  const forkM2 = forkOf(segmented, (zones) => {
    Object.assign(zones[9], { rptStart: true });
    Object.assign(zones[11], { rptEnd: true, ending: "1" });
  });
  const forkDefA = forkOf(segmented, (_, model) => {
    model.defChanges = { 4: { meterCount: "3", meterUnit: "4" } };
  });
  const forkDefM1 = forkOf(segmented, (_, model) => {
    model.scoreDef = defOf([staff, clarinet, staff], "1s");
  });
  for (const [first, firstFork, second, secondFork, label] of [
    [repeatsA, forkA, repeatsB, forkB, "repeats of A and B"],
    [repeatsA, forkA, definitionA, forkDefA, "repeats and definition of A"],
    [definitionM1, forkDefM1, repeatsM2, forkM2, "movement 1 and repeats of 2"],
    [definitionM1, forkDefM1, repeatsA, forkA, "movement 1 and repeats of A"],
  ] as const) {
    const one = inOrder(segmented, first, firstFork, second, secondFork);
    const other = inOrder(segmented, second, secondFork, first, firstFork);
    assert.equal(one, other, label);
    // Each submission's marks are in the result.
    for (const [merge, fork] of [
      [first, firstFork],
      [second, secondFork],
    ] as const)
      assert.equal(
        tidyMei(merge(one, fork)),
        one,
        `${label}: ${merge === first ? "first" : "second"}`,
      );
    assert.notEqual(one, tidyMei(first(segmented, firstFork)), label);
    assert.notEqual(one, tidyMei(second(segmented, secondFork)), label);
  }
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

const FRAGMENT = "sources/score.mei";
const row = (task_id: string, locator: string, depends_on = ""): TaskRow => ({
  task_id,
  subtask_id: "",
  fragment: FRAGMENT,
  locator,
  allowlist: "",
  blocklist: "",
  depends_on,
});

test("assembleSubmission joins each kind of task by its locator", () => {
  const assemble = (locator: string, baseMei: string, forkMei: string) =>
    assembleSubmission({
      task: row("P0002", locator),
      tasks: [row("P0001", "measure-zones"), row("P0002", locator)],
      configYaml: null,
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
    assemble("repeats-section-1-2", segmented, repeatsFork),
    tidyMei(mergeRepeats(segmented, repeatsFork, "section-1-2")),
  );
  const definitionFork = forkOf(segmented, (_, model) => {
    model.movementDefs = { 9: defOf([staff, staff]) };
  });
  assert.equal(
    assemble("scoredef-mdiv-2", segmented, definitionFork),
    tidyMei(mergeScoreDefinition(segmented, definitionFork, "mdiv-2")),
  );
  // An encoding task of a segment takes that segment's content only.
  const noted = encoded(segmented, "mdiv-2");
  const fork = noted.replace('label="Allegro"', 'label="Presto"');
  const spliced = assemble("segment-mdiv-2", segmented, fork);
  assert.equal(spliced, tidyMei(spliceSegment(segmented, fork, "mdiv-2")));
  assert.match(spliced, /label="Allegro"/);
  assert.throws(
    () =>
      assemble(
        "segment-section-1-2",
        segmented,
        segmented.replace(
          '<scoreDef xml:id="scoredef-change-1"/>',
          '<scoreDef xml:id="scoredef-change-1" keysig="1s"/>',
        ),
      ),
    /changes the key or time signature at measure 5 of B/,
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
        configYaml: null,
        baseMei: segmented,
        forkMei: measures,
        contributions: [],
      }),
    /cannot change once the piece is divided into segments/,
  );
});

const TASK_HEADER =
  "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n";
const STATE_HEADER =
  "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n";
const PR = { number: 7, author: "42", authorLogin: "bob" };
const segmentTasks = parseTaskCsv(
  TASK_HEADER +
    `P0001,,${FRAGMENT},measure-zones,,,\n` +
    `P0001,S0001,${FRAGMENT},measure-zones,,,\n` +
    `P0002,,${FRAGMENT},segmentation,,,P0001\n` +
    `P0002,S0001,${FRAGMENT},segmentation,,,\n`,
);
const acceptedState = () =>
  parseStateCsv(
    STATE_HEADER +
      "P0001,,completed,9,2026-06-24T10:00:00Z,\n" +
      "P0001,S0001,completed,,,pass|8|2026-06-24T11:00:00Z\n" +
      "P0002,,validation_required,42,2026-06-25T10:00:00Z,\n" +
      "P0002,S0001,validation_required,,,\n",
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
      history: {
        timestamp: "2026-06-25T10:00:00Z",
        task_id: task.task_id,
        subtask_id: "",
        user_id: "42",
        action: "submit_encoding",
        outcome: "accepted",
        detail: "",
      },
    },
    held: [],
    pastHistory,
  });

test("an accepted segmentation plans the tasks of the piece's segments in the same commit", () => {
  const decision = accept(segmentTasks[2], segmentTasks, segmented);
  assert.equal(decision.ok, true);
  const files = decision.files!;
  assert.equal(files.find((f) => f.path === FRAGMENT)?.content, segmented);
  const tasks = parseTaskCsv(files.find((f) => f.path === TASK_PATH)!.content)
    .filter((t) => t.subtask_id === "")
    .map((t) => [t.task_id, t.locator, t.depends_on]);
  assert.deepEqual(tasks, [
    ["P0001", "measure-zones", ""],
    ["P0002", "segmentation", "P0001"],
    ["P0003", "repeats-section-1-1", "P0002"],
    ["P0004", "repeats-section-1-2", "P0002"],
    ["P0005", "repeats-section-1-3", "P0002"],
    ["P0006", "repeats-mdiv-2", "P0002"],
    ["P0007", "scoredef-section-1-1", "P0002"],
    ["P0008", "scoredef-section-1-2", "P0007"],
    ["P0009", "scoredef-mdiv-2", "P0008"],
    ["T0001", "segment-section-1-1", "P0003 P0007"],
    ["T0002", "segment-section-1-2", "P0004 P0008"],
    ["T0003", "segment-section-1-3", "P0005 P0008"],
    ["T0004", "segment-mdiv-2", "P0006 P0009"],
  ]);
  const state = parseStateCsv(
    files.find((f) => f.path === STATE_PATH)!.content,
  );
  assert.equal(state.rows.length, 26);
  assert.deepEqual(
    state.rows.find((r) => r.task_id === "T0004" && r.subtask_id === "")
      ?.status,
    "encoding_required",
  );
});

test("a segmentation whose plan is refused is rejected with the reason in words", () => {
  // The first segmentation planned a task for segment section-1-3, which a
  // volunteer has claimed; the new segmentation removes the segment.
  const planned = parseTaskCsv(
    TASK_HEADER +
      segmentTasks
        .map((t) =>
          [
            t.task_id,
            t.subtask_id,
            t.fragment,
            t.locator,
            "",
            "",
            t.depends_on,
          ].join(","),
        )
        .join("\n") +
      `\nT0003,,${FRAGMENT},segment-section-1-3,,,P0002\n` +
      `T0003,S0001,${FRAGMENT},segment-section-1-3,,,\n`,
  );
  const merged = tidyMei(
    mergeSegmentation(
      segmented,
      forkOf(segmented, (zones) => delete zones[6].division),
    ),
  );
  const decision = accept(planned[2], planned, merged, [
    {
      timestamp: "2026-06-25T09:00:00Z",
      task_id: "T0003",
      subtask_id: "",
      user_id: "7",
      action: "submit_encoding",
      outcome: "accepted",
      detail: "",
    },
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

test("an accepted measure correction of a piece without page tasks keeps the task table", () => {
  const decision = accept(segmentTasks[0], segmentTasks, corrected);
  assert.equal(decision.ok, true);
  assert.equal(
    decision.files!.some((f) => f.path === TASK_PATH),
    false,
  );
});

test("the tasks of a segment are named, joined and credited by their kind", () => {
  const kinds = [
    ["segmentation", "the segmentation", true, undefined],
    [
      "repeats-mdiv-2",
      "the repeats and endings of Movement 2",
      true,
      undefined,
    ],
    ["scoredef-mdiv-2", "the score definition of Movement 2", true, undefined],
    ["segment-section-2-1", "Movement 2 · Section 1", true, "mei-friend"],
    ["surface-3", "page surface-3", true, "mei-friend"],
    ["measure-zones", "the encoding", false, undefined],
    ["", "the encoding", false, "mei-friend"],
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
    for (const [tag] of mei.matchAll(/<scoreDef\b[^>]*>/g))
      if (/meter\.count|key\.sig/.test(tag))
        assert.match(tag, /optimize="true"/);
  };
  let score = tidyMei(mergeSegmentation(omr, forkOf(omr, divide)));
  empty(score);
  assert.equal(scoreSegments(score).ok, true);
  score = tidyMei(
    mergeRepeats(
      score,
      forkOf(score, (zones) => Object.assign(zones[2], { rptEnd: true })),
      "section-1-1",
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
      "section-1-1",
    ),
  );
  empty(score);
  assert.match(score, /Flute/);
  // The staves come from the layout correction.
  assert.throws(
    () =>
      mergeScoreDefinition(
        score,
        forkOf(score, (_, model) => {
          model.scoreDef = defOf([staff, staff]);
        }),
        "section-1-1",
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
      "section-1-1",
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
