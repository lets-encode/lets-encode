import { test } from "node:test";
import assert from "node:assert/strict";
import { alignedPreview } from "../align/preview.ts";
import { readMeasures } from "../encoding-align.ts";
import { alignEncoding, type EncodingInput } from "../encoding-merge.ts";
import { parseFacsimileMei, scoreDefinitions } from "../mei-facsimile.ts";
import { measure, skeleton, upload } from "./encoding-fixture.ts";

const staffDef = (n: number, label: string, key = "") =>
  `<staffDef n="${n}" lines="5" clef.shape="G" clef.line="2"${key && ` keysig="${key}"`}><label>${label}</label></staffDef>`;

/** Two movements: a duet with a change of key and meter at its measure 3, then
    a piano with a brace, whose staves have a key of their own. */
const two = upload(measure(1)).replace(
  /<mdiv\b[\s\S]*<\/mdiv>/,
  `<mdiv label="Allegro"><score><scoreDef keysig="0" meter.count="3" meter.unit="4"><staffGrp>${staffDef(1, "Violino")}${staffDef(2, "Viola")}</staffGrp></scoreDef>` +
    `<section>${measure(1, 2)}${measure(2, 2)}<scoreDef keysig="2s" meter.count="2" meter.unit="4"/>${measure(3, 2)}</section></score></mdiv>` +
    `<mdiv label="Andante"><score><scoreDef keysig="1f" meter.count="4" meter.unit="4"><staffGrp>${staffDef(1, "Clarinetto")}` +
    `<staffGrp symbol="brace">${staffDef(2, "Pianoforte", "3f")}${staffDef(3, "", "3f")}</staffGrp></staffGrp></scoreDef>` +
    `<section>${measure(1, 3)}${measure(2, 3)}</section></score></mdiv>`,
);
const previewOf = (measures: number, edits: Partial<EncodingInput> = {}) => {
  const aligned = alignEncoding({
    current: skeleton([measures]),
    upload: two,
    pins: [],
    ...edits,
  });
  return { aligned, mei: alignedPreview(aligned) };
};

test("the preview has the definition of each movement and the changes within them", () => {
  const { mei } = previewOf(5);
  const found = scoreDefinitions(mei);
  assert.deepEqual(
    found.map((d) => [d.kind, d.measure]),
    [
      ["movement", 0],
      ["change", 2],
      ["movement", 3],
    ],
  );
  const [first, change, second] = found;
  assert.ok(first.kind === "movement" && second.kind === "movement");
  assert.deepEqual(
    [first, second].map(({ scoreDef }) =>
      scoreDef.staves.map(({ label, keysig }) => [label, keysig]),
    ),
    [
      [
        ["Violino", undefined],
        ["Viola", undefined],
      ],
      [
        ["Clarinetto", undefined],
        ["Pianoforte", "3f"],
        ["", "3f"],
      ],
    ],
  );
  assert.deepEqual(
    second.scoreDef.groups.map((g) => [g.start, g.end, g.symbol]),
    [[2, 3, "brace"]],
  );
  assert.ok(change.kind === "change");
  assert.deepEqual(change.change, {
    keysig: "2s",
    meterCount: "2",
    meterUnit: "4",
  });
});

test("the preview holds the measures and notes of the alignment", () => {
  // The pages have a measure more than the encoding.
  const { aligned, mei } = previewOf(6);
  const notes = (score: string) =>
    readMeasures(score).map(({ label, events }) => [
      label,
      [...events.values()].reduce((a, b) => a + b, 0),
    ]);
  assert.equal(aligned.layout.length, 6);
  assert.deepEqual(notes(mei), notes(aligned.merged.mei));
});

test("without a measure of the encoding or of the pages the preview is the empty score", () => {
  const { aligned } = previewOf(2, { upload: upload(measure(1)) });
  const none = previewOf(2, {
    upload: upload(measure(1)),
    fileEdits: { removed: [aligned.file[0].id], added: [] },
  });
  assert.equal(none.aligned.file.length, 0);
  assert.equal(none.mei, none.aligned.merged.mei);
  assert.equal(readMeasures(none.mei).length, 2);
  const [page] = parseFacsimileMei(skeleton([2])).pages;
  const bare = previewOf(2, { pages: [{ ...page, zones: [] }] });
  assert.equal(bare.aligned.layout.length, 0);
  assert.equal(readMeasures(bare.mei).length, 0);
});

test("a movement has its own staves only, with what the encoding says of them", () => {
  // The duet's third measure moves its viola to a bass clef; the piano comes
  // first, so that the duet has a staff less than the score's most.
  const [duet, piano] = two.match(/<mdiv\b[\s\S]*?<\/mdiv>/g)!;
  const clef = `<staffDef n="2" clef.shape="F" clef.line="4"/>`;
  const { mei } = previewOf(5, {
    upload: two.replace(
      /<mdiv\b[\s\S]*<\/mdiv>/,
      piano + duet.replace(measure(3, 2), clef + measure(3, 2)),
    ),
  });
  const measures = readMeasures(mei);
  assert.deepEqual(
    measures.map(
      ({ start, end }) => mei.slice(start, end).match(/<staff\b/g)?.length,
    ),
    [3, 3, 2, 2, 2],
  );
  const { leading } = measures[4];
  assert.equal(leading.length, 2);
  assert.ok(leading.some((text) => text.includes('clef.shape="F"')));
});

test("the preview merges nothing again, whatever the number of movements", () => {
  // The measures it shows are those of the merged score, here told apart from
  // what a second merge would write.
  const { aligned } = previewOf(5);
  const merged = {
    ...aligned.merged,
    mei: aligned.merged.mei.replaceAll('pname="c"', 'pname="d"'),
  };
  const mei = alignedPreview({ ...aligned, merged });
  assert.ok(mei.includes('pname="d"') && !mei.includes('pname="c"'));
});
