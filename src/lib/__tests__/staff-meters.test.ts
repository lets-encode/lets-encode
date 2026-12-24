// Time signatures of single staves, such as 3/4 against 6/8: written into the
// score and read from it, kept through the merges of the setup tasks, taken from
// an uploaded encoding, and entered in the score definition's form.

import "./svelte-modules.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

import { alignEncoding } from "../encoding-merge.ts";
import {
  divideMeasure,
  divisionPoints,
  mergeMeasures,
} from "../encoding-measures.ts";
import {
  placedEncoding,
  proposedDefinition,
  sourcesOf,
  type EncodingMovement,
} from "../encoding-movements.ts";
import { proposalOf } from "../encoding-proposal.ts";
import { definitionStates } from "../encoding-structure.ts";
import {
  buildFacsimileMei,
  DEFAULT_SCORE_DEF,
  parseFacsimileMei,
  parseScoreDef,
  staffKeysig,
  statedTimes,
  type DefChangeModel,
  type FacsimileModel,
  type ScoreDefModel,
  type StaffModel,
  type TimeSignature,
  type ZoneModel,
} from "../mei-facsimile.ts";
import { tidyMei } from "../mei-format.ts";
import { scoreMeasures } from "../omr-timeline.ts";
import {
  mergeRepeats,
  mergeScoreDefinition,
  type UploadedEncoding,
} from "../segment-submission.ts";
import { staffTimeChoices, withoutStaves } from "../setup/score-def.ts";
import {
  appliedChange,
  changeValues,
  definitionStarts,
  keyMeterOf,
  proposedChanges,
  settledChange,
  withDefinitions,
  type KeyMeter,
} from "../setup/segment-definitions.ts";
import { meterText, ownTimesText, timesText } from "../setup/setup-text.ts";
import { stitchPage } from "../omr-stitch.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";
import type { EditPage } from "../zones/edit-pages.ts";
import type { GroupMarking } from "../setup/group-marking.svelte.ts";
import {
  loadMeiValidator,
  validateMei,
} from "../../../scripts/mei-validate.ts";
import { upload } from "./encoding-fixture.ts";

const { SetupModel } = await import("../setup/setup-model.svelte.ts");
const { StaffListEditor } = await import("../setup/staff-list.svelte.ts");
const { DefinitionStarts } =
  await import("../setup/definition-starts.svelte.ts");
const { flushSync } = await import("svelte");
const { proxy } = (await import(
  // @ts-expect-error Svelte's own entry point for the $state rune.
  "svelte/internal/client"
)) as { proxy: <T>(value: T) => T };
await loadMeiValidator();

const HEAD = buildPieceHead(
  { title: "Meters", composer: "" },
  emptySourceMetadata(),
);
const time = (text: string): TimeSignature => {
  const [meterCount, meterUnit] = text.split("/");
  return { meterCount, meterUnit, meterSym: "" };
};
const staff = (own: Partial<StaffModel> = {}): StaffModel => ({
  ...DEFAULT_SCORE_DEF.staves[0],
  ...own,
});
const defOf = (meter: string, staves: StaffModel[]): ScoreDefModel => ({
  ...DEFAULT_SCORE_DEF,
  ...time(meter),
  staves,
});
const clarinet = { transDiat: -1, transSemi: -2 };

/** A piece of `count` measures on one page. */
const pieceOf = (
  count: number,
  scoreDef: ScoreDefModel,
  changes: Record<number, DefChangeModel> = {},
  zones: Record<number, Partial<ZoneModel>> = {},
  movementDefs: Record<number, ScoreDefModel> = {},
): FacsimileModel => ({
  headXml: HEAD,
  scoreDef,
  movementDefs,
  defChanges: changes,
  pages: [
    {
      image: "img/01.jpg",
      width: 2000,
      height: 2800,
      zones: Array.from({ length: count }, (_, i) => ({
        box: { ulx: 150 * i, uly: 100, lrx: 150 * i + 140, lry: 400 },
        label: String(i + 1),
        pb: i === 0,
        sb: false,
        ...(changes[i] ? { defChange: true } : {}),
        ...zones[i],
      })),
    },
  ],
});
const build = (model: FacsimileModel) =>
  tidyMei(buildFacsimileMei(model, { withBreaks: true }));

/** Per measure of `mei`, the score's time signature with those of the staves
    that have another. */
const timesOf = (mei: string): string[] =>
  definitionStates(mei).map(({ def }) => timesText(keyMeterOf(def)));
const signsOf = (mei: string) =>
  [...mei.matchAll(/<(?:repeatMark|dir)\b[^>]* tstamp="([^"]+)"/g)].map((m) =>
    Number(m[1]),
  );

// --- The score ---------------------------------------------------------------

