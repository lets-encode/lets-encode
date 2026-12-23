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
import { segmentRanges } from "../mei-segments.ts";
import {
  endingProblem,
  scopeText,
  segmentAt,
  segmentScopes,
} from "../zones/segments.ts";
import { editPagesFrom } from "../zones/edit-pages.ts";
import {
  endBarlineOf,
  markNames,
  toggleEndBarline,
} from "../zones/measures.ts";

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

// The measures of the three segments' movements, numbered.
const numbered = (): FacsimileModel => {
  const m = model();
  m.pages
    .flatMap((pg) => pg.zones)
    .forEach((z, i) => (z.label = String(i < 6 ? i + 1 : i - 5)));
  return m;
};
const scopesOf = (mei: string) => {
  const read = segmentRanges(mei, 9);
  assert.ok(read.ok);
  return segmentScopes(read.segments, parseFacsimileMei(mei).pages);
};

test("segmentScopes gives each segment's measures, pages and name", () => {
  const mei = buildFacsimileMei(numbered(), { withBreaks: true });
  const scopes = scopesOf(mei);
  assert.deepEqual(scopes, [
    { id: "section-1-1", label: "Walzer 1", from: 0, to: 4, pages: [0, 1] },
    { id: "section-1-2", label: "Walzer 2", from: 4, to: 6, pages: [1, 1] },
    { id: "mdiv-2", label: "Movement 2", from: 6, to: 9, pages: [2, 2] },
  ]);
  const { pages } = parseFacsimileMei(mei);
  assert.deepEqual(
    scopes.map((s) => scopeText(s, pages)),
    [
      "measures 1–4 · pages 1–2",
      "measures 5–6 · page 2",
      "measures 1–3 · page 3",
    ],
  );
});

test("segmentAt finds the segment a comment is about", () => {
  const mei = buildFacsimileMei(numbered(), { withBreaks: true });
  const { pages } = parseFacsimileMei(mei);
  const at = (page: string, measure_start: string) =>
    segmentAt(scopesOf(mei), pages, { page, measure_start })?.id;
  assert.equal(at("2", "4"), "section-1-1");
  assert.equal(at("2", "5"), "section-1-2");
  // Movement 2 counts its measures from 1.
  assert.equal(at("3", "2"), "mdiv-2");
  // Without a measure of the page, the page's first.
  assert.equal(at("2", ""), "section-1-1");
  assert.equal(at("2", "99"), "section-1-1");
  assert.equal(at("4", "1"), undefined);
  assert.equal(at("", ""), undefined);
});

test("endingProblem refuses an ending 2 or 3 without the ending before it", () => {
  const m = (label: string, ending?: string) => ({ label, ending });
  assert.equal(endingProblem([]), null);
  assert.equal(endingProblem([m("1"), m("2")]), null);
  assert.equal(
    endingProblem([m("110", "1"), m("111", "2"), m("112", "3")]),
    null,
  );
  assert.deepEqual(endingProblem([m("110"), m("111", "2")]), {
    index: 1,
    text: "Ending 2 at measure 111 has no ending 1 before it.",
  });
  assert.deepEqual(endingProblem([m("110", "1"), m("111", "3")]), {
    index: 1,
    text: "Ending 3 at measure 111 has no ending 2 before it.",
  });
  assert.deepEqual(endingProblem([m("111", "2"), m("112", "1")]), {
    index: 0,
    text: "Ending 2 at measure 111 has no ending 1 before it.",
  });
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

test("a measure's end carries one barline: a repeat end, a double repeat, a double or a final barline", () => {
  const [page] = editPagesFrom({
    model: parseFacsimileMei(buildFacsimileMei(model(), { withBreaks: true })),
    regions: [],
    imageUrls: ["", "", ""],
  });
  const [zone] = page.zones;
  zone.rptStart = true;
  for (const [bar, name] of [
    ["dbl", "Double barline"],
    ["rptend", "Repeat end"],
    ["end", "Final barline"],
    ["rptboth", "Double repeat"],
    ["dbl", "Double barline"],
  ] as const) {
    toggleEndBarline(zone, bar, false);
    assert.equal(endBarlineOf(zone), bar);
    assert.deepEqual(markNames(zone), ["Repeat start", name]);
  }
  toggleEndBarline(zone, "dbl", false);
  assert.equal(endBarlineOf(zone), null);
  assert.equal(zone.barline, undefined);
  // With an uploaded encoding, whose barline would else be taken.
  toggleEndBarline(zone, "end", true);
  toggleEndBarline(zone, "end", true);
  assert.equal(endBarlineOf(zone), null);
  assert.equal(zone.barline, "single");
  assert.deepEqual(markNames(zone), ["Repeat start"]);
});
