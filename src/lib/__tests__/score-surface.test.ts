// The rendered score as the score definition editor's surface: whom a sign is
// set for, changes that come and go, names that propose a clef and a second
// staff, and the way of the arrow keys.

import "./svelte-modules.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

import { alignEncoding } from "../encoding-merge.ts";
import {
  parseFacsimileMei,
  type ScoreDefModel,
  type StaffModel,
} from "../mei-facsimile.ts";
import { plainStaff } from "../setup/score-def.ts";
import { meterText } from "../setup/setup-text.ts";
import type { SetupEditor } from "../setup/setup-editor.svelte.ts";
import { encodedPiece } from "../unit-pages/encoded-piece.ts";
import { editPagesFrom } from "../zones/edit-pages.ts";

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

/** The surface of the first movement with `staves`, by hand, or with the staves
    of the uploaded encoding. */
function open(staves?: Partial<StaffModel>[], fixed = false) {
  const { score, upload } = encodedPiece(5);
  const { record } = alignEncoding({ current: score, upload, pins: [] });
  const model = parseFacsimileMei(score);
  if (staves)
    model.scoreDef.staves = staves.map((s) => ({ ...plainStaff(), ...s }));
  const input = { model, imageUrls: ["", ""], hasNotation: true };
  const form = new SetupModel({ canEdit: () => true, taskId: () => "T" });
  const staffList = new StaffListEditor(form);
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
      stavesFixed: () => fixed,
      columnAt: (_: number, def: ScoreDefModel) => ({ def, music: null }),
    });
  });
  defs.load(input, {
    movement: "mdiv-1",
    encoding: staves ? null : { upload, record, staves: {} },
    fresh: true,
  });
  flushSync();
  return { form, defs, surface, stop };
}

test("a key for all staves is the score's, read from the staff it is set on", () => {
  const { form, surface, stop } = open([
    { label: "Flauto" },
    { label: "Clarinetto in A", transDiat: -2, transSemi: -3 },
    { label: "Corno" },
  ]);
  form.staves[2].keysig = "0";
  surface.setKey(form.staves[1], 0, "0", "all");
  assert.equal(form.keysig, "3s");
  // The horn keeps its own.
  assert.equal(form.staves[2].keysig, "0");
  surface.setKey(form.staves[0], 0, "1f", "staves");
  assert.equal(form.keysig, "3s");
  assert.equal(form.staves[0].keysig, "1f");
  // The score's own is no longer one of its own.
  surface.setKey(form.staves[0], 0, "3s", "staves");
  assert.equal(form.staves[0].keysig, undefined);
  stop();
});

test("a sign opened on one of several staves is set for all of these", () => {
  const { form, surface, stop } = open([{}, {}, {}, { clefShape: "perc" }]);
  surface.select(1, 3);
  surface.openSign("key", 1, 0);
  assert.equal(
    surface.choice?.kind === "key" && surface.choice.scope,
    "staves",
  );
  surface.setKey(form.staves[1], 0, "2f", "staves");
  assert.deepEqual(
    form.staves.map((s) => s.keysig),
    [undefined, "2f", "2f", undefined],
  );
  surface.setTime(
    form.staves[1],
    0,
    { meterCount: "6", meterUnit: "8", meterSym: "" },
    "staves",
  );
  assert.deepEqual(
    form.staves.map((s) => s.meter?.meterCount),
    [undefined, "6", "6", "6"],
  );
  stop();
});

test("a change is made by its first value and goes with its last", () => {
  const { form, defs, surface, stop } = open([{}, {}]);
  const before = defs.inForceAt(1).keysig;
  surface.setKey(form.staves[0], 1, "4f", "all");
  assert.equal(defs.changeAt(1)?.after.keysig, "4f");
  assert.deepEqual(surface.measures, [0, 1]);
  surface.setKey(form.staves[0], 1, before, "all");
  assert.equal(defs.changeAt(1), null);
  // Its measure is still shown.
  assert.deepEqual(surface.measures, [0, 1]);
  surface.setTime(
    form.staves[1],
    1,
    { meterCount: "", meterUnit: "", meterSym: "cut" },
    "staves",
  );
  assert.equal(defs.changeAt(1)?.after.staffMeters?.[2].meterSym, "cut");
  assert.equal(defs.problems.length, 0);
  stop();
});

