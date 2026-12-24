// A piece that starts from an uploaded encoding, divided into segments,
// walked through its setup tasks as the coordinator accepts them: the
// alignment, then the segmentation, score definitions and repeats taken from
// the encoding's proposal, then an encoding. After every step the score must
// pass the MEI schema check, hold each xml:id once and, from the score
// definition on, the notation of the encoding.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  acceptedRecord,
  assembleSubmission,
  type EncodingFiles,
} from "../submission-assembly.ts";
import type { CommandContext } from "../commands/core.ts";
import { scoreDefinitionScore } from "../commands/score-definition.ts";
import type { TaskRow } from "../campaign-tables.ts";
import { alignEncoding } from "../encoding-merge.ts";
import { movementStavesOf } from "../encoding-align.ts";
import { placedEncoding } from "../encoding-movements.ts";
import { encodingProposal, proposalOf } from "../encoding-proposal.ts";
import { definitionStates } from "../encoding-structure.ts";
import {
  buildFacsimileMei,
  parseFacsimileMei,
  staffKeysig,
  type Barline,
  type DefChangeModel,
} from "../mei-facsimile.ts";
import { tidyMei } from "../mei-format.ts";
import { scoreSegments } from "../mei-segments.ts";
import {
  definitionStarts,
  proposedChanges,
  withEncodingStaves,
  type DefinitionValue,
} from "../setup/segment-definitions.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";
import { editPagesFrom } from "../zones/edit-pages.ts";
import { withProposal } from "../zones/proposal.ts";
import {
  loadMeiValidator,
  validateMei,
} from "../../../scripts/mei-validate.ts";
import { HEAD, measure, skeleton, upload } from "./encoding-fixture.ts";

await loadMeiValidator();

const FRAGMENT = "sources/score.mei";

/** The campaign score after the coordinator accepts `forkMei` at `locator`. */
const accepted = (
  baseMei: string,
  forkMei: string,
  locator: string,
  encoding: EncodingFiles | null = null,
) =>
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
    baseMei,
    forkMei,
    contributions: [],
    encoding,
  });

/** What the score definition editor submits for `score` with the values it
    opens with; `edit` changes the changes of key and meter. */
async function definitionsOf(
  score: string,
  upload: string,
  record: string,
  edit: (changes: Map<number, DefChangeModel>) => void = () => {},
) {
  const model = parseFacsimileMei(score);
  const found = definitionStarts(score, model.pages);
  assert.ok(!("error" in found));
  const placed = placedEncoding(upload, record);
  const { movements } = withEncodingStaves(
    found.movements,
    model,
    placed,
    movementStavesOf(record),
  );
  const proposal = proposalOf(placed);
  const changes = proposedChanges(
    proposal,
    movements.map(({ measure, scoreDef }) => ({
      measure,
      staves: scoreDef.staves,
    })),
  );
  edit(changes);
  const files: Record<string, string> = {
    [FRAGMENT]: score,
    "sources/upload.mei": upload,
    "sources/alignment.json": record,
    "config.yaml": `pieces:\n  - id: "p"\n    path: "${FRAGMENT}"\n    encoding: "sources/upload.mei"\n`,
  };
  const ctx = {
    forge: {
      getRepoFile: async (_o: string, _r: string, path: string) =>
        files[path] ?? null,
    },
    owner: "o",
    repo: "r",
  } as unknown as CommandContext;
  const built = await scoreDefinitionScore(
    ctx,
    { fragment: FRAGMENT, locator: "scoredef" } as TaskRow,
    files["config.yaml"],
    [
      ...movements.map(
        ({ measure, scoreDef }): DefinitionValue => ({
          kind: "movement",
          measure,
          scoreDef,
        }),
      ),
      ...[...changes].map(
        ([measure, change]): DefinitionValue => ({
          kind: "change",
          measure,
          change,
        }),
      ),
    ],
  );
  if ("error" in built) throw new Error(built.error);
  return { ...built, record: built.record! };
}