// Two movements: in the first staff 1 is in 6/8 against 3/4, staff 3 joins it at
// measure 3, the score changes at 5 and staff 2 goes back to it at 6; the second
// opens with others.
const polymetric = pieceOf(
  9,
  defOf("3/4", [
    staff({ meter: time("6/8") }),
    staff(clarinet),
    staff({ visible: false }),
  ]),
  {
    2: { staffMeters: { 3: time("6/8") } },
    4: { ...time("2/4"), meterSym: undefined, staffMeters: { 2: time("4/8") } },
    5: { keysig: "1s", staffMeters: { 2: time("2/4") } },
    8: { staffMeters: { 1: { ...time("4/4"), meterSym: "common" } } },
  },
  {
    1: { signs: ["daCapo"] },
    4: { signs: ["daCapo"] },
    6: { division: "mdiv" },
    7: { signs: ["daCapo"] },
    8: { signs: ["daCapo"] },
  },
  { 6: defOf("4/4", [staff({ meter: time("8/8") }), staff()]) },
);

test("time signatures of single staves are written and read back, in every movement", async () => {
  const mei = build(polymetric);
  const parsed = parseFacsimileMei(mei);
  assert.deepEqual(parsed.scoreDef.staves[0].meter, time("6/8"));
  assert.equal(parsed.scoreDef.staves[1].meter, undefined);
  assert.equal(parsed.scoreDef.meterCount, "3");
  assert.deepEqual(parsed.movementDefs?.[6].staves[0].meter, time("8/8"));
  assert.deepEqual(
    parsed.defChanges,
    JSON.parse(JSON.stringify(polymetric.defChanges)),
  );
  assert.equal(build(parsed), mei);
  assert.equal((await validateMei(mei)).error, "");
  assert.deepEqual(timesOf(mei), [
    "3/4, staff 1: 6/8",
    "3/4, staff 1: 6/8",
    "3/4, staves 1, 3: 6/8",
    "3/4, staves 1, 3: 6/8",
    "2/4, staff 2: 4/8",
    "2/4",
    "4/4, staff 1: 8/8",
    "4/4, staff 1: 8/8",
    "4/4, staff 1: common time",
  ]);
  // The transposing staff restates its key beside its time signature.
  assert.match(
    mei,
    /<staffDef [^>]*n="2" keysig="3s" meter.count="2" meter.unit="4"/,
  );
});

test("signs stand at the end of the measure by the first staff's own beats", () => {
  assert.deepEqual(signsOf(build(polymetric)), [7, 3, 9, 5]);
});

test("a score without such staves is written as before", () => {
  const mei = build(
    pieceOf(2, defOf("3/4", [staff(), staff({ meter: time("3/4") })])),
  );
  assert.doesNotMatch(mei, /<scoreDef[^>]*meter/);
  assert.equal(parseFacsimileMei(mei).scoreDef.staves[1].meter, undefined);
});

test("a score's time signature is the one it states, else the one most staves have", () => {
  const read = (score: string, ...staves: string[]) => {
    const attributes = (text: string) =>
      text &&
      ` meter.count="${text.split("/")[0]}" meter.unit="${text.split("/")[1]}"`;
    return timesText(
      keyMeterOf(
        parseScoreDef(
          `<scoreDef${attributes(score)}><staffGrp>${staves.map((text, i) => `<staffDef n="${i + 1}"${attributes(text)}/>`).join("")}</staffGrp></scoreDef>`,
        ),
      ),
    );
  };
  assert.equal(read("", "3/4", "6/8"), "3/4, staff 2: 6/8");
  assert.equal(read("", "6/8", "3/4", "3/4"), "3/4, staff 1: 6/8");
  assert.equal(read("3/4", "6/8", "6/8", ""), "3/4, staves 1–2: 6/8");
  // What all staves have is the score's, whatever that states.
  assert.equal(read("3/4", "6/8", "6/8"), "6/8");
  assert.equal(read("3/4", "6/8"), "6/8");
  assert.equal(
    timesText(
      keyMeterOf(
        parseScoreDef(
          `<scoreDef meter.count="4" meter.unit="4"><staffGrp><staffDef n="1" meter.sym="common"/><staffDef n="2" meter.sym="common"/></staffGrp></scoreDef>`,
        ),
      ),
    ),
    "common time",
  );
  assert.equal(read("", "", "3/4"), "3/4");
  assert.equal(read("", "", ""), "4/4");
});

test("hidden staves leave the others their time signatures", () => {
  const def = defOf("3/4", [staff(), staff({ meter: time("6/8") }), staff()]);
  assert.equal(ownTimesText(keyMeterOf(withoutStaves(def, [0]))), "1: 6/8");
  assert.equal(ownTimesText(keyMeterOf(withoutStaves(def, [1]))), "");
});