test("the heading leaves a staff the key it has of its own at a change", () => {
  const { form, defs, surface, stop } = open([{}, {}]);
  surface.setKey(form.staves[0], 1, "4f", "all");
  surface.setKey(form.staves[0], 1, "2s", "staves");
  surface.openHeading("key", 1);
  const { choice } = surface;
  assert.ok(choice?.kind === "key" && choice.staff === form.staves[1]);
  surface.setKey(choice.staff, 1, "3f", "all");
  assert.equal(defs.changeAt(1)?.after.keysig, "3f");
  assert.equal(defs.changeAt(1)?.after.staffKeys?.[1], "2s");
  stop();
});

test("the name of a staff just added proposes its clef until one is chosen", () => {
  const { form, surface, stop } = open([{ label: "Violino" }]);
  const clefs = () => form.staves.map((s) => `${s.clefShape}${s.clefLine}`);
  surface.addStaff(1);
  surface.typeName(form.staves[1], "Viola");
  assert.deepEqual(clefs(), ["G2", "C3"]);
  surface.typeName(form.staves[1], "Violoncello");
  assert.deepEqual(clefs(), ["G2", "F4"]);
  surface.setClef(form.staves[1], "C4");
  surface.typeName(form.staves[1], "Viola");
  assert.deepEqual(clefs(), ["G2", "C4"]);
  // A staff that has a name keeps its clef with another one.
  surface.open({ kind: "name", staff: form.staves[0] });
  surface.typeName(form.staves[0], "Basso");
  assert.deepEqual(clefs(), ["G2", "C4"]);
  stop();
});

test("a piano gets its second staff, and the next name is a new staff's", () => {
  const { form, surface, stop } = open([{}]);
  surface.open({ kind: "name", staff: form.staves[0] });
  surface.typeName(form.staves[0], "Klavier");
  surface.nextName(form.staves[0]);
  assert.deepEqual(
    form.staves.map((s) => s.clefShape),
    ["G", "F", "G"],
  );
  assert.deepEqual(
    form.groups.map(({ start, end, symbol }) => [start, end, symbol]),
    [[1, 2, "brace"]],
  );
  assert.equal(
    surface.choice?.kind === "name" && surface.indexOf(surface.choice.staff),
    2,
  );
  stop();
});

test("staves that come from the staff naming are neither added nor removed", () => {
  const { form, surface, stop } = open([{ label: "A" }, { label: "" }], true);
  surface.addStaff(1);
  surface.removeStaves([0]);
  assert.equal(form.staves.length, 2);
  surface.open({ kind: "name", staff: form.staves[1] });
  surface.typeName(form.staves[1], "Viola");
  assert.equal(form.staves[1].clefShape, "G");
  surface.nextName(form.staves[1]);
  assert.equal(surface.choice, null);
  stop();
});

test("what is removed is neither open nor selected", () => {
  const { form, surface, stop } = open([{}, {}, {}]);
  surface.join(0, 1, "bracket");
  assert.equal(surface.choice?.kind, "group");
  form.groups = [];
  flushSync();
  assert.equal(surface.choice, null);
  surface.select(1, 2);
  surface.removeStaves([1, 2]);
  flushSync();
  assert.deepEqual([form.staves.length, surface.selected.size], [1, 0]);
  surface.removeStaves([0]);
  assert.equal(form.staves.length, 1);
  stop();
});

test("the arrow keys go from sign to sign, over the group beside a staff", () => {
  const { form, surface, stop } = open([{}, {}, {}]);
  surface.join(1, 2, "brace");
  surface.close();
  surface.geometry = {
    staves: form.staves.map((_: StaffModel, staff: number) => ({
      staff,
      top: 0,
      bottom: 0,
      from: 0,
      to: 0,
    })),
    columns: [],
    clef: { left: 0, right: 0 },
    start: 0,
    width: 0,
    height: 0,
  };
  assert.equal(surface.next("name:0", 1, 0), "clef:0");
  assert.equal(surface.next("name:1", 1, 0), "group:2-3");
  assert.equal(surface.next("group:2-3", 1, 0), "clef:1");
  assert.equal(surface.next("clef:2", 0, 1), "clef:2");
  assert.equal(surface.next("clef:0", 1, 0), "key:0:0");
  assert.equal(surface.next("staff:0", -1, 0), "staff:0");
  stop();
});