/** The piece's score of eight measures as the measure correction leaves it. */
const correctedScore = (head = HEAD) =>
  tidyMei(
    buildFacsimileMei(
      parseFacsimileMei(skeleton([4, 4], 1).replace(HEAD, () => head)),
      { withBreaks: true },
    ),
  );

const notesIn = (mei: string) =>
  [...mei.matchAll(/<note\b[^>]*?\bpname="(\w)"[^>]*?\boct="(\d)"/g)].map(
    (m) => m[1] + m[2],
  );

/** The measures (0-based) with a double, final or plain barline at the end. */
const barlinesOf = (mei: string) =>
  parseFacsimileMei(mei)
    .pages.flatMap((page) => page.zones)
    .flatMap((zone, i) => (zone.barline ? [`${i}: ${zone.barline}`] : []));

async function assertScore(mei: string, notes: string[], label: string) {
  const check = await validateMei(mei);
  assert.ok(check.ok, `${label}: ${check.error}`);
  const ids = [...mei.matchAll(/\bxml:id="([^"]*)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, `${label}: xml:ids held twice`);
  assert.deepEqual(notesIn(mei), notes, `${label}: notation changed`);
}

// Two staves, the second a clarinet in B flat; two movements, the first with
// two sections, a change of key and an ending pair, the second in 3/4.
const def = (key: string, clarinet: string, count: string) =>
  `<scoreDef><staffGrp><staffDef n="1" lines="5" clef.shape="G" clef.line="2"><keySig sig="${key}"/><meterSig count="${count}" unit="4"/></staffDef>` +
  `<staffDef n="2" lines="5" clef.shape="G" clef.line="2" trans.diat="-1" trans.semi="-2"><keySig sig="${clarinet}"/><meterSig count="${count}" unit="4"/></staffDef></staffGrp></scoreDef>`;
const m = (n: number, attrs = "") => measure(n, 2, attrs);
const FILE = upload(
  `<section xml:id="Marsch">${m(1)}${m(2)}</section>` +
    `<section xml:id="Trio">` +
    `<scoreDef><staffGrp><staffDef n="1"><keySig sig="1f"/></staffDef><staffDef n="2"><keySig sig="1s"/></staffDef></staffGrp></scoreDef>` +
    `${m(3, ' left="rptstart"')}<ending n="1.">${m(4, ' right="rptend"')}</ending><ending n="2.">${m(5, ' right="end"')}</ending></section>`,
  def("0", "2s", "2"),
).replace(
  "</mdiv>",
  () =>
    `</mdiv><mdiv label="Walzer"><score>${def("2f", "0", "3")}<section>${m(6)}${m(7)}${m(8, ' right="end"')}</section></score></mdiv>`,
);

