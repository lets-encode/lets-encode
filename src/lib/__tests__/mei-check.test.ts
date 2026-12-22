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
import { measure, upload } from "./encoding-fixture.ts";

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

test("an MEI version before 5 is checked for well-formedness only", async () => {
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
