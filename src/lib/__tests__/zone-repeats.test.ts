import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildFacsimileMei,
  DEFAULT_SCORE_DEF,
  parseFacsimileMei,
  type FacsimileModel,
  type PageModel,
  type ZoneModel,
} from "../mei-facsimile.ts";
import { rebuildModel } from "../commands/pre-task.ts";
import { endingProblem, segmentScope } from "../zones/segments.ts";

const zone = (i: number, more: Partial<ZoneModel> = {}): ZoneModel => ({
  box: { ulx: 100 * i, uly: 10, lrx: 100 * i + 90, lry: 90 },
  label: "",
  pb: i === 0,
  sb: false,
  ...more,
});

// Three pages of three measures. Movement 1 has the sections "Walzer 1"
// (measures 1–4) and "Walzer 2" (measures 5–6); movement 2 starts at page
// 3's first measure, in another key, with a change of meter at its second.
const pages = (): PageModel[] =>
  [0, 1, 2].map((p) => ({
    image: `img/0${p + 1}.jpg`,
    width: 1000,
    height: 1000,
    zones: [0, 1, 2].map((i) =>
      zone(
        i,
        p === 0 && i === 0
          ? { sectionName: "Walzer 1" }
          : p === 1 && i === 1
            ? { division: "section", sectionName: "Walzer 2" }
            : p === 2 && i === 0
              ? { division: "mdiv" }
              : p === 2 && i === 1
                ? { defChange: true }
                : {},
      ),
    ),
  }));

const model = (): FacsimileModel => ({
  headXml: "<meiHead></meiHead>",
  pages: pages(),
  movementDefs: { 6: { ...DEFAULT_SCORE_DEF, keysig: "2s" } },
  defChanges: { 7: { meterCount: "3", meterUnit: "4" } },
});

test("segmentScope gives a segment's measures, pages and label", () => {
  const mei = buildFacsimileMei(model(), { withBreaks: true });
  const parsed = parseFacsimileMei(mei);
  assert.deepEqual(segmentScope(mei, parsed, "section-1-2"), {
    id: "section-1-2",
    label: "Walzer 2",
    from: 4,
    to: 6,
    pages: [1, 1],
  });
  assert.deepEqual(segmentScope(mei, parsed, "mdiv-2"), {
    id: "mdiv-2",
    label: "",
    from: 6,
    to: 9,
    pages: [2, 2],
  });
  assert.deepEqual(segmentScope(mei, parsed, "section-1-1"), {
    id: "section-1-1",
    label: "Walzer 1",
    from: 0,
    to: 4,
    pages: [0, 1],
  });
  assert.equal(
    segmentScope(mei, parsed, "section-9-9"),
    "The score has no Movement 9 · Section 9.",
  );
});

test("endingProblem refuses an ending 2 or 3 without the ending before it", () => {
  const m = (label: string, ending?: string) => ({ label, ending });
  assert.equal(endingProblem([]), null);
  assert.equal(endingProblem([m("1"), m("2")]), null);
  assert.equal(
    endingProblem([m("110", "1"), m("111", "2"), m("112", "3")]),
    null,
  );
  assert.equal(
    endingProblem([m("110"), m("111", "2")]),
    "Ending 2 at measure 111 has no ending 1 before it.",
  );
  assert.equal(
    endingProblem([m("110", "1"), m("111", "3")]),
    "Ending 3 at measure 111 has no ending 2 before it.",
  );
  assert.equal(
    endingProblem([m("111", "2"), m("112", "1")]),
    "Ending 2 at measure 111 has no ending 1 before it.",
  );
});

test("rebuildModel carries the movements' score definitions and the changes' values", () => {
  const parsed = parseFacsimileMei(
    buildFacsimileMei(model(), { withBreaks: true }),
  );
  assert.ok(parsed.movementDefs && parsed.defChanges);
  const changed = parsed.pages.map((pg) => ({
    ...pg,
    zones: pg.zones.map((z) => ({ ...z })),
  }));
  changed[1].zones[1].ending = "1";
  const again = parseFacsimileMei(
    buildFacsimileMei(rebuildModel(parsed, { pages: changed }), {
      withBreaks: true,
    }),
  );
  assert.deepEqual(again.movementDefs, parsed.movementDefs);
  assert.deepEqual(again.defChanges, parsed.defChanges);
  assert.equal(again.pages[1].zones[1].ending, "1");
  assert.deepEqual(rebuildModel(parsed).pages, parsed.pages);
});
