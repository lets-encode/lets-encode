import { test } from "node:test";
import assert from "node:assert/strict";

import { beforePatch, editsOutside } from "../edits-outside.ts";
import { skeleton } from "./encoding-fixture.ts";

test("beforePatch takes a diff's changes back, null where it does not fit", () => {
  const patch =
    "@@ -1,3 +1,2 @@\n a\n-b\n c\n@@ -6,2 +5,3 @@\n f\n+new\n g\n\\ No newline at end of file";
  assert.equal(
    beforePatch("a\nc\nd\ne\nf\nnew\ng", patch),
    "a\nb\nc\nd\ne\nf\ng",
  );
  assert.equal(beforePatch("a\nx\nd\ne\nf\nnew\ng", patch), null);
  assert.equal(beforePatch("a\nb", "@@ -2,1 +1,0 @@\n-x"), "a\nx\nb");
});

test("editsOutside names the measures changed outside the task's segment or page", () => {
  // Two sections of three measures.
  const start = skeleton([6], 1, { 3: { division: "section" } });
  const patchOf = (fork: string) => {
    const [was, is] = [start.split("\n"), fork.split("\n")];
    return [
      `@@ -1,${was.length} +1,${is.length} @@`,
      ...was.map((line) => `-${line}`),
      ...is.map((line) => `+${line}`),
    ].join("\n");
  };
  const noted = (mei: string, measure: number) => {
    const at = mei.indexOf("<layer", mei.indexOf(`"measure-${measure}"`));
    const end = mei.indexOf("/>", at);
    return `${mei.slice(0, end)}><note pname="c" oct="4" dur="4"/></layer>${mei.slice(end + 2)}`;
  };
  const inside = noted(start, 2);
  const fork = noted(noted(inside, 4), 6);
  const outside = (mei: string, locator = "segment-section-1-1") =>
    editsOutside(mei, patchOf(mei), locator);
  assert.equal(outside(inside), "");
  assert.equal(outside(fork), "measures 4, 6");
  assert.equal(outside(fork, "segment-section-1-2"), "measure 2");
  assert.equal(outside(fork, "surface-1"), "");
  assert.equal(outside(fork, "repeats"), "");
  assert.equal(editsOutside(fork, undefined, "segment-section-1-1"), "");
  const removed = fork.replace(
    /<measure xml:id="measure-5"[\s\S]*?<\/measure>\s*/,
    "",
  );
  assert.equal(outside(removed), "measures 4–6, 5");
});

test("editsOutside names the movement where a score has several", () => {
  // Three movements of two measures; the numbers restart in each.
  const start = skeleton([6], 1, {
    2: { division: "mdiv", mdivName: "Menuett", label: "1" },
    3: { label: "2" },
    4: { division: "mdiv", label: "1" },
    5: { label: "2" },
  });
  const noted = (mei: string, measure: number) => {
    const at = mei.indexOf("<layer", mei.indexOf(`"measure-${measure}"`));
    const end = mei.indexOf("/>", at);
    return `${mei.slice(0, end)}><note pname="c" oct="4" dur="4"/></layer>${mei.slice(end + 2)}`;
  };
  const fork = [2, 3, 4, 6].reduce(noted, start);
  const [was, is] = [start.split("\n"), fork.split("\n")];
  const patch = [
    `@@ -1,${was.length} +1,${is.length} @@`,
    ...was.map((line) => `-${line}`),
    ...is.map((line) => `+${line}`),
  ].join("\n");
  assert.equal(
    editsOutside(fork, patch, "segment-mdiv-3"),
    "measure 2 of Movement 1 and measures 1–2 of Menuett",
  );
});
