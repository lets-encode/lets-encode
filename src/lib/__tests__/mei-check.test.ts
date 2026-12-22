// The check of an uploaded encoding (checkEncoding): what is refused, with the
// measure and the reason, and what passes although the file as it is fails the
// schema.
//
// The check needs the schema (downloaded) and the vendored library; the file
// fails at import when either is unavailable.

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkEncoding, checkWellFormed } from "../mei-check.ts";
import { loadMeiValidator } from "../../../scripts/mei-validate.ts";
import { measure, staff, upload } from "./encoding-fixture.ts";

await loadMeiValidator();

const file = upload(measure(1) + measure(2) + measure(3));

test("a valid encoding passes", async () => {
  assert.equal(await checkEncoding(file), null);
});

test("a file cut off in the middle is refused with the measure it ends in", async () => {
  const cut = file.slice(0, file.indexOf("<note", file.indexOf('n="2">')) + 9);
  assert.equal(
    await checkEncoding(cut),
    "The file is cut off in measure 2: its end is missing.",
  );
  assert.equal(
    await checkWellFormed(
      '<score-partwise><part id="P1"><measure number="7"><note>',
    ),
    "The file is cut off in measure 7: its end is missing.",
  );
  assert.equal(await checkWellFormed(""), "The file is empty.");
});

test("a file with mismatched tags is refused with the measure and the line", async () => {
  const reason = await checkEncoding(
    upload(measure(1) + `\n${measure(2).replace("</layer>", "")}`),
  );
  assert.match(
    reason ?? "",
    /^The file is not well-formed XML in measure 2, line 3: Opening and ending tag mismatch/,
  );
});

test("a schema error is refused with the measure and the reason", async () => {
  const second = (from: string, to: string) =>
    checkEncoding(upload(measure(1) + measure(2).replace(from, to)));
  assert.equal(
    await second('pname="c"', 'pname="h"'),
    'Measure 2: pname="h" on <note> is not allowed.',
  );
  assert.equal(
    await second("<note ", "<slur/><note "),
    "Measure 2: <slur> is not allowed at this place.",
  );
  assert.equal(
    await checkEncoding(
      upload(measure(1, 1, ' xml:id="a"') + measure(2)).replaceAll(
        "<note ",
        '<note xml:id="b" ',
      ),
    ),
    'Measure 2: the xml:id "b" is used more than once.',
  );
});

test("a missing attribute is refused with the first measure it is missing in", async () => {
  const pedals = [' dir="down"', "", ' dir="up"', ""].map((dir, i) =>
    measure(i + 1).replace(
      "</measure>",
      `<pedal staff="1" tstamp="1"${dir}/></measure>`,
    ),
  );
  assert.equal(
    await checkEncoding(upload(pedals.join(""))),
    "Measure 2: <pedal> lacks an attribute it needs.",
  );
});

test("an error in a part of the file the score does not take passes", async () => {
  assert.equal(
    await checkEncoding(file.replace("<pubStmt/>", "<foo/>")),
    null,
    "the header",
  );
  assert.equal(
    await checkEncoding(
      file.replace('<measure n="2"', '<measure n="2" foo=""'),
    ),
    null,
    "an attribute of a measure",
  );
});

test("an MEI version before 5 is not checked against the schema", async () => {
  const old = file
    .replace('meiversion="5.1"', 'meiversion="4.0.1"')
    .replace('pname="c"', 'pname="h"');
  assert.equal(await checkEncoding(old), null);
  assert.match((await checkEncoding(old.slice(0, -40))) ?? "", /cut off/);
});

test("a document that is not MEI is refused", async () => {
  assert.equal(
    await checkEncoding('<score-partwise version="3.1"/>'),
    "The file is not MEI.",
  );
});

const staffDef = (n: number, attrs = ' clef.shape="G" clef.line="2"') =>
  `<staffDef n="${n}" lines="5"${attrs}/>`;
const scoreDef = (...defs: string[]) =>
  `<scoreDef><staffGrp>${defs.join("")}</staffGrp></scoreDef>`;
/** A measure with one layer of `contents[k]` on staff k + 1. */
const holding = (n: number, ...contents: string[]) =>
  `<measure n="${n}">${contents.map((c, k) => `<staff n="${k + 1}"><layer n="1">${c}</layer></staff>`).join("")}</measure>`;
const note = '<note pname="c" oct="4" dur="4"/>';