// --- Changes -----------------------------------------------------------------

test("a change of one staff, of all, and back to the score's", () => {
  const def = defOf("3/4", [staff(), staff({ meter: time("6/8") })]);
  const opening = keyMeterOf(def);
  const after = (...changes: DefChangeModel[]) =>
    changes.reduce<KeyMeter>(
      (state, change) =>
        appliedChange(state, settledChange(state, change, def.staves)),
      opening,
    );
  const text = (...changes: DefChangeModel[]) => timesText(after(...changes));
  // The score's change is that of every staff without its own there.
  assert.equal(text(time("2/4")), "2/4");
  assert.equal(
    text({ ...time("2/4"), staffMeters: { 2: time("4/8") } }),
    "2/4, staff 2: 4/8",
  );
  // A change of the key alone, or of another staff, leaves it as it was.
  assert.equal(text({ keysig: "1s" }), "3/4, staff 2: 6/8");
  const other = { staffMeters: { 1: time("6/8") } };
  assert.equal(text(other), "3/4, staves 1–2: 6/8");
  // Back to the score's, which the change states for the staff.
  const back = { staffMeters: { 2: time("3/4") } };
  assert.equal(text(back), "3/4");
  assert.deepEqual(changeValues(opening, after(back)), back);
  assert.deepEqual(changeValues(after(back), opening), {
    staffMeters: { 2: time("6/8") },
  });
  // What changes nothing, and a staff the movement does not have.
  assert.deepEqual(
    changeValues(opening, after({ staffMeters: { 2: time("6/8") } })),
    {},
  );
  assert.deepEqual(
    changeValues(opening, after({ staffMeters: { 3: time("6/8") } })),
    {},
  );
});

test("the merges of definitions and repeats give the same score in either order", async () => {
  const base = build({
    ...polymetric,
    scoreDef: DEFAULT_SCORE_DEF,
    movementDefs: {},
    defChanges: {},
    pages: polymetric.pages.map((page) => ({
      ...page,
      zones: page.zones.map(({ defChange: _, signs: __, ...zone }) => zone),
    })),
  });
  const fork = (edit: (model: FacsimileModel) => void) => {
    const model = parseFacsimileMei(base);
    edit(model);
    return buildFacsimileMei(model, { withBreaks: true });
  };
  const repeats = fork((model) =>
    model.pages[0].zones.forEach((zone, i) => {
      zone.signs = polymetric.pages[0].zones[i].signs;
    }),
  );
  const definitions = fork((model) => {
    model.scoreDef = polymetric.scoreDef;
    model.movementDefs = polymetric.movementDefs;
    model.defChanges = polymetric.defChanges;
    for (const i of Object.keys(polymetric.defChanges!))
      model.pages[0].zones[Number(i)].defChange = true;
  });
  const one = tidyMei(
    mergeRepeats(tidyMei(mergeScoreDefinition(base, definitions)), repeats),
  );
  const other = tidyMei(
    mergeScoreDefinition(tidyMei(mergeRepeats(base, repeats)), definitions),
  );
  assert.equal(one, other);
  assert.deepEqual(timesOf(one), timesOf(build(polymetric)));
  assert.deepEqual(signsOf(one), [7, 3, 9, 5]);
  assert.equal((await validateMei(one)).error, "");

  // A change that gives a staff the time signature it has is refused.
  const refused = fork((model) => {
    model.scoreDef = polymetric.scoreDef;
    model.defChanges = { 1: { staffMeters: { 1: time("6/8") } } };
    model.pages[0].zones[1].defChange = true;
  });
  assert.throws(
    () => mergeScoreDefinition(base, refused),
    /Measure 2: the key and time signature are the same as before it/,
  );
});

// --- An uploaded encoding ----------------------------------------------------

/** A definition for as many staves as `meters` names, "" for one without. */
const fileDef = (meters: string[], attributes = "", keys: string[] = []) =>
  `<scoreDef${attributes}><staffGrp>${meters
    .map((text, i) => {
      const [count, unit] = text.split("/");
      return (
        `<staffDef n="${i + 1}" lines="5" clef.shape="G" clef.line="2"` +
        (keys[i] ? ` keysig="${keys[i]}"` : "") +
        (text ? ` meter.count="${count}" meter.unit="${unit}"/>` : "/>")
      );
    })
    .join("")}</staffGrp></scoreDef>`;
const single = (n: number, attributes: string) =>
  `<staffDef n="${n}"${attributes}/>`;
const met = (text: string) =>
  ` meter.count="${text.split("/")[0]}" meter.unit="${text.split("/")[1]}"`;
