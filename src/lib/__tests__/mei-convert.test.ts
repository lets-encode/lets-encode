// The conversion of an MEI file before version 5 (convertOldMei): what it
// keeps, and what its warning names.

import { test } from "node:test";
import assert from "node:assert/strict";
import { convertOldMei, oldMeiVersion } from "../mei-convert.ts";
import { measure, upload } from "./encoding-fixture.ts";

const old = (section: string) =>
  upload(section).replace('meiversion="5.1"', 'meiversion="4.0.1"');

test("a version before 5 is told from a later one", () => {
  const version = (v: string) =>
    oldMeiVersion(`<mei xmlns="http://www.music-encoding.org/ns/mei"${v}>`);
  assert.equal(version(' meiversion="4.0.1"'), "4.0.1");
  assert.equal(version(' meiversion="2013"'), "2013");
  assert.equal(version(' meiversion="5.0"'), null);
  assert.equal(version(' meiversion="6.0-dev"'), null);
  assert.equal(version(""), null);
});

test("a converted file keeps every movement, and the warning says it was converted", async () => {
  const converted = await convertOldMei(
    old(measure(1) + measure(2)).replace(
      /<mdiv>.*<\/mdiv>/,
      (mdiv) => mdiv + mdiv,
    ),
  );
  assert.equal(converted!.mei.match(/<measure /g)!.length, 4);
  assert.equal(oldMeiVersion(converted!.mei), null);
  assert.equal(
    converted!.warning,
    "Converted from MEI 4.0.1 to the current version.",
  );
});

test("the warning names what the conversion leaves out, with the measure", async () => {
  const line = '<line staff="1" tstamp="1" tstamp2="0m+2"/></measure>';
  const converted = await convertOldMei(
    old(
      measure(1).replace("</measure>", line) +
        measure(2).replace("</measure>", line) +
        measure(3).replace('pname="c"', 'pname="h"'),
    ),
  );
  assert.equal(
    converted!.warning,
    "Converted from MEI 4.0.1 to the current version. Not carried over: " +
      '<line>, 2 times (first in measure 1); pname="h" on <note> (measure 3).',
  );
});

test("a file Verovio cannot read is not converted", async () => {
  assert.equal(
    await convertOldMei(old("").replace(/<scoreDef.*<\/scoreDef>/, "")),
    null,
  );
});