test("an MEI file with a DOCTYPE is refused", async () => {
  assert.equal(
    await checkEncoding(file.replace("<mei ", "<!DOCTYPE mei>\n<mei ")),
    "The file has a DOCTYPE declaration, which is not accepted.",
  );
});

test("U5: a file Verovio cannot display is refused", async () => {
  // The second movement has no score definition.
  assert.equal(
    await checkEncoding(
      file.replace(
        "</mdiv>",
        `</mdiv><mdiv><score><section>${measure(4)}</section></score></mdiv>`,
      ),
    ),
    "Verovio, the program that draws the scores in the app, cannot display the file.",
  );
});

test("U6: an xml:id used twice and a reference without a target are refused", async () => {
  assert.equal(
    await checkEncoding(
      upload(measure(1, 1, ' xml:id="a"') + measure(2, 1, ' xml:id="a"')),
    ),
    'Measure 2: the xml:id "a" is used more than once.',
  );
  const slur = (id: string) =>
    upload(
      measure(1) +
        measure(2)
          .replace("<note ", '<note xml:id="a" ')
          .replace(
            "</measure>",
            `<slur startid="#a" endid="#${id}"/></measure>`,
          ),
    );
  assert.equal(
    await checkEncoding(slur("b")),
    'Measure 2: <slur> points to "#b", which is not in the file.',
  );
  assert.equal(await checkEncoding(slur("a")), null);
});

test("U7: parts and neumes are refused", async () => {
  const part = `<parts><part>${scoreDef(staffDef(1))}<section>${measure(1)}</section></part></parts>`;
  assert.equal(
    await checkEncoding(file.replace(/<score>.*<\/score>/, part)),
    "The file holds parts and no score. Parts are not supported yet.",
  );
  assert.equal(
    await checkEncoding(file.replace("</score>", `</score>${part}`)),
    "The file holds parts beside the score. Parts are not supported yet.",
  );
  assert.equal(
    await checkEncoding(
      upload(
        `<staff n="1"><layer n="1"><syllable><neume><nc/></neume></syllable></layer></staff>`,
      ),
    ),
    "The file holds neumes, which are not supported.",
  );
});

test("U8: every staff that is used needs a definition and a clef", async () => {
  const two = measure(1, 2) + measure(2, 2);
  assert.equal(
    await checkEncoding(upload(two, scoreDef(staffDef(1), staffDef(2)))),
    null,
  );
  assert.equal(
    await checkEncoding(upload(measure(1), "")),
    "The file has no score definition.",
  );
  assert.equal(
    await checkEncoding(upload(measure(1), "<scoreDef/>")),
    "The score definition has no staves.",
  );
  assert.equal(
    await checkEncoding(upload(measure(1) + measure(2, 2))),
    "Measure 2: staff 2 is not in the first score definition, which has 1 staff.",
  );
  assert.equal(
    await checkEncoding(
      upload(
        `<measure n="1">${staff(1)}${staff(3)}</measure>`,
        scoreDef(staffDef(1), staffDef(3)),
      ),
    ),
    "The 2 staves of the score definition are not numbered from 1 in order.",
  );
  assert.equal(
    await checkEncoding(
      upload(
        two,
        scoreDef(
          staffDef(1),
          '<staffDef n="2" lines="5"><label>Flauto</label></staffDef>',
        ),
      ),
    ),
    "Staff 2 (Flauto) has no clef in the score definition.",
  );
  for (const def of [
    '<staffDef n="1" lines="5"><clef shape="F" line="4"/></staffDef>',
    '<staffDef n="1" lines="1"/>',
  ])
    assert.equal(await checkEncoding(upload(measure(1), scoreDef(def))), null);
});

test("U9: a file without measures and a rest that would replace notes are refused", async () => {
  assert.equal(await checkEncoding(upload("")), "The file has no measures.");
  const rest = '<multiRest num="2"/>';
  const defs = scoreDef(staffDef(1), staffDef(2));
  const check = (...second: string[]) =>
    checkEncoding(
      upload(measure(1, 2) + holding(2, ...second) + measure(4, 2), defs),
    );
  assert.equal(
    await check(rest, note),
    "Measure 2: a rest of 2 measures stands beside notes on another staff.",
  );
  assert.equal(await check(rest, rest), null);
  assert.equal(await check("<mRpt2/>", note), null);
  assert.equal(await check('<multiRpt num="2"/>', note), null);
});
