import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildFacsimileMei,
  parseFacsimileMei,
  type MeasureBox,
} from "../mei-facsimile.ts";
import { scoreSegments } from "../mei-segments.ts";
import {
  editPagesFrom,
  toPageModels,
  type EditPage,
  type EditZone,
} from "../zones/edit-pages.ts";
import { renumber, setSection } from "../zones/measures.ts";
import {
  divisionLabel,
  divisionStarts,
  extentTitle,
  outline,
  pageRange,
  segmentedPages,
  stepDivision,
  taskCount,
} from "../zones/segments.ts";

const box = (i: number, row = 0): MeasureBox => ({
  ulx: 100 * i,
  uly: 200 * row + 10,
  lrx: 100 * i + 90,
  lry: 200 * row + 90,
});

const editZone = (b: MeasureBox, more: Partial<EditZone> = {}): EditZone => ({
  box: b,
  override: null,
  label: "",
  sb: false,
  sbOverride: null,
  pickup: false,
  ...more,
});

const editPage = (zones: EditZone[], n: number): EditPage => ({
  image: `img/0${n}.jpg`,
  width: 1000,
  height: 1000,
  url: "",
  failed: false,
  zones,
  staves: [],
  grandstaves: [],
  regions: [],
});

// Three pages of four measures in two systems. Movement 1 "Walzer" has
// sections at measures 3 ("Trio") and 6 of the piece; movement 2 starts at
// page 3's first measure and has no sections.
const piece = () => {
  const page = (n: number, more: Record<number, Partial<EditZone>> = {}) =>
    editPage(
      [0, 1, 2, 3].map((i) =>
        editZone(box(i % 2, i < 2 ? 0 : 1), {
          sb: i === 2,
          ...more[i],
        }),
      ),
      n,
    );
  const pages = [
    page(1, {
      0: { mdivName: "Walzer", sectionName: "Intro" },
      2: { division: "section", sectionName: "Trio" },
    }),
    page(2, { 1: { division: "section" } }),
    page(3, { 0: { division: "mdiv" } }),
  ];
  renumber(pages);
  return pages;
};

test("outline lists the movements, their sections and the segments with their extent", () => {
  const o = outline(piece());
  assert.deepEqual(
    o.segments.map((s) => [
      s.id,
      s.level,
      s.label,
      s.first,
      s.measures,
      s.pages,
      s.systems,
    ]),
    [
      ["section-1-1", "section", "Intro", { p: 0, z: 0 }, 2, [0, 0], 1],
      ["section-1-2", "section", "Trio", { p: 0, z: 2 }, 3, [0, 1], 2],
      ["section-1-3", "section", "Section 3", { p: 1, z: 1 }, 3, [1, 1], 2],
      ["mdiv-2", "mdiv", "Movement 2", { p: 2, z: 0 }, 4, [2, 2], 2],
    ],
  );
  assert.deepEqual(
    o.movements.map((m) => [m.n, m.label, m.divided, m.measures, m.systems]),
    [
      [1, "Walzer", true, 8, 4],
      [2, "Movement 2", false, 4, 2],
    ],
  );
  assert.equal(o.largest?.id, "mdiv-2");
  assert.deepEqual(o.segmentOf, [
    [0, 0, 1, 1],
    [1, 2, 2, 2],
    [3, 3, 3, 3],
  ]);
});

test("a piece without divisions is one segment, and its texts are singular", () => {
  const pages = [editPage([editZone(box(0))], 1)];
  const o = outline(pages);
  assert.deepEqual(
    o.segments.map((s) => [s.id, s.label, s.measures]),
    [["mdiv-1", "Movement 1", 1]],
  );
  assert.equal(taskCount(o.segments.length, 3), "1 segment, 3 more tasks");
  assert.equal(taskCount(7, null), "7 segments");
  assert.equal(
    extentTitle(o.segments[0]),
    "1 measure in 1 system on page 1. Click to go to its first measure.",
  );
  assert.equal(pageRange([4, 7]), "pages 5–8");
  assert.equal(outline([]).largest, null);
});

test("divisionLabel names a movement start and a section start", () => {
  const pages = piece();
  const o = outline(pages);
  // A movement start also names its first section.
  assert.deepEqual(divisionLabel(o, 0, 0), {
    movement: true,
    label: "Movement 1 · Walzer",
    title: 'Starts movement 1 "Walzer" and the section "Intro"',
    section: "Intro",
  });
  assert.deepEqual(divisionLabel(o, 2, 0), {
    movement: true,
    label: "Movement 2",
    title: "Starts movement 2",
  });
  assert.deepEqual(divisionLabel(o, 0, 2), {
    movement: false,
    label: "Trio",
    title: 'Starts the section "Trio"',
  });
  assert.deepEqual(divisionLabel(o, 1, 1), {
    movement: false,
    label: "Section 3",
    title: "Starts section 3",
  });
  assert.equal(divisionLabel(o, 0, 1), null);
});

test("stepDivision goes to the division start before and after a measure or the page in view", () => {
  const pages = piece();
  assert.deepEqual(divisionStarts(pages), [
    { p: 0, z: 0 },
    { p: 0, z: 2 },
    { p: 1, z: 1 },
    { p: 2, z: 0 },
  ]);
  assert.deepEqual(stepDivision(pages, { p: 0, z: 3 }, 0, 1), { p: 1, z: 1 });
  assert.deepEqual(stepDivision(pages, { p: 0, z: 3 }, 0, -1), { p: 0, z: 2 });
  assert.equal(stepDivision(pages, { p: 2, z: 0 }, 0, 1), null);
  assert.deepEqual(stepDivision(pages, null, 1, 1), { p: 1, z: 1 });
  assert.deepEqual(stepDivision(pages, null, 1, -1), { p: 0, z: 2 });
});