/** Measure `m` of `staves` staves, each holding `eighths` eighth notes. */
const bar = (m: number, staves: number, eighths = 6, marks = "") =>
  `<measure xml:id="m${m}" n="${m}">${Array.from(
    { length: staves },
    (_, s) =>
      `<staff n="${s + 1}"><layer n="1">${Array.from(
        { length: eighths },
        (_, i) =>
          `<note xml:id="m${m}s${s + 1}n${i + 1}" pname="c" oct="5" dur="8"/>`,
      ).join("")}</layer></staff>`,
  ).join("")}${marks}</measure>`;

test("a value written for one of two staves is no change of the score", () => {
  const states = (staves: number, opening: string[], ...changes: string[]) => {
    const file = upload(
      bar(1, staves) +
        changes.map((change, i) => change + bar(i + 2, staves)).join(""),
      fileDef(opening),
    );
    return definitionStates(file).slice(1);
  };
  const times = (...args: Parameters<typeof states>) =>
    states(...args).map(({ def }) => timesText(keyMeterOf(def)));
  const keys = (...args: Parameters<typeof states>) =>
    states(...args).map(({ def }) =>
      [def.keysig, ...def.staves.map((s) => staffKeysig(def.keysig, s))].join(
        " ",
      ),
    );
  const two = ["3/4", "3/4"];
  const three = [...two, "3/4"];
  assert.deepEqual(times(2, two, single(2, met("6/8"))), ["3/4, staff 2: 6/8"]);
  assert.deepEqual(keys(2, two, single(2, ' keysig="2f"')), ["0 0 2f"]);
  assert.deepEqual(keys(2, two, single(1, ' keysig="2f"')), ["0 2f 0"]);
  // Both staves get it, or the second after the first.
  const both = (attributes: string) =>
    single(1, attributes) + single(2, attributes);
  assert.deepEqual(times(2, two, both(met("2/4"))), ["2/4"]);
  assert.deepEqual(keys(2, two, both(' keysig="2f"')), ["2f 2f 2f"]);
  assert.deepEqual(
    times(2, two, single(1, met("6/8")), single(2, met("6/8"))),
    ["3/4, staff 1: 6/8", "6/8"],
  );
  // Of more staves: one alone, two different ones, most of them.
  assert.deepEqual(times(3, three, single(3, met("6/8"))), [
    "3/4, staff 3: 6/8",
  ]);
  assert.deepEqual(times(3, three, both(met("6/8"))), ["6/8, staff 3: 3/4"]);
  // A staff left out keeps its own.
  assert.deepEqual(times(3, three, both(met("2/4"))), ["2/4, staff 3: 3/4"]);
  assert.deepEqual(
    times(2, ["3/4", "6/8"], fileDef(["2/4", "4/8"]), fileDef(["3/4", "6/8"])),
    ["2/4, staff 2: 4/8", "3/4, staff 2: 6/8"],
  );
  // A key alone changes no time signature, also where every staff has its own.
  const own = fileDef(["6/8", "6/8"], met("3/4"));
  const [keyed] = definitionStates(
    upload(bar(1, 2) + '<scoreDef keysig="1s"/>' + bar(2, 2), own),
  ).slice(1);
  assert.deepEqual(keyed.change, { keysig: "1s" });
  // The score's own is that of every staff; stated again by each, none changes.
  const [score, again] = states(
    2,
    ["6/8", "3/4"],
    `<scoreDef${met("2/4")}/>`,
    fileDef(["2/4", "2/4"]),
  );
  assert.deepEqual(score.change, { meterCount: "2", meterUnit: "4" });
  assert.deepEqual([score.metered, again.metered], [[], []]);
  assert.deepEqual(again.change, {});
});

/** Per measure of `mei`, the score's key and those its staves are written in. */
const keysOf = (mei: string): string[] =>
  definitionStates(mei).map(({ def }) =>
    [def.keysig, ...def.staves.map((s) => staffKeysig(def.keysig, s))].join(
      " ",
    ),
  );

test("a key of the score's ends those of single staves", () => {
  const key = (n: number, value: string) => single(n, ` keysig="${value}"`);
  const read = (...changes: string[]) =>
    keysOf(
      upload(
        bar(1, 2) + changes.map((c, i) => c + bar(i + 2, 2)).join(""),
        fileDef(["3/4", "3/4"]).replace(
          '<staffDef n="2"',
          '<staffDef n="2" trans.diat="-1" trans.semi="-2" keysig="2s"',
        ),
      ),
    ).slice(1);
  // Staff 2, a clarinet, gets the score's moved by its interval.
  assert.deepEqual(read(key(1, "2f"), '<scoreDef keysig="0"/>'), [
    "0 2f 2s",
    "0 0 2s",
  ]);
  assert.deepEqual(read(key(1, "2f"), '<scoreDef keysig="3s"/>'), [
    "0 2f 2s",
    "3s 3s 5s",
  ]);
  assert.deepEqual(read(key(2, "0"), '<scoreDef keysig="0"/>'), [
    "0 0 0",
    "0 0 2s",
  ]);
  // Each staff after the other, and both back.
  assert.deepEqual(
    read(key(1, "2f"), key(2, "0"), key(1, "0") + key(2, "2s")).map((k) =>
      k.split(" ").slice(1).join(" "),
    ),
    ["2f 2s", "2f 0", "0 2s"],
  );
});