const time = (text: string) => {
  const [meterCount, meterUnit] = text.split("/");
  return { meterCount, meterUnit, meterSym: "" };
};

test("a time signature for all staves leaves a staff its own", () => {
  const { form, defs, surface, stop } = open([{}, {}, {}]);
  surface.setTime(form.staves[1], 0, time("3/4"), "staves");
  surface.setTime(form.staves[0], 0, time("3/16"), "all");
  assert.equal(form.staves[1].meter?.meterUnit, "4");
  surface.setTime(form.staves[1], 1, time("2/4"), "staves");
  // 2/2 has the count of the one and the unit of neither.
  surface.setTime(form.staves[0], 1, time("2/2"), "all");
  assert.deepEqual(defs.changeAt(1)?.after.staffMeters?.[2], time("2/4"));
  assert.equal(defs.changeAt(1)?.after.meterUnit, "2");
  stop();
});

test("the only staff's time signature is the score's", () => {
  const { form, surface, stop } = open([{ meter: time("3/4") }]);
  surface.openSign("time", 0, 0);
  const { choice } = surface;
  assert.ok(choice?.kind === "time" && choice.scope === "all");
  surface.setTime(form.staves[0], 0, time("6/8"), choice.scope);
  assert.equal(form.scoreDef.meterCount, "6");
  stop();
});

test("a staff's own key from the opening is its own at a later change", () => {
  const { form, surface, stop } = open([{ keysig: "4s" }, {}]);
  surface.setKey(form.staves[1], 1, "2f", "all");
  const opened = () => {
    const { choice } = surface;
    assert.ok(choice?.kind === "key");
    return choice;
  };
  surface.openSign("key", 0, 1);
  assert.equal(opened().scope, "staves");
  surface.openHeading("key", 1);
  assert.equal(opened().staff, form.staves[1]);
  stop();
});

test("a key and a time signature for all staves reach the staff they are chosen on, whatever it has of its own", () => {
  const { form, defs, surface, stop } = open([
    { keysig: "2f", meter: time("6/8") },
    { keysig: "3f" },
    {},
  ]);
  const at = (measure: number) => defs.defAt(measure)!;
  const keys = (measure: number) =>
    at(measure).staves.map((s) => s.keysig ?? at(measure).keysig);
  surface.setKey(form.staves[0], 2, "4f", "all");
  assert.deepEqual(keys(2), ["4f", "3f", "4f"]);
  const times = (measure: number) =>
    at(measure).staves.map((s) => meterText(s.meter ?? at(measure)));
  surface.setTime(form.staves[0], 2, time("3/4"), "all");
  assert.deepEqual(times(2), ["3/4", "3/4", "3/4"]);
  // The score's own of before.
  surface.setKey(form.staves[0], 1, form.keysig, "all");
  assert.deepEqual(keys(1), [form.keysig, "3f", form.keysig]);
  surface.setTime(form.staves[0], 1, { ...form.time }, "all");
  assert.equal(times(1)[0], meterText(form.time));
  stop();
});

test("a time signature that cannot be read leaves the score in place, where it is set anew", () => {
  for (const [count, measure] of [
    ["3+2", 0],
    ["", 0],
    ["3+2", 2],
    ["0", 2],
  ] as const) {
    const { form, defs, surface, stop } = open([{}, {}]);
    const unread = { ...time("3/4"), meterCount: count };
    if (measure) {
      surface.setKey(form.staves[0], measure, "4f", "all");
      defs.fieldsAt(measure).setTime(unread);
    } else form.setTime(unread);
    flushSync();
    assert.ok(defs.problems.length);
    assert.deepEqual(surface.measures, measure ? [0, measure] : [0]);
    assert.ok(surface.mei, `${count} at ${measure}`);
    assert.equal(defs.defAt(measure)?.meterCount, count);
    surface.setTime(form.staves[0], measure, time("5/4"), "all");
    flushSync();
    assert.equal(defs.problems.length, 0);
    assert.equal(defs.defAt(measure)?.meterCount, "5");
    stop();
  }
});

test("hiding staves leaves those hidden before hidden", () => {
  const { form, surface, stop } = open([{}, {}, {}, {}, {}]);
  surface.hideStaves([2]);
  surface.hideStaves([1, 2, 3]);
  assert.deepEqual(form.hiddenStaves, [1, 2, 3]);
  stop();
});
