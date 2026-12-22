// A piece that starts from an uploaded encoding, divided into segments,
// walked through its setup tasks as the coordinator accepts them: the
// alignment, then the segmentation, score definitions and repeats taken from
// the encoding's proposal, then an encoding. After every step the score must
// pass the MEI schema check, hold each xml:id once and keep the notation.

import { test } from "node:test";
import assert from "node:assert/strict";

import { assembleSubmission } from "../coordinator-policy.ts";
import type { CommandContext } from "../commands/core.ts";
import { scoreDefinitionScore } from "../commands/score-definition.ts";
import type { TaskRow } from "../campaign-tables.ts";
import { alignEncoding } from "../encoding-merge.ts";
import { encodingProposal } from "../encoding-proposal.ts";
import { definitionStates } from "../encoding-structure.ts";
import {
  buildFacsimileMei,
  parseFacsimileMei,
  staffKeysig,
  type DefChangeModel,
} from "../mei-facsimile.ts";
import { tidyMei } from "../mei-format.ts";
import { scoreSegments } from "../mei-segments.ts";
import {
  segmentDefinitionStarts,
  withProposedValues,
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
const accepted = (baseMei: string, forkMei: string, locator: string) =>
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
    configYaml: null,
    baseMei,
    forkMei,
    contributions: [],
  });

const notesIn = (mei: string) =>
  [...mei.matchAll(/<note\b[^>]*?\bpname="(\w)"[^>]*?\boct="(\d)"/g)].map(
    (m) => m[1] + m[2],
  );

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
  const corrected = tidyMei(skeleton([4, 4], 1).replace(HEAD, () => head));
  const notes = notesIn(FILE);

  const aligned = alignEncoding({
    current: corrected,
    corrected: null,
    upload: FILE,
    preparation: "measure-detection",
    pins: [],
    division: "segment",
  });
  assert.equal(aligned.summary.kind, "complete");
  assert.deepEqual(aligned.problems, []);
  let score = accepted(corrected, aligned.merged.mei, "encoding-align");
  await assertScore(score, notes, "aligned");

  /** The score with the encoding's marks taken over, as the zone editor submits it. */
  const takenOver = (segment: Parameters<typeof withProposal>[2]) => {
    const model = parseFacsimileMei(score);
    const pages = withProposal(
      editPagesFrom({ model, regions: [], imageUrls: [""] }),
      encodingProposal(score, FILE, aligned.record),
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
  await assertScore(score, notes, "segmented");
  const read = scoreSegments(score);
  assert.ok(read.ok);
  assert.deepEqual(
    read.segments.map((s) => s.measures),
    [2, 3, 3],
  );

  let from = 0;
  for (const { id, label, measures } of read.segments) {
    const to = from + measures;
    const model = parseFacsimileMei(score);
    const found = segmentDefinitionStarts(score, model.pages, id, id);
    if (!("error" in found)) {
      const values = withProposedValues(
        found.starts,
        model,
        encodingProposal(score, FILE, aligned.record),
      ) as DefinitionValue[];
      const ctx = {
        forge: { getRepoFile: async () => score },
        owner: "o",
        repo: "r",
      } as unknown as CommandContext;
      const built = await scoreDefinitionScore(
        ctx,
        { fragment: FRAGMENT, locator: `scoredef-${id}` } as TaskRow,
        values,
        false,
      );
      if ("error" in built) throw new Error(built.error);
      score = accepted(score, built.content, `scoredef-${id}`);
      await assertScore(score, notes, `definition of ${id}`);
    }
    if (from === 2) {
      score = accepted(
        score,
        takenOver({ id, label, from, to, pages: [0, 0] }),
        `repeats-${id}`,
      );
      await assertScore(score, notes, `repeats of ${id}`);
    }
    from = to;
  }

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
});

test("a score definition cannot change the number of staves of an uploaded encoding", () => {
  const corrected = tidyMei(skeleton([4, 4], 1));
  const aligned = alignEncoding({
    current: corrected,
    corrected: null,
    upload: FILE,
    preparation: "measure-detection",
    pins: [],
    division: "segment",
  });
  const score = aligned.merged.mei;
  const model = parseFacsimileMei(score);
  model.scoreDef.staves.pop();
  const read = scoreSegments(score);
  assert.ok(read.ok);
  assert.throws(
    () =>
      accepted(
        score,
        buildFacsimileMei(model, { withBreaks: true }),
        `scoredef-${read.segments[0].id}`,
      ),
    /holds notation for 2 staves, the submission defines 1/,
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
    current: tidyMei(skeleton([4, 4], 1).replace(HEAD, () => head)),
    corrected: null,
    upload: file,
    preparation: "measure-detection",
    pins: [],
    division: "segment",
  });
  const model = parseFacsimileMei(aligned.merged.mei);
  model.pages[0].zones[2].defChange = true;
  model.pages[0].zones[2].division = "section";
  const score = accepted(
    aligned.merged.mei,
    buildFacsimileMei(model, { withBreaks: true }),
    "segmentation",
  );
  const parsed = parseFacsimileMei(score);
  const found = segmentDefinitionStarts(
    score,
    parsed.pages,
    "section-1-2",
    "section 2",
  );
  assert.ok(!("error" in found));
  const [start] = withProposedValues(
    found.starts,
    parsed,
    encodingProposal(score, file, aligned.record),
  );
  assert.ok(start.kind === "change");
  assert.deepEqual(start.change, { keysig: "1f", staffKeys: { 2: "3f" } });

  const submitted = (change: DefChangeModel) => {
    const fork = buildFacsimileMei(
      { ...parsed, defChanges: { [start.measure]: change } },
      { withBreaks: true },
    );
    const mei = accepted(score, fork, "scoredef-section-1-2");
    const { def } = definitionStates(mei)[2];
    assert.equal(def.staves[0].clefShape, "F");
    return { mei, keys: def.staves.map((s) => staffKeysig(def.keysig, s)) };
  };
  assert.deepEqual(submitted(start.change).keys, ["1f", "3f"]);
  const corrected = submitted({ keysig: "1f" });
  assert.deepEqual(corrected.keys, ["1f", "1s"]);
  await assertScore(corrected.mei, notesIn(file), "corrected");
});