test("the end of a staff's own key is proposed and reaches the score", () => {
  const file = (end: string) =>
    upload(
      bar(1, 2) +
        single(1, ' keysig="2f"') +
        bar(2, 2) +
        bar(3, 2) +
        end +
        bar(4, 2),
      fileDef(["3/4", "3/4"]),
    );
  const back = open(file('<scoreDef keysig="0"/>'), 4);
  assert.deepEqual(back.defs.changes[1].own, { staffKeys: { 1: "0" } });
  assert.deepEqual(keysOf(back.submit()), [
    "0 0 0",
    "0 2f 0",
    "0 2f 0",
    "0 0 0",
  ]);
  const other = open(file('<scoreDef keysig="3s"/>'), 4);
  assert.deepEqual(other.defs.changes[1].own, { keysig: "3s" });
  assert.deepEqual(keysOf(other.submit()).at(-1), "3s 3s 3s");
});

test("a score uploaded again is read as it was written, also where most staves change alone", () => {
  const mei = build(
    pieceOf(3, defOf("3/4", [staff(), staff(), staff()]), {
      1: { staffMeters: { 1: time("2/4"), 2: time("2/4") } },
      2: { staffKeys: { 1: "2f", 3: "2f" } },
    }),
  );
  assert.deepEqual(
    definitionStates(mei).map(({ def }) =>
      def.staves
        .map(
          (s) => `${meterText(s.meter ?? def)} ${staffKeysig(def.keysig, s)}`,
        )
        .join(", "),
    ),
    ["3/4 0, 3/4 0, 3/4 0", "2/4 0, 2/4 0, 3/4 0", "2/4 2f, 2/4 0, 3/4 2f"],
  );
});

test("a score definition after a movement's opening counts from its start", () => {
  const file = upload(bar(1, 2), fileDef(["3/4", "3/4"])).replace(
    "</mdiv>",
    () =>
      `</mdiv><mdiv><score>${fileDef(["3/4", "3/4"], "", ["1f", "1f"])}<section><scoreDef keysig="4f"/>${bar(2, 2)}</section></score></mdiv>`,
  );
  assert.equal(keysOf(file)[1].split(" ").slice(1).join(" "), "4f 4f");
});

/** The score definition's form for `file` over a score of its measures, and the
    score its submission makes. */
function open(file: string, count: number, signs = false) {
  const score = build(
    pieceOf(
      count,
      DEFAULT_SCORE_DEF,
      {},
      signs ? { 1: { signs: ["daCapo"] } } : {},
    ),
  );
  const { record } = alignEncoding({ current: score, upload: file, pins: [] });
  const model = parseFacsimileMei(score);
  const input = { model, imageUrls: [""], hasNotation: true };
  const form = new SetupModel({ canEdit: () => true, taskId: () => "T" });
  const pages = proxy(structuredClone(model.pages)) as unknown as EditPage[];
  const defs = new DefinitionStarts(form, {
    pages: () => pages,
  });
  const list = new StaffListEditor(
    form,
    { clearMark() {} } as unknown as GroupMarking,
    (from) => defs.restaff(from),
  );
  defs.load(input, null, { upload: file, record, staves: {} }, true);
  flushSync();
  const submit = (base = score) => {
    flushSync();
    const parsed = parseFacsimileMei(base);
    const found = definitionStarts(base, parsed.pages);
    assert.ok(!("error" in found));
    const { values } = defs;
    const defined = withDefinitions(parsed, found.movements, values);
    if ("error" in defined) throw new Error(defined.error);
    const encoding: UploadedEncoding = {
      upload: file,
      record,
      staves: Object.fromEntries(
        values.flatMap((v) =>
          v.kind === "movement"
            ? [[parsed.pages[0].zones[v.measure].id, sourcesOf(v.scoreDef)]]
            : [],
        ),
      ),
    };
    return tidyMei(
      mergeScoreDefinition(
        base,
        buildFacsimileMei(defined, { withBreaks: true }),
        encoding,
      ),
    );
  };
  return { score, record, form, defs, list, submit };
}

