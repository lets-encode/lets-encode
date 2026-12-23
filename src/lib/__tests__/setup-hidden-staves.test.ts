// Staves hidden in the score definition editor's preview: only the preview
// leaves them out, and a staff keeps its state when the staves change.

import "./svelte-modules.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

import { alignEncoding } from "../encoding-merge.ts";
import { parseFacsimileMei, type ScoreDefModel } from "../mei-facsimile.ts";
import { newGroup, plainStaff, withoutStaves } from "../setup/score-def.ts";
import { encodedPiece } from "../unit-pages/encoded-piece.ts";
import type { EditPage } from "../zones/edit-pages.ts";
import type { GroupMarking } from "../setup/group-marking.svelte.ts";

const { SetupModel } = await import("../setup/setup-model.svelte.ts");
const { StaffListEditor } = await import("../setup/staff-list.svelte.ts");
const { DefinitionStarts } =
  await import("../setup/definition-starts.svelte.ts");
const { EncodingStaves } = await import("../setup/encoding-staves.svelte.ts");
const { flushSync } = await import("svelte");
const { effect_root } = (await import(
  // @ts-expect-error Svelte's own entry point for the $effect.root rune.
  "svelte/internal/client"
)) as { effect_root: (run: () => void) => () => void };

/** The form of the first movement, five staves with an uploaded encoding. */
function open() {
  const { score, upload } = encodedPiece(5);
  const { record } = alignEncoding({ current: score, upload, pins: [] });
  const model = parseFacsimileMei(score);
  const input = { model, imageUrls: ["", ""], hasNotation: true };
  const form = new SetupModel({ canEdit: () => true, taskId: () => "T" });
  const marking = { clearMark() {} } as unknown as GroupMarking;
  const list = new StaffListEditor(form, marking);
  const defs = new DefinitionStarts(form, {
    pages: () => model.pages as unknown as EditPage[],
    commit() {},
  });
  let encoding!: InstanceType<typeof EncodingStaves>;
  const stop = effect_root(() => {
    encoding = new EncodingStaves(form, defs, list, {
      data: () => input,
      preview: () => ({ pickedStaff: null }),
      unnamed: () => false,
    });
  });
  defs.load(input, null, { upload, record, staves: {} }, true);
  flushSync();
  const hidden = () =>
    form.hiddenStaves.map((i: number) => form.staves[i].label);
  return { form, list, defs, encoding, hidden, stop };
}

test("hiding staves changes nothing that is submitted or counted", () => {
  const { form, defs, encoding, stop } = open();
  form.groups = [
    newGroup(1, 3, "bracket", form.staves),
    newGroup(2, 3, "brace", form.staves),
  ];
  flushSync();
  const state = () =>
    JSON.stringify([
      defs.values,
      defs.draftValues,
      form.groups,
      encoding.changes,
      encoding.unused,
      encoding.empty,
      encoding.sourceText(form.staves[3]),
      defs.problem,
    ]);
  const before = state();
  const music = encoding.music!;
  form.toggleStaff(1);
  form.toggleStaff(4);
  flushSync();
  assert.equal(state(), before);
  assert.notEqual(encoding.music, music);
  assert.equal(encoding.music!.match(/<staffDef/g)!.length, 3);
  assert.equal(encoding.music!.match(/<staff\b/g)!.length, 3);
  form.showAllStaves();
  assert.equal(encoding.music, music);
  stop();
});

test("a hidden staff stays the hidden one when staves move, go or come", () => {
  const { form, list, encoding, hidden, stop } = open();
  form.toggleStaff(1);
  assert.deepEqual(hidden(), ["Viola"]);
  list.moveStaff(1, 3);
  assert.deepEqual(hidden(), ["Viola"]);
  assert.deepEqual(form.hiddenStaves, [3]);
  list.removeStaff(0);
  assert.deepEqual(hidden(), ["Viola"]);
  list.removeStaff(2);
  assert.deepEqual(hidden(), [], "removed, it hides no other staff");
  encoding.use(2);
  assert.ok(form.staves.some(({ label }) => label === "Viola"));
  assert.deepEqual(hidden(), [], "a staff taken back is shown");
  list.addStaff();
  assert.deepEqual(hidden(), []);
  stop();
});

test("another movement in the form has no hidden staves", () => {
  const { form, defs, stop } = open();
  form.toggleStaff(0);
  defs.openMovement(3);
  assert.equal(form.staves.length, 7);
  assert.deepEqual(form.hiddenStaves, []);
  defs.openMovement(0);
  assert.deepEqual(form.hiddenStaves, []);
  stop();
});

test("one staff is always shown", () => {
  const { form, list, stop } = open();
  form.staves.forEach((_, i) => form.toggleStaff(i));
  assert.deepEqual(form.hiddenStaves, [0, 1, 2, 3]);
  list.removeStaff(4);
  assert.deepEqual(form.hiddenStaves, []);
  stop();
});

test("a definition without some staves keeps its groups over those left", () => {
  const staves = ["a", "b", "c", "d", "e"].map((label) => ({
    ...plainStaff(),
    label,
  }));
  const def: ScoreDefModel = {
    staves,
    groups: [
      newGroup(1, 4, "bracket", staves),
      newGroup(2, 3, "brace", staves),
    ],
    keysig: "0",
    meterCount: "4",
    meterUnit: "4",
    meterSym: "",
  };
  const before = JSON.stringify(def);
  const spans = (hidden: number[]) => {
    const { staves, groups } = withoutStaves(def, hidden);
    return [
      staves.map(({ label }) => label).join(""),
      ...groups.map(({ start, end }) => `${start}-${end}`),
    ];
  };
  assert.deepEqual(spans([]), ["abcde", "1-4", "2-3"]);
  assert.deepEqual(spans([0]), ["bcde", "1-3", "1-2"]);
  assert.deepEqual(spans([1, 4]), ["acd", "1-3"]);
  assert.deepEqual(spans([4, 0]), ["bcd", "1-3", "1-2"]);
  assert.equal(JSON.stringify(def), before);
});