test("an uploaded encoding goes through alignment, segmentation, score definition, repeats and encoding", async () => {
  const head = buildPieceHead(
    { title: "Workflow", composer: "" },
    emptySourceMetadata(),
  );
  const corrected = correctedScore(head);
  const notes = notesIn(FILE);

  const aligned = alignEncoding({
    current: corrected,
    upload: FILE,
    pins: [],
  });
  assert.equal(aligned.summary.kind, "complete");
  assert.deepEqual(aligned.problems, []);
  let score = accepted(corrected, aligned.score, "encoding-align");
  await assertScore(score, [], "aligned");

  /** The score with the encoding's marks taken over, as the zone editor submits it. */
  const takenOver = (segment: Parameters<typeof withProposal>[2]) => {
    const model = parseFacsimileMei(score);
    const pages = withProposal(
      editPagesFrom({ model, regions: [], imageUrls: [""] }),
      encodingProposal(FILE, aligned.record),
      segment,
    );
    assert.ok(pages);
    pages.forEach((page, p) =>
      page.zones.forEach((zone, z) =>
        Object.assign(model.pages[p].zones[z], zone),
      ),
    );
    return tidyMei(buildFacsimileMei(model, { withBreaks: true }));
  };

  score = accepted(score, takenOver(null), "segmentation");
  await assertScore(score, [], "segmented");
  const read = scoreSegments(score);
  assert.ok(read.ok);
  assert.deepEqual(
    read.segments.map((s) => s.measures),
    [2, 3, 3],
  );

  const built = await definitionsOf(score, FILE, aligned.record);
  const files = {
    upload: FILE,
    record: aligned.record,
    submitted: built.record,
  };
  score = accepted(score, built.content, "scoredef", files);
  assert.equal(acceptedRecord(score, files), built.record);
  assert.deepEqual(movementStavesOf(built.record), {
    "measure-1": [1, 2],
    "measure-6": [1, 2],
  });
  await assertScore(score, notes, "definitions");
  // The marks of the second segment, taken over in its step.
  const { id, label } = read.segments[1];
  score = accepted(
    score,
    takenOver({ id, label, from: 2, to: 5, pages: [0, 0] }),
    "repeats",
  );
  await assertScore(score, notes, "repeats");
  // The final barlines at the ends of the movements, the first in an ending.
  assert.deepEqual(barlinesOf(score), ["4: end", "7: end"]);

  // Every staff has the key and the meter the file gives it, all through.
  const table = (mei: string) =>
    definitionStates(mei).map(({ def }) => [
      def.meterCount,
      ...def.staves.map((s) => [
        staffKeysig(def.keysig, s),
        s.transDiat,
        s.transSemi,
      ]),
    ]);
  assert.deepEqual(table(score), table(FILE));
  assert.equal((score.match(/<ending\b/g) ?? []).length, 2);
  assert.match(score, /<mdiv\b[^>]*label="Walzer"/);

  const last = read.segments[2].id;
  const at = score.lastIndexOf('oct="4"');
  const edited = `${score.slice(0, at)}oct="5"${score.slice(at + 7)}`;
  score = accepted(score, edited, `segment-${last}`);
  await assertScore(score, [...notes.slice(0, -1), "c5"], "encoded");
  assert.deepEqual(barlinesOf(score), ["4: end", "7: end"]);
});

test("the encoding's barlines are kept unless the repeats and endings take them back, before or after the score definition", async () => {
  const file = FILE.replace('n="2"><staff', 'n="2" right="dbl"><staff');
  assert.notEqual(file, FILE);
  const corrected = correctedScore(
    buildPieceHead({ title: "Barlines", composer: "" }, emptySourceMetadata()),
  );
  const { score, record } = alignEncoding({
    current: corrected,
    upload: file,
    pins: [],
  });
  const defined = async (mei: string) => {
    const built = await definitionsOf(mei, file, record);
    return accepted(mei, built.content, "scoredef", {
      upload: file,
      record,
      submitted: built.record,
    });
  };
  const repeats = (mei: string, barlines: Record<number, Barline>) => {
    const model = parseFacsimileMei(mei);
    model.pages[0].zones.forEach((zone, i) => {
      delete zone.barline;
      if (barlines[i]) zone.barline = barlines[i];
    });
    return accepted(
      mei,
      buildFacsimileMei(model, { withBreaks: true }),
      "repeats",
    );
  };
  // Measure 2 plain, measure 5 not mentioned, measure 6 set by hand.
  const choice = { 1: "single", 5: "dbl", 7: "end" } as const;
  const result = ["1: single", "4: end", "5: dbl", "7: end"];
  for (const mei of [
    await defined(repeats(score, choice)),
    repeats(await defined(score), choice),
  ]) {
    assert.deepEqual(barlinesOf(mei), result);
    await assertScore(mei, notesIn(file), "barlines");
  }
  assert.deepEqual(barlinesOf(await defined(score)), [
    "1: dbl",
    "4: end",
    "7: end",
  ]);
});