test("an encoding's time signatures of single staves are proposed and reach the score, in either order of the merges", async () => {
  const file = upload(
    bar(1, 2) +
      bar(2, 2) +
      fileDef(["2/4", "4/8"]) +
      bar(3, 2, 4) +
      single(2, met("2/4")) +
      bar(4, 2, 4) +
      fileDef(["3/4", "6/8"]) +
      bar(5, 2) +
      single(1, met("6/8")) +
      bar(6, 2),
    fileDef(["3/4", "6/8"]),
  );
  const { score, defs, submit } = open(file, 6);
  const expected = [
    "3/4, staff 2: 6/8",
    "3/4, staff 2: 6/8",
    "2/4, staff 2: 4/8",
    "2/4",
    "3/4, staff 2: 6/8",
    "6/8",
  ];
  assert.deepEqual(defs.problems, []);
  assert.deepEqual(
    defs.changes.map((c) => c.measure),
    [2, 3, 4, 5],
  );
  const mei = submit();
  assert.deepEqual(timesOf(mei), expected);
  assert.equal(mei.match(/<note\b/g)?.length, 2 * (4 * 6 + 2 * 4));
  assert.equal((await validateMei(mei)).error, "");

  const model = parseFacsimileMei(score);
  model.pages[0].zones[1].signs = ["daCapo"];
  model.pages[0].zones[5].signs = ["daCapo"];
  const repeats = buildFacsimileMei(model, { withBreaks: true });
  const after = tidyMei(mergeRepeats(mei, repeats));
  assert.deepEqual(signsOf(after), [4, 7]);
  const before = submit(tidyMei(mergeRepeats(score, repeats)));
  assert.deepEqual(timesOf(before), expected);
  assert.deepEqual(signsOf(before), [4, 7]);
});

test("staves taken out, moved and taken back keep their time signatures", () => {
  // Staff 3 of three in 6/8, alone in changing at measure 3.
  const file = upload(
    bar(1, 3) + bar(2, 3) + single(3, met("12/16")) + bar(3, 3) + bar(4, 3),
    fileDef(["3/4", "3/4", "6/8"]),
  );
  const { form, defs, list, submit } = open(file, 4);
  const third = { ...form.staves[2] };
  assert.deepEqual(defs.changes[0].own, {
    staffMeters: { 3: time("12/16") },
  });
  list.moveStaff(2, 0);
  flushSync();
  assert.deepEqual(defs.changes[0].own.staffMeters, { 1: time("12/16") });
  assert.deepEqual(timesOf(submit()), [
    "3/4, staff 1: 6/8",
    "3/4, staff 1: 6/8",
    "3/4, staff 1: 12/16",
    "3/4, staff 1: 12/16",
  ]);
  // Its change goes with it, and comes back with it.
  list.removeStaff(0);
  flushSync();
  assert.equal(defs.changes.length, 0);
  assert.equal(defs.unused.length, 0);
  assert.deepEqual(timesOf(submit()), Array(4).fill("3/4"));
  list.addStaff(third);
  flushSync();
  assert.deepEqual(defs.changes[0].own.staffMeters, { 3: time("12/16") });
});

test("a change back holds where the change before it is missing", () => {
  const file = upload(
    bar(1, 2) +
      `<scoreDef keysig="3s"${met("2/4")}/>` +
      bar(2, 2, 4) +
      `<scoreDef keysig="0"${met("3/4")}/>` +
      bar(3, 2),
    fileDef(["3/4", "6/8"]),
  );
  const taken = open(file, 3);
  taken.defs.remove(1);
  assert.deepEqual(taken.defs.problems, []);
  assert.deepEqual(timesOf(taken.submit()), [
    "3/4, staff 2: 6/8",
    "3/4, staff 2: 6/8",
    "3/4",
  ]);
  // The same for the key a staff got in between.
  const keyed = open(
    file.replace(bar(2, 2, 4), (m) => single(2, ' keysig="1f"') + m),
    3,
  );
  keyed.defs.fieldsAt(1).keysig = "0";
  flushSync();
  assert.deepEqual(keysOf(keyed.submit()), ["0 0 0", "0 0 1f", "0 0 0"]);

  // A measure of the encoding without a place in the score.
  const record = (matches: number[]) =>
    proposalOf({
      ...placedEncoding(file, taken.record),
      matches: matches.map((measure) => ({ measure, part: 0 })),
    });
  const staves = taken.form.staves.map((s) => ({ ...s }));
  const [[measure, change]] = proposedChanges(record([0, 2]), [
    { measure: 0, staves },
  ]);
  assert.equal(measure, 1);
  const before = keyMeterOf(taken.form.scoreDef);
  assert.equal(
    timesText(appliedChange(before, settledChange(before, change, staves))),
    "3/4",
  );
  // One that ends there leaves nothing to change.
  const gone = file.replace(/<scoreDef keysig="0"[^>]*>/, () =>
    fileDef(["3/4", "6/8"], ' keysig="0"'),
  );
  const proposal = proposalOf({
    ...placedEncoding(gone, taken.record),
    matches: [0, 2].map((measure) => ({ measure, part: 0 })),
  });
  assert.equal(proposedChanges(proposal, [{ measure: 0, staves }]).size, 0);
});

