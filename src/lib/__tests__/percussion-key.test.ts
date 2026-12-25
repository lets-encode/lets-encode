// The key signature of percussion staves: none unless one is set for the staff,
// in the scores written, read, merged and rendered, in the proposals of an
// uploaded encoding and of a transcription, and in the editor's rendered score.

import "./svelte-modules.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

import { definitionStates } from "../encoding-structure.ts";
import { withClefsAt, withCommonKey } from "../encoding-movements.ts";
import type { ProposedMeasure } from "../encoding-proposal.ts";
import { definitionWithRead } from "../instrument-naming.ts";
import {
  buildFacsimileMei,
  parseFacsimileMei,
  parseScoreDef,
  staffKeysig,
  type DefChangeModel,
  type ParsedFacsimile,
  type ScoreDefModel,
  type StaffModel,
} from "../mei-facsimile.ts";
import { tidyMei } from "../mei-format.ts";
import {
  mergeRepeats,
  mergeScoreDefinition,
  type UploadedEncoding,
} from "../segment-submission.ts";
import { plainStaff } from "../setup/score-def.ts";
import {
  appliedChange,
  changeValues,
  definitionStarts,
  keyMeterOf,
  proposedChange,
  settledChange,
  withDefinition,
} from "../setup/segment-definitions.ts";
import type { SetupEditor } from "../setup/setup-editor.svelte.ts";
import { editPagesFrom } from "../zones/edit-pages.ts";
import { createToolkit } from "../verovio-toolkit.ts";
import { loadMeiValidator } from "../../../scripts/mei-validate.ts";
import { alignTo, upload } from "./encoding-fixture.ts";
import { liedModel, scoreOf } from "./score-fixture.ts";
import { assertValid } from "./segment-fixture.ts";

await loadMeiValidator();
const toolkit = await createToolkit();

const { SetupModel } = await import("../setup/setup-model.svelte.ts");
const { StaffListEditor } = await import("../setup/staff-list.svelte.ts");
const { DefinitionStarts } =
  await import("../setup/definition-starts.svelte.ts");
const { ScoreSurface } = await import("../setup/score-surface.svelte.ts");
const { flushSync } = await import("svelte");
const { effect_root, proxy } = (await import(
  // @ts-expect-error Svelte's own entry point for the $effect.root and $state runes.
  "svelte/internal/client"
)) as {
  effect_root: (run: () => void) => () => void;
  proxy: <T>(value: T) => T;
};
Object.assign(globalThis, {
  document: { activeElement: null },
  HTMLInputElement: class {},
});

const violin = { ...plainStaff(), label: "Violin" };
const timpani = {
  ...plainStaff(),
  label: "Timpani",
  clefShape: "F",
  clefLine: 4,
};
const drum: StaffModel = {
  ...plainStaff(),
  label: "Drum",
  clefShape: "perc",
  clefLine: 3,
};
const defOf = (staves: StaffModel[], keysig: string): ScoreDefModel => ({
  staves,
  groups: [],
  keysig,
  meterCount: "4",
  meterUnit: "4",
  meterSym: "",
});

/** A score of six measures with the definition `def` and `changes` by measure. */
function scoreWith(
  def: ScoreDefModel,
  changes: Record<number, DefChangeModel> = {},
): string {
  const model = { ...liedModel(6), scoreDef: def, defChanges: changes };
  for (const i of Object.keys(changes))
    model.pages[0].zones[Number(i)].defChange = true;
  return tidyMei(scoreOf(model));
}