test("the coordinator takes only the staves from a submitted alignment record", async () => {
  const score = correctedScore();
  const { record } = alignEncoding({
    current: score,
    upload: FILE,
    pins: [],
  });
  const built = await definitionsOf(score, FILE, record);
  const submitted = JSON.stringify({
    ...JSON.parse(built.record),
    matches: [],
    movementStaves: { "measure-1": [2, 1], "measure-4": [1] },
  });
  const files = { upload: FILE, record, submitted };
  const mei = accepted(score, built.content, "scoredef", files);
  const saved = acceptedRecord(mei, files);
  assert.deepEqual(movementStavesOf(saved), { "measure-1": [2, 1] });
  assert.deepEqual(JSON.parse(saved).matches, JSON.parse(record).matches);
  assert.throws(
    () =>
      accepted(score, built.content, "scoredef", { ...files, submitted: null }),
    /does not say which staves of the encoding/,
  );
});

test("the approved keys of single staves take the place of the encoding's, its clef changes stay", async () => {
  // At the change of key the clarinet gets a key that is not the score's
  // transposed, and staff 1 another clef.
  const file = FILE.replace(
    '<staffDef n="1"><keySig sig="1f"/></staffDef><staffDef n="2"><keySig sig="1s"/></staffDef>',
    () =>
      '<staffDef n="1" clef.shape="F" clef.line="4"><keySig sig="1f"/></staffDef><staffDef n="2"><keySig sig="3f"/></staffDef>',
  );
  const head = buildPieceHead(
    { title: "Workflow", composer: "" },
    emptySourceMetadata(),
  );
  const aligned = alignEncoding({
    current: correctedScore(head),
    upload: file,
    pins: [],
  });
  const model = parseFacsimileMei(aligned.score);
  model.pages[0].zones[2].division = "section";
  const score = accepted(
    aligned.score,
    buildFacsimileMei(model, { withBreaks: true }),
    "segmentation",
  );
  const built = await definitionsOf(score, file, aligned.record);
  const files = {
    upload: file,
    record: aligned.record,
    submitted: built.record,
  };
  const parsed = parseFacsimileMei(built.content);
  assert.deepEqual(parsed.defChanges, {
    2: { keysig: "1f", staffKeys: { 2: "3f" } },
    // The score starts no movement here, so the encoding's is a change.
    5: { keysig: "2f", meterCount: "3", meterUnit: "4" },
  });

  const submitted = (change: DefChangeModel) => {
    const fork = buildFacsimileMei(
      { ...parsed, defChanges: { ...parsed.defChanges, 2: change } },
      { withBreaks: true },
    );
    const mei = accepted(score, fork, "scoredef", files);
    const { def } = definitionStates(mei)[2];
    assert.equal(def.staves[0].clefShape, "F");
    return { mei, keys: def.staves.map((s) => staffKeysig(def.keysig, s)) };
  };
  assert.deepEqual(submitted(parsed.defChanges![2]).keys, ["1f", "3f"]);
  const corrected = submitted({ keysig: "1f" });
  assert.deepEqual(corrected.keys, ["1f", "1s"]);
  await assertScore(corrected.mei, notesIn(file), "corrected");
});