test("an empty staff's own time signature does not go into a movement in another", () => {
  const movement = (meter: string): EncodingMovement => {
    const def = defOf(meter, [staff({ label: "Viola" })]);
    return {
      from: 0,
      to: 1,
      def,
      staves: [{ n: 1, staff: def.staves[0], defined: true }],
    };
  };
  const before = {
    movement: movement("3/4"),
    def: defOf("3/4", [
      staff({ label: "Viola", source: 1 }),
      staff({ meter: time("6/8"), source: null }),
    ]),
  };
  const next = (meter: string) =>
    timesText(keyMeterOf(proposedDefinition(movement(meter), before)));
  assert.equal(next("4/4"), "4/4");
  assert.equal(next("3/4"), "3/4, staff 2: 6/8");
});

// --- The form ----------------------------------------------------------------

test("a single staff's time signature is the score's", () => {
  const { form, defs, list, submit } = open(
    upload(
      bar(1, 2) + single(2, met("12/16")) + bar(2, 2) + bar(3, 2),
      fileDef(["3/4", "6/8"]),
    ),
    3,
  );
  const taken = { ...form.staves[0] };
  list.removeStaff(0);
  flushSync();
  assert.deepEqual([form.meterCount, form.meterUnit], ["6", "8"]);
  assert.equal(timesText(statedTimes(form.scoreDef)), "6/8");
  assert.equal(defs.fieldsAt(1).meterCount, "12");
  assert.deepEqual(timesOf(submit()), ["6/8", "12/16", "12/16"]);
  // Staff 1 taken back has its own again.
  list.addStaff(taken, 0);
  flushSync();
  assert.equal(timesText(statedTimes(form.scoreDef)), "3/4, staff 2: 6/8");
  assert.equal(timesText(defs.inForceAt(1)), "3/4, staff 2: 12/16");
  list.removeStaff(0);
  flushSync();
  form.meterCount = "2";
  form.meterUnit = "4";
  defs.fieldsAt(1).meterCount = "3";
  defs.fieldsAt(1).meterUnit = "8";
  flushSync();
  assert.deepEqual(timesOf(submit()), ["2/4", "3/8", "3/8"]);
});

test("a staff set to the score's time signature stays with it", () => {
  const { defs } = open(
    upload(bar(1, 2) + bar(2, 2), fileDef(["3/4", "6/8"])),
    2,
  );
  defs.add(1);
  const fields = defs.fieldsAt(1);
  const now = () => {
    flushSync();
    return timesText(defs.inForceAt(1));
  };
  fields.setStaffTime(2, fields.scoreTime);
  fields.meterCount = "";
  fields.meterCount = "2";
  assert.equal(now(), "2/4");
  fields.meterType = "cut";
  assert.equal(now(), "cut time");
  fields.meterType = "numeric";
  fields.meterUnit = "4";
  fields.meterCount = "3";
  assert.equal(now(), "3/4");
  // Without that choice, the one before takes it back to its own.
  fields.setStaffTime(2, undefined);
  fields.meterCount = "2";
  assert.equal(now(), "2/4");
  fields.meterCount = "3";
  assert.equal(now(), "3/4, staff 2: 6/8");
  assert.match(defs.problems[0]?.text ?? "", /are the same as before/);
});

test("a change's fields give a staff its time signature, and give it back", () => {
  const { form, defs } = open(
    upload(bar(1, 2) + bar(2, 2) + bar(3, 2), fileDef(["3/4", "6/8"])),
    3,
  );
  assert.equal(ownTimesText(keyMeterOf(form.scoreDef)), "2: 6/8");
  defs.add(1);
  flushSync();
  const fields = defs.fieldsAt(1);
  assert.match(defs.problems[0]?.text ?? "", /are the same as before/);
  // It follows what it had, 6/8, and not the score's.
  assert.equal(meterText(fields.followedTime(2)), "6/8");
  fields.setStaffTime(2, fields.scoreTime);
  flushSync();
  assert.deepEqual(defs.problems, []);
  assert.equal(timesText(defs.inForceAt(2)), "3/4");
  assert.equal(timesText(keyMeterOf(defs.defAt(2)!)), "3/4");
  // With a change of the score's it follows that one.
  fields.setStaffTime(2, undefined);
  fields.meterCount = "2";
  flushSync();
  assert.equal(meterText(fields.followedTime(2)), "2/4");
  fields.setStaffTime(2, time("4/8"));
  flushSync();
  assert.equal(timesText(defs.inForceAt(2)), "2/4, staff 2: 4/8");
});