/** The accidentals of the key signatures drawn at each measure of staff `n`. */
function drawn(mei: string, n: number, staves: number): number[] {
  toolkit.setOptions({ breaks: "none", header: "none", footer: "none" });
  assert.ok(toolkit.loadData(mei));
  return toolkit
    .renderToSVG(1)
    .split(/<g [^>]*class="staff/)
    .slice(1)
    .flatMap((staff, i) =>
      i % staves === n - 1
        ? [(staff.match(/class="keyAccid/g) ?? []).length]
        : [],
    );
}

test("a percussion staff has no key at the opening nor at a change, timpani have the score's", async () => {
  const mei = scoreWith(defOf([violin, timpani, drum], "2s"), {
    2: { keysig: "3f" },
    4: { keysig: "1s", meterCount: "3", meterUnit: "4" },
  });
  await assertValid(mei, "percussion");
  assert.deepEqual(drawn(mei, 1, 3), [2, 0, 3, 0, 1, 0]);
  assert.deepEqual(drawn(mei, 2, 3), [2, 0, 3, 0, 1, 0]);
  assert.deepEqual(drawn(mei, 3, 3), [0, 0, 0, 0, 0, 0]);
  const read = parseFacsimileMei(mei);
  assert.equal(read.scoreDef.staves[2].keysig, undefined);
  assert.deepEqual(read.defChanges, {
    2: { keysig: "3f" },
    4: { keysig: "1s", meterCount: "3", meterUnit: "4" },
  });
});

test("a key set for a percussion staff is written and read back, also the score's own, and holds through changes of the score's", async () => {
  for (const keysig of ["2s", "1f"]) {
    const mei = scoreWith(defOf([violin, { ...drum, keysig }], "2s"), {
      2: { keysig: "3f" },
      4: { keysig },
    });
    await assertValid(mei, keysig);
    const count = Number(keysig[0]);
    assert.equal(drawn(mei, 2, 2)[0], count);
    const read = parseFacsimileMei(mei);
    assert.equal(read.scoreDef.staves[1].keysig, keysig);
    assert.deepEqual(read.defChanges, { 2: { keysig: "3f" }, 4: { keysig } });
  }
});

test("a key a change sets for a percussion staff holds until it is set again, also as none", async () => {
  const staves = [violin, drum];
  const opening = keyMeterOf(defOf(staves, "2s"));
  const after = (before: typeof opening, change: DefChangeModel) =>
    appliedChange(before, settledChange(before, change, staves));
  const set = after(opening, { staffKeys: { 2: "2s" } });
  const score = after(set, { keysig: "3f" });
  const none = after(score, { keysig: "1s", staffKeys: { 2: "0" } });
  const last = after(none, { keysig: "4f" });
  assert.deepEqual(
    [set, score, none, last].map((s) => s.staffKeys?.[2]),
    ["2s", "2s", "0", "0"],
  );
  // A pitched staff's ends with the score's next key.
  const pitched = after(opening, { staffKeys: { 1: "1f" } });
  assert.equal(after(pitched, { keysig: "3f" }).staffKeys, undefined);

  // What is submitted reads back as the same keys.
  const states = [opening, set, score, none, last];
  const mei = scoreWith(
    defOf(staves, "2s"),
    Object.fromEntries(
      states.slice(1).map((s, i) => [i + 1, changeValues(states[i], s)]),
    ),
  );
  await assertValid(mei, "changes");
  let state = opening;
  const { defChanges } = parseFacsimileMei(mei);
  const keys = [1, 2, 3, 4].map((i) => {
    state = after(state, defChanges![i]);
    return [state.keysig, state.staffKeys?.[2]];
  });
  assert.deepEqual(keys, [
    ["2s", "2s"],
    ["3f", "2s"],
    ["1s", "0"],
    ["4f", "0"],
  ]);
  assert.deepEqual(drawn(mei, 2, 2).slice(0, 3), [0, 2, 2]);
  assert.equal(drawn(mei, 2, 2)[4], 0);
});

test("a score accepted before this rule reads without the key, and the changes in it do not count as notation", async () => {
  const mei = scoreWith(defOf([violin, drum], "2s"), { 2: { keysig: "3f" } });
  const old = mei
    .replace(/(clef\.shape="perc"[^>]*?) keysig="0"/, "$1")
    .replace(
      /(<scoreDef xml:id="scoredef-change-1" keysig="3f")>[\s\S]*?<\/scoreDef>/,
      "$1/>",
    );
  assert.notEqual(old, mei);
  assert.doesNotMatch(old, /keysig="0"/);
  assert.deepEqual(parseFacsimileMei(old), parseFacsimileMei(mei));
  // The repeats and endings and the definition can still be submitted.
  const model = parseFacsimileMei(old);
  model.pages[0].zones[3].rptEnd = true;
  const fork = buildFacsimileMei(model, { withBreaks: true });
  assert.match(mergeRepeats(old, fork), /right="rptend"/);
  const again = tidyMei(mergeScoreDefinition(old, fork, "mdiv-1"));
  assert.deepEqual(drawn(again, 2, 2), [0, 0, 0, 0, 0, 0]);
  // Notation in it is still found.
  const noted = old.replace(
    /<mRest\b[^>]*\/>/,
    '<note pname="c" oct="4" dur="1"/>',
  );
  assert.throws(() => mergeRepeats(noted, fork), /already holds notation/);
});

test("of an uploaded encoding only what it states for the percussion staff itself is its key", () => {
  const staves = (own: string) =>
    `<staffGrp><staffDef n="1" lines="5" clef.shape="G" clef.line="2"/><staffDef n="2" lines="5" clef.shape="perc"${own}/></staffGrp>`;
  const read = (own: string) =>
    parseScoreDef(`<scoreDef keysig="2s">${staves(own)}</scoreDef>`).staves[1];
  assert.equal(read("").keysig, undefined);
  assert.equal(read(' keysig="0"').keysig, undefined);
  assert.equal(read(' keysig="2s"').keysig, "2s");
  // Where each staff states its own, it takes no part in the score's.
  const common = withCommonKey(
    defOf(
      [
        { ...violin, keysig: "3f" },
        { ...timpani, keysig: "3f" },
        drum,
        { ...drum, keysig: "1s" },
      ],
      "0",
    ),
  );
  assert.equal(common.keysig, "3f");
  assert.deepEqual(
    common.staves.map((s) => s.keysig),
    [undefined, undefined, undefined, "1s"],
  );
  // The score's next key leaves the one stated.
  const bar = (n: number) =>
    `<measure n="${n}"><staff n="1"><layer/></staff><staff n="2"><layer/></staff></measure>`;
  const file = (own: string) =>
    upload(
      `${bar(1)}<scoreDef keysig="3f"/>${bar(2)}`,
      `<scoreDef keysig="2s">${staves(own)}</scoreDef>`,
    );
  const keys = (own: string) =>
    definitionStates(file(own)).map(({ def }) =>
      staffKeysig(def.keysig, def.staves[1]),
    );
  assert.deepEqual(keys(""), ["0", "0"]);
  assert.deepEqual(keys(' keysig="1f"'), ["1f", "1f"]);
});

test("an encoding's key is not proposed between a percussion staff and one with another clef", () => {
  const proposal = (encoded: StaffModel): ProposedMeasure[] => [
    { change: {}, scoreDef: defOf([violin, encoded], "2s") },
    { change: { keysig: "3f" }, scoreDef: defOf([violin, encoded], "3f") },
  ];
  const staves = (second: StaffModel) => [
    { ...violin, source: 1 },
    { ...second, source: 2 },
  ];
  for (const [encoded, chosen] of [
    [drum, drum],
    [timpani, drum],
    [drum, timpani],
    [
      { ...drum, keysig: "1s" },
      { ...drum, keysig: "1s" },
    ],
  ])
    assert.deepEqual(proposedChange(proposal(encoded), 1, staves(chosen), 0), {
      keysig: "3f",
    });
});

test("a transcription gives a percussion staff no key, and its reading does not count for the score's", () => {
  const xml = (sign: string, line: number, fifths: number) =>
    `<score-partwise><part id="P1"><measure><attributes><key><fifths>${fifths}</fifths></key><clef><sign>${sign}</sign><line>${line}</line></clef></attributes></measure></part></score-partwise>`;
  const read = (staves: StaffModel[]) =>
    definitionWithRead(
      defOf(staves, "0"),
      [xml("percussion", 3, 0), xml("G", 2, 3)],
      [],
      ["drum", "violin"],
    );
  const def = read([plainStaff(), plainStaff()]);
  assert.equal(def.keysig, "3s");
  assert.deepEqual(
    def.staves.map((s) => [s.clefShape, s.keysig]),
    [
      ["perc", undefined],
      ["G", undefined],
    ],
  );
  // One set in the movement before stays.
  assert.equal(
    read([{ ...drum, keysig: "2s" }, violin]).staves[0].keysig,
    "2s",
  );
});

test("a key set for a percussion staff holds where a later change of the score's says nothing of the staff", () => {
  const mei = scoreWith(defOf([violin, drum], "2s"), {
    1: { staffKeys: { 2: "1s" } },
    3: { keysig: "3f" },
  });
  assert.deepEqual(drawn(mei, 2, 2).slice(0, 4), [0, 1, 0, 1]);
  assert.deepEqual(parseFacsimileMei(mei).defChanges?.[3].staffKeys, {
    2: "1s",
  });
});

test("a staff without a key is drawn without one where the score's key changes, also a pitched one", () => {
  const clarinet = { ...violin, transDiat: -2, transSemi: -3 };
  const mei = scoreWith(
    defOf([violin, { ...timpani, keysig: "0" }, clarinet], "2s"),
    { 2: { keysig: "3s" } },
  );
  assert.deepEqual(drawn(mei, 2, 3), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(drawn(mei, 3, 3).slice(2), [0, 0, 0, 0]);
});

test("a score whose change gave a percussion staff the score's new key without stating it can still be submitted", () => {
  const mei = scoreWith(defOf([violin, { ...drum, keysig: "3f" }], "2s"), {
    2: { keysig: "3f" },
  });
  const old = mei.replace(
    /(<scoreDef xml:id="scoredef-change-1" keysig="3f")>[\s\S]*?<\/scoreDef>/,
    "$1/>",
  );
  assert.notEqual(old, mei);
  assert.doesNotThrow(() => mergeRepeats(old, old));
  // A definition added beside the marker is still found.
  const added = old.replace(
    '<measure xml:id="measure-5"',
    (tag) => `<staffDef n="1" keysig="4s"/>${tag}`,
  );
  assert.throws(() => mergeRepeats(added, old), /already holds notation/);
  assert.doesNotThrow(() => mergeScoreDefinition(old, old, "mdiv-1"));
});

/** Per measure of the uploaded encoding with the measures and definitions
    `body`, whose second staff has the clef `clef` and the attributes `own`: the
    key of that staff in the file, and in the score made with what it proposes. */
async function throughUpload(body: string, clef: string, own = "") {
  const count = body.match(/<measure/g)!.length;
  const file = upload(
    body,
    `<scoreDef keysig="2s" meter.count="4" meter.unit="4"><staffGrp><staffDef n="1" lines="5" clef.shape="G" clef.line="2"/><staffDef n="2" lines="5" clef.shape="${clef}" clef.line="3"${own}/></staffGrp></scoreDef>`,
  );
  const base = tidyMei(scoreOf(liedModel(count)));
  const { record } = alignTo(base, file);
  const session = open(parseFacsimileMei(base), {
    upload: file,
    record,
    staves: {},
  });
  const { defs } = session;
  const parsed = parseFacsimileMei(base);
  const found = definitionStarts(base, parsed.pages);
  assert.ok(!("error" in found));
  const defined = withDefinition(parsed, found.movements, 0, defs.values);
  if ("error" in defined) throw new Error(defined.error);
  const mei = tidyMei(
    mergeScoreDefinition(
      base,
      buildFacsimileMei(defined, { withBreaks: true }),
      "mdiv-1",
      { upload: file, record, staves: { "measure-1": [1, 2] } },
    ),
  );
  await assertValid(mei, "upload");
  const { form } = session;
  const row = Array.from({ length: count }, (_, i) => {
    const def = withClefsAt(defs.placed!, defs.movement!, i, defs.defAt(i)!);
    return staffKeysig(def.keysig, def.staves[1]);
  });
  const inForce = Array.from({ length: count }, (_, i) => session.keysAt(i)[1]);
  assert.deepEqual(row, inForce, "the row and the keys in force");
  assert.equal(form.staves.length, 2);
  session.stop();
  return { keys: inForce, drawn: drawn(mei, 2, 2) };
}
const bar = (n: number) =>
  `<measure n="${n}"><staff n="1"><layer n="1"><note pname="c" oct="4" dur="1"/></layer></staff><staff n="2"><layer n="1"><note pname="c" oct="4" dur="1"/></layer></staff></measure>`;

test("an encoding's end of a percussion staff's key at a change of the score's reaches the score", async () => {
  const { keys } = await throughUpload(
    `${bar(1)}<staffDef n="2" keysig="2f"/>${bar(2)}<scoreDef keysig="3s"><staffGrp><staffDef n="2" keysig="0"/></staffGrp></scoreDef>${bar(3)}${bar(4)}`,
    "perc",
  );
  assert.deepEqual(keys, ["0", "2f", "0", "0"]);
});

test("where an encoding changes the clef to or from percussion the key it has there is taken, in the editor as in the score", async () => {
  const change = (attributes: string) =>
    `${bar(1)}${bar(2)}<staffDef n="2" ${attributes}/>${bar(3)}${bar(4)}<scoreDef keysig="3f"/>${bar(5)}`;
  const from = await throughUpload(
    change('clef.shape="G" clef.line="2"'),
    "perc",
  );
  assert.deepEqual(from.keys, ["0", "0", "2s", "2s", "3f"]);
  assert.deepEqual(from.drawn, [0, 0, 2, 0, 3]);
  const stated = await throughUpload(
    change('clef.shape="G" clef.line="2" keysig="2s"'),
    "perc",
  );
  assert.deepEqual(stated.keys, ["0", "0", "2s", "2s", "3f"]);
  const to = await throughUpload(
    change('clef.shape="perc" clef.line="3"'),
    "G",
  );
  assert.deepEqual(to.keys, ["2s", "2s", "0", "0", "0"]);
  assert.equal(to.drawn[4], 0);
});

/** The rendered score of a piece with `staves` in the key of two sharps, or of
    the score `loaded`, by itself or with an uploaded encoding. */
function open(
  loaded: StaffModel[] | ParsedFacsimile,
  encoding: UploadedEncoding | null = null,
  fresh = true,
) {
  const model: ParsedFacsimile = Array.isArray(loaded)
    ? parseFacsimileMei(scoreWith(defOf(loaded, "2s")))
    : loaded;
  const input = { model, imageUrls: [""], hasNotation: true };
  const form = new SetupModel({ canEdit: () => true, taskId: () => "T" });
  const staffList = new StaffListEditor(form, (from) => defs.restaff(from));
  const pages = proxy(editPagesFrom({ ...input, regions: [] }));
  const defs = new DefinitionStarts(form, { pages: () => pages });
  const editor = {
    model: form,
    staffList,
    preview: { sheetEl: null, previewSvg: "", previewSize: null },
  } as unknown as SetupEditor;
  let surface!: InstanceType<typeof ScoreSurface>;
  const stop = effect_root(() => {
    surface = new ScoreSurface(editor, () => defs, {
      headXml: () => model.headXml,
      canEdit: () => true,
      stavesFixed: () => false,
      columnAt: (_: number, def: ScoreDefModel) => ({ def, music: null }),
      selectedMeasure: () => null,
      pageMeasures: () => [0, 6],
      names: () => true,
    });
  });
  defs.load(input, { movement: "mdiv-1", encoding, fresh });
  flushSync();
  const keysAt = (measure: number) => {
    flushSync();
    const def = defs.defAt(measure)!;
    return def.staves.map((s) => staffKeysig(def.keysig, s));
  };
  const setKey = (
    i: number,
    measure: number,
    key: string,
    scope: "all" | "staves",
  ) => {
    surface.setKey(form.staves[i], measure, key, scope);
    flushSync();
  };
  return { form, defs, staffList, surface, keysAt, setKey, stop };
}

test("a key chosen on a percussion staff is that staff's, all staves leave it, and none takes it away", () => {
  const { form, defs, surface, keysAt, setKey, stop } = open([
    violin,
    timpani,
    drum,
    { ...drum, label: "Glockenspiel" },
  ]);
  assert.deepEqual(keysAt(0), ["2s", "2s", "0", "0"]);
  surface.openSign("key", 3, 0);
  assert.ok(surface.choice?.kind === "key");
  assert.equal(surface.choice.scope, "staves");
  // The score's own key too.
  setKey(3, 0, "2s", "staves");
  assert.deepEqual(keysAt(0), ["2s", "2s", "0", "2s"]);
  setKey(0, 0, "1f", "all");
  assert.deepEqual(keysAt(0), ["1f", "1f", "0", "2s"]);
  setKey(1, 0, "0", "staves");
  assert.deepEqual(keysAt(0), ["1f", "0", "0", "2s"]);

  // At a change.
  setKey(0, 3, "3s", "all");
  assert.deepEqual(keysAt(3), ["3s", "0", "0", "2s"]);
  setKey(2, 2, "4f", "staves");
  assert.deepEqual(keysAt(2), ["1f", "0", "4f", "2s"]);
  assert.deepEqual(keysAt(3), ["3s", "0", "4f", "2s"]);
  setKey(2, 3, "0", "staves");
  assert.deepEqual(keysAt(3), ["3s", "0", "0", "2s"]);
  setKey(3, 0, "0", "staves");
  assert.equal(form.staves[3].keysig, undefined);
  assert.deepEqual(keysAt(3), ["3s", "0", "0", "0"]);
  setKey(2, 2, "0", "staves");
  assert.equal(defs.changeAt(2), null);
  stop();
});

test("a key set at a change can be changed and taken away after a reload too, with the later changes of the score's key", () => {
  const first = open([violin, drum]);
  first.setKey(1, 1, "4f", "staves");
  first.setKey(0, 3, "3s", "all");
  first.setKey(0, 4, "1f", "all");
  assert.ok(first.surface.hasOwn("key", first.form.staves[1], 3));
  const saved = parseFacsimileMei(scoreWith(defOf([violin, drum], "2s")));
  const found = definitionStarts(scoreOf(saved), saved.pages);
  assert.ok(!("error" in found));
  const draft = withDefinition(saved, found.movements, 0, first.defs.values);
  assert.ok(!("error" in draft));
  first.stop();
  for (const key of ["2f", "0"]) {
    const { defs, surface, form, keysAt, setKey, stop } = open(
      parseFacsimileMei(buildFacsimileMei(draft, { withBreaks: true })),
      null,
      false,
    );
    assert.deepEqual(keysAt(4), ["1f", "4f"]);
    assert.ok(surface.hasOwn("key", form.staves[1], 4));
    setKey(1, 1, key, "staves");
    assert.deepEqual(
      [1, 3, 4].map((m) => keysAt(m)[1]),
      [key, key, key],
    );
    assert.equal(defs.problems.length, 0);
    stop();
  }
});

test("a clef changed to percussion takes the keys of the changes too, one changed from it keeps those set", () => {
  const { form, surface, defs, keysAt, setKey, stop } = open([violin, timpani]);
  setKey(1, 2, "1f", "staves");
  setKey(0, 4, "3s", "all");
  surface.setClef(form.staves[1], "perc");
  assert.deepEqual([keysAt(2)[1], keysAt(4)[1]], ["0", "0"]);
  assert.equal(defs.changeAt(2), null);
  setKey(1, 1, "4f", "staves");
  setKey(1, 4, "0", "staves");
  surface.setClef(form.staves[1], "F4");
  assert.deepEqual([keysAt(1)[1], keysAt(4)[1]], ["4f", "3s"]);
  stop();
});

test("the end of a key a percussion staff holds stays when its clef is changed to a pitched one", () => {
  const { form, surface, keysAt, setKey, stop } = open([violin, drum]);
  setKey(1, 2, "4f", "staves");
  setKey(1, 4, "0", "staves");
  assert.deepEqual([keysAt(2)[1], keysAt(4)[1]], ["4f", "0"]);
  surface.setClef(form.staves[1], "F4");
  // From there it has the score's, as a staff with this clef has.
  assert.deepEqual([keysAt(3)[1], keysAt(4)[1]], ["4f", keysAt(4)[0]]);
  stop();
});

test("the heading gives a percussion staff no key where every other staff has its own", () => {
  const { surface, keysAt, setKey, form, defs, stop } = open([
    { ...drum, keysig: "0" },
    { ...violin, keysig: "1s" },
    { ...timpani, keysig: "1f" },
  ]);
  surface.openHeading("key", 2);
  assert.ok(surface.choice?.kind === "key");
  setKey(form.staves.indexOf(surface.choice.staff), 2, "4f", "all");
  assert.deepEqual(keysAt(2), ["0", "1s", "1f"]);
  assert.equal(defs.changeAt(2)?.after.staffKeys?.[1], undefined);
  stop();
});

test("a key a change gives a staff with its own from the opening is written and read back through the score's next", async () => {
  const staves = [{ ...violin, keysig: "2f" }, timpani];
  for (const last of [
    { keysig: "1s" },
    { keysig: "1s", staffKeys: { 1: "2f" } },
  ]) {
    const mei = scoreWith(defOf(staves, "2s"), {
      1: { keysig: "4f", staffKeys: { 1: "4f" } },
      3: last,
    });
    await assertValid(mei, "own key");
    const key = last.staffKeys?.[1] ?? "4f";
    assert.equal(drawn(mei, 1, 2)[3], Number(key[0]));
    let state = keyMeterOf(defOf(staves, "2s"));
    const { defChanges, scoreDef } = parseFacsimileMei(mei);
    for (const i of [1, 3])
      state = appliedChange(
        state,
        settledChange(state, defChanges![i], scoreDef.staves),
      );
    assert.equal(state.staffKeys?.[1], key);
  }
});

test("percussion chosen again on a percussion staff leaves its key", () => {
  const { form, surface, keysAt, setKey, stop } = open([violin, drum]);
  setKey(1, 0, "1f", "staves");
  setKey(1, 2, "3s", "staves");
  surface.setClef(form.staves[1], "perc");
  assert.deepEqual([keysAt(0)[1], keysAt(2)[1]], ["1f", "3s"]);
  surface.select(0, 1);
  surface.setClef(form.staves[0], "perc");
  assert.deepEqual(keysAt(0), ["0", "1f"]);
  assert.deepEqual(keysAt(2), ["0", "3s"]);
  stop();
});

test("a tablature staff has none of the keys set for it with another clef", () => {
  for (const staff of [drum, timpani]) {
    const { form, surface, defs, setKey, stop } = open([violin, staff]);
    setKey(1, 2, "4f", "staves");
    setKey(0, 3, "1s", "all");
    setKey(1, 3, "0", "staves");
    surface.setClef(form.staves[1], "TAB");
    flushSync();
    assert.equal(defs.changeAt(2), null);
    assert.deepEqual(defs.changeAt(3)?.own, { keysig: "1s" });
    stop();
  }
});

test("a name that sets the percussion clef takes the keys of the changes away", () => {
  const { form, surface, defs, setKey, stop } = open([violin, plainStaff()]);
  setKey(1, 2, "4f", "staves");
  surface.open({ kind: "name", staff: form.staves[1] });
  surface.typeName(form.staves[1], "Trommel");
  flushSync();
  assert.equal(form.staves[1].clefShape, "perc");
  assert.equal(defs.changeAt(2), null);
  stop();
});

test("a staff taken back from an encoding has the key its change of clef gives it", () => {
  for (const [opens, turns, keys] of [
    ["G", 'clef.shape="perc"', ["2s", "0", "0"]],
    ["perc", 'clef.shape="G" clef.line="2"', ["0", "2s", "2s"]],
  ] as const) {
    const file = upload(
      `${bar(1)}<staffDef n="2" ${turns}/>${bar(2)}${bar(3)}`,
      `<scoreDef keysig="2s" meter.count="4" meter.unit="4"><staffGrp><staffDef n="1" lines="5" clef.shape="G" clef.line="2"/><staffDef n="2" lines="5" clef.shape="${opens}" clef.line="2"/></staffGrp></scoreDef>`,
    );
    const base = tidyMei(scoreOf(liedModel(3)));
    const { record } = alignTo(base, file);
    const { form, staffList, keysAt, stop } = open(parseFacsimileMei(base), {
      upload: file,
      record,
      staves: {},
    });
    const staffKeys = () => [0, 1, 2].map((m) => keysAt(m)[1]);
    assert.deepEqual(staffKeys(), keys);
    const taken = { ...form.staves[1] };
    staffList.removeStaff(1);
    flushSync();
    assert.deepEqual(
      [0, 1, 2].map((m) => keysAt(m)),
      [["2s"], ["2s"], ["2s"]],
    );
    staffList.addStaff(taken, 1);
    assert.deepEqual(staffKeys(), keys);
    stop();
  }
});

test("a key for several staves reaches those of the kind it is chosen on", () => {
  const { surface, keysAt, setKey, stop } = open([violin, drum, violin, drum]);
  surface.select(0, 3);
  setKey(0, 0, "1f", "staves");
  assert.deepEqual(keysAt(0), ["1f", "0", "1f", "0"]);
  setKey(1, 0, "3s", "staves");
  assert.deepEqual(keysAt(0), ["1f", "3s", "1f", "3s"]);
  stop();
});

test("a clef changed to percussion takes the key away, one changed from it follows the score again", () => {
  const { form, keysAt, setKey, stop } = open([violin, timpani, drum]);
  form.setClef(form.staves[1], "perc");
  assert.deepEqual(keysAt(0), ["2s", "0", "0"]);
  form.setClef(form.staves[1], "F4");
  assert.deepEqual(keysAt(0), ["2s", "2s", "0"]);
  // A key set for the staff stays its own, unless it is the score's.
  setKey(2, 0, "1f", "staves");
  form.setClef(form.staves[2], "G2");
  assert.deepEqual(keysAt(0), ["2s", "2s", "1f"]);
  form.setClef(form.staves[2], "perc");
  setKey(2, 0, "2s", "staves");
  form.setClef(form.staves[2], "G2");
  assert.equal(form.staves[2].keysig, undefined);
  stop();
});
