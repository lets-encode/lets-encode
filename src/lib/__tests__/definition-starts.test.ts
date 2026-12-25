// What a later movement's score definition opens with (DefinitionStarts.load):
// from nothing, with the transcription of a piece prepared by OMR, with an
// uploaded encoding, and from work already entered.

import "./svelte-modules.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

import { alignEncoding } from "../encoding-merge.ts";
import type { ProposedMeasure } from "../encoding-proposal.ts";
import {
  parseFacsimileMei,
  type ParsedFacsimile,
  type ScoreDefModel,
} from "../mei-facsimile.ts";
import type { DefinitionSource } from "../setup/definition-starts.svelte.ts";
import { plainStaff } from "../setup/score-def.ts";
import { encodedPiece } from "../unit-pages/encoded-piece.ts";
import type { EditPage } from "../zones/edit-pages.ts";

const { SetupModel } = await import("../setup/setup-model.svelte.ts");
const { DefinitionStarts } =
  await import("../setup/definition-starts.svelte.ts");
const { flushSync } = await import("svelte");
const { proxy } = (await import(
  // @ts-expect-error Svelte's own entry point for the $state rune.
  "svelte/internal/client"
)) as { proxy: <T>(value: T) => T };

const { score, upload } = encodedPiece(5);
const defOf = (labels: string[], keysig: string): ScoreDefModel => ({
  staves: labels.map((label) => ({ ...plainStaff(), label })),
  groups: [],
  keysig,
  meterCount: "4",
  meterUnit: "4",
  meterSym: "",
});

/** The piece, whose movements start at measures 1 and 4 of the score, with the
    first defined and a change of key in it; the second as the score was built. */
function piece(): ParsedFacsimile {
  const model = parseFacsimileMei(score);
  model.scoreDef = defOf(["Violin", "Cello"], "1s");
  model.movementDefs = { 3: defOf([""], "0") };
  model.pages[0].zones[1].defChange = true;
  model.defChanges = { 1: { keysig: "2f" } };
  return model;
}
function opened(model: ParsedFacsimile, from: Partial<DefinitionSource> = {}) {
  const form = new SetupModel({ canEdit: () => true, taskId: () => "T" });
  const pages = proxy(structuredClone(model.pages)) as unknown as EditPage[];
  const defs = new DefinitionStarts(form, { pages: () => pages });
  defs.load(
    { model, imageUrls: ["", ""], hasNotation: false },
    { movement: "mdiv-2", fresh: true, ...from },
  );
  flushSync();
  return { form, defs };
}
function open(model: ParsedFacsimile, from: Partial<DefinitionSource> = {}) {
  const { defs } = opened(model, from);
  const [own, ...changes] = defs.values;
  assert.ok(own.kind === "movement");
  return {
    measure: own.measure,
    labels: own.scoreDef.staves.map((s) => s.label),
    keysig: own.scoreDef.keysig,
    changes: changes.map((c) => c.measure),
  };
}

test("a movement nothing was entered for opens with the staves of the one before", () => {
  assert.deepEqual(open(piece()), {
    measure: 3,
    labels: ["Violin", "Cello"],
    keysig: "1s",
    changes: [],
  });
});

test("a movement with work entered opens with it, whatever is proposed", () => {
  const model = piece();
  model.movementDefs = { 3: defOf(["Flute"], "3s") };
  const entered = { measure: 3, labels: ["Flute"], keysig: "3s", changes: [] };
  assert.deepEqual(open(model, { fresh: false }), entered);
  const transcription: ProposedMeasure[] = [];
  transcription[3] = {
    change: {},
    scoreDef: defOf(["Read"], "4f"),
    readOver: () => defOf(["Read"], "4f"),
  };
  transcription[5] = { change: { keysig: "5f" }, scoreDef: defOf([""], "4f") };
  assert.deepEqual(open(model, { fresh: false, transcription }), entered);
});

test("a transcription is read over the movement before, in the key in force at its end, with its changes in this movement alone", () => {
  const transcription: ProposedMeasure[] = [];
  let over: ScoreDefModel | null = null;
  transcription[2] = { change: { keysig: "6f" }, scoreDef: defOf([""], "0") };
  transcription[3] = {
    change: {},
    scoreDef: defOf(["", ""], "0"),
    readOver: (def) => {
      over = def;
      return { ...def, meterCount: "3" };
    },
  };
  transcription[5] = {
    change: { keysig: "3f" },
    scoreDef: defOf(["", ""], "0"),
  };
  assert.deepEqual(open(piece(), { transcription }), {
    measure: 3,
    labels: ["Violin", "Cello"],
    keysig: "2f",
    changes: [5],
  });
  assert.equal(over!.keysig, "2f");
});

test("an uploaded encoding gives the movement its own staves and changes, those chosen before come back", () => {
  const { record } = alignEncoding({ current: score, upload, pins: [] });
  const encoding = { upload, record, staves: {} };
  const fresh = open(parseFacsimileMei(score), { encoding });
  assert.equal(fresh.labels.length, 7);
  assert.deepEqual(fresh.changes, [5, 7, 9]);

  const model = piece();
  model.movementDefs = { 3: defOf(["Oboe", "Viola"], "1s") };
  const chosen = open(model, {
    encoding: { ...encoding, staves: { "measure-4": [2, 4] } },
    fresh: false,
  });
  assert.deepEqual(chosen.labels, ["Oboe", "Viola"]);
  assert.deepEqual(chosen.changes, []);
});

test("a movement the score does not have is an error", () => {
  assert.throws(
    () => open(piece(), { movement: "mdiv-3" }),
    /The score has no Movement 3\./,
  );
});

test("the labels fill the transpositions of the first movement alone, before anything is entered", () => {
  const model = piece();
  const horn = { ...plainStaff(), label: "Horn in F" };
  model.scoreDef = { ...model.scoreDef, staves: [horn, plainStaff()] };
  const filled = (from: Partial<DefinitionSource>) => {
    const { form } = opened(model, from);
    form.fillLabelsOnce();
    return form.staves[0].transSemi ?? 0;
  };
  assert.equal(filled({ movement: "mdiv-1" }), -7);
  // Decided in the movement before, or submitted.
  assert.equal(filled({ movement: "mdiv-2" }), 0);
  assert.equal(filled({ movement: "mdiv-1", fresh: false }), 0);
});