test("the time signatures offered begin with those as long as the score's", () => {
  const first = (text: string, count: number) =>
    staffTimeChoices(time(text)).slice(0, count).map(meterText);
  assert.deepEqual(first("3/4", 3), ["3/4", "6/8", "12/16"]);
  assert.deepEqual(first("4/4", 4), ["common time", "cut time", "2/2", "4/4"]);
  assert.deepEqual(first("7/8", 2), ["7/8", "14/16"]);
});

// --- Beats -------------------------------------------------------------------

test("a measure of an encoding is split and merged by the beats of each staff", () => {
  const marks =
    '<dynam xml:id="d1" staff="1" tstamp="2">p</dynam>' +
    '<dynam xml:id="d2" staff="2" tstamp="3">p</dynam>' +
    '<dynam xml:id="d3" staff="2" tstamp="2">p</dynam>' +
    '<hairpin xml:id="h1" staff="2" tstamp="1" tstamp2="0m+5"/>';
  const file = upload(
    bar(1, 2, 6, '<hairpin xml:id="h0" staff="2" tstamp="1" tstamp2="1m+4"/>') +
      bar(2, 2, 6, marks),
    fileDef(["3/4", "6/8"]),
  );
  assert.deepEqual(
    divisionPoints(file, "m2").map(({ beat }) => beat),
    [1.5, 2, 2.5, 3, 3.5],
  );
  const cut = divideMeasure(file, "m2", 2, "new");
  assert.ok("mei" in cut);
  const [, second, third] = cut.mei.match(/<measure[\s\S]*?<\/measure>/g)!;
  // A quarter is one beat of staff 1 and two of staff 2.
  assert.match(third, /xml:id="d1" staff="1" tstamp="1"/);
  assert.match(third, /xml:id="d2" staff="2" tstamp="1"/);
  assert.match(second, /xml:id="d3" staff="2" tstamp="2"/);
  assert.match(second, /xml:id="h1" staff="2" tstamp="1" tstamp2="1m\+3"/);
  assert.match(cut.mei, /xml:id="h0" staff="2" tstamp="1" tstamp2="2m\+2"/);
  const whole = mergeMeasures(cut.mei, "m2", "new");
  assert.ok("mei" in whole);
  for (const mark of [...marks.match(/<\w+ [^>]*>/g)!, 'tstamp2="1m+4"'])
    assert.ok(whole.mei.includes(mark), mark);
});

test("a measure whose staves are not equally long is neither split nor merged", () => {
  const file = upload(bar(1, 2) + bar(2, 2), fileDef(["2/4", "6/8"]));
  const reason = "its staves have time signatures of different lengths.";
  assert.deepEqual(divideMeasure(file, "m1", 2, "new"), {
    refused: `The measure cannot be split at beat 2: ${reason}`,
  });
  assert.deepEqual(
    divisionPoints(file, "m1").map(({ refused }) => refused),
    [`The measure cannot be split at beat 2: ${reason}`],
  );
  assert.deepEqual(mergeMeasures(file, "m1", "m2"), {
    refused: `The two measures cannot be merged: ${reason}`,
  });
});

test("a transcription is compared with each staff's own time signature", () => {
  const given = scoreMeasures({
    scoreDef: polymetric.scoreDef!,
    defChanges: polymetric.defChanges,
    pages: polymetric.pages,
  }).map(({ signatures }) => signatures);
  const beats = (m: number) =>
    given[m].times?.map((t) => `${t!.beats}/${t!.beatType}`);
  assert.deepEqual(beats(0), ["6/8", "3/4", "3/4"]);
  assert.deepEqual(beats(4), ["2/4", "4/8", "2/4"]);
  assert.equal(given[5].times, undefined);
  const xml = (text: string) =>
    `<score-partwise><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>${text.split("/")[0]}</beats><beat-type>${text.split("/")[1]}</beat-type></time></attributes></measure></part></score-partwise>`;
  const meters = (...read: (string | null)[]) => {
    const page = stitchPage(
      [read.map((text) => text && xml(text))],
      ["G2", "G2", "G2"],
      [[0, 1, 2]],
      [[given[2]]],
    );
    return {
      other: page.changes.filter((c) => c.kind === "meter").length,
      written: [...page.musicxml.matchAll(/<beats>(\d+)/g)].map((m) => m[1]),
    };
  };
  assert.deepEqual(meters("6/8", null, "6/8"), {
    other: 0,
    written: ["6", "3", "6"],
  });
  assert.equal(meters("2/4", "2/4", "2/4").other, 1);
});