test("a change of the encoding that is removed stays out of the score, with its keys of single staves, and can be used again", async () => {
  // The clarinet gets a key that is not the score's transposed.
  const file = FILE.replace('n="2"><keySig sig="1s"', 'n="2"><keySig sig="3f"');
  assert.notEqual(file, FILE);
  const { score, record } = alignEncoding({
    current: correctedScore(
      buildPieceHead({ title: "Removed", composer: "" }, emptySourceMetadata()),
    ),
    upload: file,
    pins: [],
  });
  const defined = async (
    mei: string,
    own: string,
    edit?: Parameters<typeof definitionsOf>[3],
  ) => {
    const built = await definitionsOf(mei, file, own, edit);
    const files = { upload: file, record: own, submitted: built.record };
    const merged = accepted(mei, built.content, "scoredef", files);
    return { mei: merged, record: acceptedRecord(merged, files) };
  };
  const keysAt = (mei: string, i: number) => {
    const { def } = definitionStates(mei)[i];
    return [def.keysig, ...def.staves.map((s) => staffKeysig(def.keysig, s))];
  };
  // The segmentation has no part in the changes: movement 2 starts none here,
  // so the encoding's key and meter there are a change too.
  const all = await defined(score, record);
  assert.deepEqual(Object.keys(parseFacsimileMei(all.mei).defChanges ?? {}), [
    "2",
    "5",
  ]);
  assert.deepEqual(keysAt(all.mei, 3), ["1f", "1f", "3f"]);
  const without = await defined(score, record, (changes) => changes.delete(2));
  assert.deepEqual(
    Object.keys(parseFacsimileMei(without.mei).defChanges ?? {}),
    ["5"],
  );
  assert.deepEqual(keysAt(without.mei, 3), ["0", "0", "2s"]);
  await assertScore(without.mei, notesIn(file), "removed");
  // After a change request it is used again, onto the score with the notation.
  const again = await defined(without.mei, without.record);
  assert.deepEqual(parseFacsimileMei(again.mei), parseFacsimileMei(all.mei));
  assert.deepEqual(keysAt(again.mei, 3), keysAt(all.mei, 3));
  await assertScore(again.mei, notesIn(file), "used again");
  // A change of one's own elsewhere.
  const own = await defined(score, record, (changes) => {
    changes.set(1, { meterSym: "cut" });
  });
  assert.deepEqual(parseFacsimileMei(own.mei).defChanges?.[1], {
    meterSym: "cut",
  });
  await assertScore(own.mei, notesIn(file), "added");
});

test("a key of a single staff is a change that reaches the score, and goes only where it is taken out", async () => {
  // Of three staves the second, a clarinet, gets a key of its own at measure 2, which is
  // stated again at measure 4, and another clef there.
  const own = (attributes: string) =>
    `<staffDef n="2" keysig="3s"${attributes}/>`;
  const bar = (n: number) => measure(n, 3);
  const file = upload(
    `${bar(1)}${own("")}${bar(2)}${bar(3)}${own(' clef.shape="C" clef.line="3"')}` +
      `${bar(4)}${bar(5)}${bar(6)}${bar(7)}${bar(8)}`,
    def("0", "2s", "2").replace(
      "</staffGrp>",
      () =>
        '<staffDef n="3" lines="5" clef.shape="F" clef.line="4"><keySig sig="0"/><meterSig count="2" unit="4"/></staffDef></staffGrp>',
    ),
  );
  const { score, record } = alignEncoding({
    current: correctedScore(
      buildPieceHead({ title: "Staff", composer: "" }, emptySourceMetadata()),
    ),
    upload: file,
    pins: [],
  });
  const defined = async (edit?: Parameters<typeof definitionsOf>[3]) => {
    const built = await definitionsOf(score, file, record, edit);
    const mei = accepted(score, built.content, "scoredef", {
      upload: file,
      record,
      submitted: built.record,
    });
    await assertScore(mei, notesIn(file), "defined");
    const keys = definitionStates(mei).map(({ def }) =>
      staffKeysig(def.keysig, def.staves[1]),
    );
    assert.equal(definitionStates(mei)[3].def.staves[1].clefShape, "C");
    return { changes: parseFacsimileMei(mei).defChanges, keys };
  };
  const after = (key: string) => ["2s", ...Array(7).fill(key)];
  const all = await defined();
  assert.deepEqual(all.changes, { 1: { staffKeys: { 2: "3s" } } });
  assert.deepEqual(all.keys, after("3s"));
  // With a time signature added at the same measure the key stays.
  const both = await defined((changes) =>
    changes.set(1, { ...changes.get(1), meterCount: "3", meterUnit: "4" }),
  );
  assert.deepEqual(both.keys, after("3s"));
  // Another key takes its place, also after the encoding states its own again.
  const other = await defined((changes) =>
    changes.set(1, { staffKeys: { 2: "1s" } }),
  );
  assert.deepEqual(other.keys, after("1s"));
  const without = await defined((changes) => changes.delete(1));
  assert.equal(without.changes, undefined);
  assert.deepEqual(without.keys, after("2s"));
});