test("the outline's segments are the ones scoreSegments reads from the built file", () => {
  const pages = piece();
  const mei = buildFacsimileMei(
    { headXml: "<meiHead/>", pages: toPageModels(pages, false) },
    { withBreaks: true },
  );
  const read = scoreSegments(mei);
  assert.ok(read.ok, read.ok ? "" : read.message);
  assert.deepEqual(
    read.segments.map((s) => [
      s.id,
      s.kind,
      s.measures,
      s.label,
      s.definitions.length > 0,
    ]),
    outline(pages).segments.map((s) => [
      s.id,
      s.level,
      s.measures,
      s.name,
      s.definition,
    ]),
  );
});

test("a movement's only section is no segment, keeps its name in the file and is read back", () => {
  const pages = [
    editPage(
      [
        editZone(box(0), { mdivName: "Overture" }),
        editZone(box(1)),
        editZone(box(2), { division: "mdiv" }),
      ],
      1,
    ),
  ];
  setSection(pages, 0, 0, true);
  pages[0].zones[0].sectionName = "Allegro vivace";
  setSection(pages, 0, 2, true);
  const o = outline(pages);
  assert.deepEqual(
    o.segments.map((s) => [s.id, s.label]),
    [
      ["mdiv-1", "Overture"],
      ["mdiv-2", "Movement 2"],
    ],
  );
  assert.deepEqual(
    o.movements.map((m) => [m.divided, m.opening]),
    [
      [false, "Allegro vivace"],
      [false, "Section 1"],
    ],
  );
  assert.equal(
    divisionLabel(o, 0, 2)?.title,
    "Starts movement 2 and section 1",
  );
  const mei = buildFacsimileMei(
    { headXml: "<meiHead></meiHead>", pages: toPageModels(pages, false) },
    { withBreaks: true },
  );
  const read = scoreSegments(mei);
  assert.ok(read.ok);
  assert.deepEqual(
    read.segments.map((s) => [s.id, s.label]),
    [
      ["mdiv-1", "Overture"],
      ["mdiv-2", ""],
    ],
  );
  const again = editPagesFrom({
    model: parseFacsimileMei(mei),
    regions: [],
    imageUrls: [""],
  });
  assert.deepEqual(
    again[0].zones.map((z) => [z.firstSection, z.sectionName]),
    [
      [true, "Allegro vivace"],
      [undefined, undefined],
      [true, undefined],
    ],
  );
});

test("segmentedPages takes only the segmentation onto the campaign's pages and numbers them anew", () => {
  const base = piece();
  base.forEach((pg) =>
    pg.zones.forEach((z) =>
      Object.assign(z, {
        division: undefined,
        mdivName: undefined,
        sectionName: undefined,
      }),
    ),
  );
  base[0].zones[1].rptEnd = true;
  base[1].zones[2].override = "10a";
  renumber(base);
  const campaign = parseFacsimileMei(
    buildFacsimileMei(
      { headXml: "<meiHead></meiHead>", pages: toPageModels(base, false) },
      { withBreaks: true },
    ),
  );
  // The submitted pages carry the divisions and other boxes and marks.
  const submitted = toPageModels(piece(), false);
  submitted[0].zones[0].box = box(5);
  submitted[0].zones[1].rptEnd = false;
  const merged = segmentedPages(campaign, submitted);
  assert.ok(Array.isArray(merged));
  const pages = editPagesFrom({
    model: { ...campaign, pages: merged },
    regions: [],
    imageUrls: [],
  });
  assert.deepEqual(
    outline(pages).segments.map((s) => s.id),
    ["section-1-1", "section-1-2", "section-1-3", "mdiv-2"],
  );
  assert.deepEqual(merged[0].zones[0].box, campaign.pages[0].zones[0].box);
  assert.equal(merged[0].zones[1].rptEnd, true);
  assert.deepEqual(
    merged.flatMap((pg) => pg.zones.map((z) => z.label)),
    ["1", "2", "3", "4", "5", "6", "10a", "11", "1", "2", "3", "4"],
  );
  submitted[1].zones.pop();
  assert.equal(
    segmentedPages(campaign, submitted),
    "The segmentation does not fit the piece: a page holds another number of measures than the campaign's score. Nothing was submitted.",
  );
});

test("segmentedPages drops the submitted names that do not apply", () => {
  const campaign = parseFacsimileMei(
    buildFacsimileMei(
      { headXml: "<meiHead></meiHead>", pages: toPageModels(piece(), false) },
      { withBreaks: true },
    ),
  );
  const submitted = toPageModels(piece(), false);
  Object.assign(submitted[0].zones[1], { mdivName: "Stray" });
  Object.assign(submitted[2].zones[0], { sectionName: "X" });
  const merged = segmentedPages(campaign, submitted);
  assert.ok(Array.isArray(merged));
  assert.equal(merged[0].zones[1].mdivName, undefined);
  assert.equal(merged[2].zones[0].sectionName, undefined);
});
