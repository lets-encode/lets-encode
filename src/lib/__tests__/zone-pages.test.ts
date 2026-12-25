import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildFacsimileMei,
  parseFacsimileMei,
  type MeasureBox,
  type PageModel,
  type ZoneModel,
} from "../mei-facsimile.ts";
import {
  boxNameOf,
  boxNamesOf,
  clonePages,
  editPagesFrom,
  itemName,
  layerItems,
  outsideRegions,
  overlaps,
  staffRoom,
  toPageModels,
  type EditPage,
  type EditZone,
} from "../zones/edit-pages.ts";
import {
  markEntries,
  markNames,
  renumber,
  resort,
  resortStaves,
  sbActive,
  sectionImplied,
  setMovement,
  setSection,
  startsMovement,
  startsSection,
  zoneTitle,
} from "../zones/measures.ts";
import { markPlaces, measureEdges, TAG_H } from "../zones/mark-places.ts";

const box = (ulx: number, uly: number, lrx: number, lry: number) => ({
  ulx,
  uly,
  lrx,
  lry,
});

const zoneModel = (
  b: MeasureBox,
  label: string,
  more: Partial<ZoneModel> = {},
): ZoneModel => ({ box: b, label, pb: false, sb: false, ...more });

const pageModel = (zones: ZoneModel[], more: Partial<PageModel> = {}) => ({
  image: "img/01.jpg",
  width: 1000,
  height: 1000,
  zones,
  ...more,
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

const editPage = (
  zones: EditZone[],
  more: Partial<EditPage> = {},
): EditPage => ({
  image: "img/01.jpg",
  width: 1000,
  height: 1000,
  url: "https://example.org/01.jpg",
  failed: false,
  zones,
  staves: [],
  grandstaves: [],
  regions: [],
  ...more,
});

test("editPagesFrom keeps a label that differs from the automatic numbering as an override", () => {
  const pages = editPagesFrom({
    model: {
      pages: [
        pageModel([
          zoneModel(box(0, 0, 100, 100), "1", { pb: true }),
          zoneModel(box(100, 0, 200, 100), "10"),
          zoneModel(box(200, 0, 300, 100), "11"),
        ]),
      ],
    } as never,
    regions: [[]],
    imageUrls: ["https://example.org/01.jpg"],
  });
  assert.deepEqual(
    pages[0].zones.map((z) => z.override),
    [null, "10", null],
  );
  assert.deepEqual(
    pages[0].zones.map((z) => z.label),
    ["1", "10", "11"],
  );
  assert.equal(pages[0].failed, false);
});

test("editPagesFrom keeps the boxes outside the piece's regions, which outsideRegions finds", () => {
  const pages = editPagesFrom({
    model: {
      pages: [
        pageModel(
          [
            zoneModel(box(0, 0, 100, 100), "5"),
            zoneModel(box(700, 0, 800, 100), "6"),
            zoneModel(box(100, 0, 200, 100), "7"),
          ],
          {
            staves: [
              { ...box(0, 0, 400, 50), staff: "s1" },
              box(600, 0, 900, 50),
            ],
          },
        ),
      ],
    } as never,
    regions: [[box(0, 0, 500, 1000)]],
    imageUrls: [""],
  });
  assert.deepEqual(
    pages[0].zones.map((z) => z.label),
    ["5", "6", "7"],
  );
  assert.equal(pages[0].staves.length, 2);
  assert.deepEqual(outsideRegions(pages, "measures"), [0]);
  assert.deepEqual(outsideRegions(pages, "staves"), [0]);
  assert.deepEqual(outsideRegions(pages, "grandstaves"), []);
  assert.equal(pages[0].failed, true);
});

test("editPagesFrom records a system start that differs from the rows as set by hand", () => {
  const pages = editPagesFrom({
    model: {
      pages: [
        pageModel([
          zoneModel(box(0, 0, 100, 100), "1", { pb: true }),
          zoneModel(box(100, 0, 200, 100), "2", { sb: true }),
          zoneModel(box(0, 200, 100, 300), "3", { sb: false }),
          zoneModel(box(100, 200, 200, 300), "4"),
        ]),
      ],
    } as never,
    regions: [[]],
    imageUrls: ["u"],
  });
  assert.deepEqual(
    pages[0].zones.map((z) => z.sbOverride),
    [null, true, false, null],
  );
});

test("renumber numbers a pickup and the measure before it as halves", () => {
  const pages = [
    editPage([
      editZone(box(0, 0, 100, 100)),
      editZone(box(100, 0, 200, 100), { pickup: true }),
      editZone(box(200, 0, 300, 100)),
    ]),
  ];
  renumber(pages);
  assert.deepEqual(
    pages[0].zones.map((z) => z.label),
    ["1a", "1b", "2"],
  );
});

test("resort puts a page's measures in reading order, starts systems from the rows and renumbers", () => {
  const a = editZone(box(0, 0, 100, 100));
  const b = editZone(box(100, 0, 200, 100));
  const c = editZone(box(0, 200, 100, 300));
  const d = editZone(box(100, 200, 200, 300), { sbOverride: true });
  const pages = [editPage([d, c, b, a])];
  resort(pages, 0);
  assert.deepEqual(pages[0].zones, [a, b, c, d]);
  assert.deepEqual(
    pages[0].zones.map((z) => [z.label, z.sb]),
    [
      ["1", false],
      ["2", false],
      ["3", true],
      ["4", true],
    ],
  );
});

test("resortStaves keeps staff boxes top to bottom, then left to right", () => {
  const pages = [
    editPage([], {
      staves: [
        { box: box(500, 100, 900, 150) },
        { box: box(0, 100, 400, 150) },
        { box: box(0, 0, 400, 50) },
      ],
    }),
  ];
  resortStaves(pages, 0);
  assert.deepEqual(
    pages[0].staves.map((s) => s.box.ulx + "/" + s.box.uly),
    ["0/0", "0/100", "500/100"],
  );
});

test("the score's first measure starts a section and every page's first measure a system", () => {
  const pages = [
    editPage([editZone(box(0, 0, 1, 1)), editZone(box(1, 0, 2, 1))]),
    editPage([editZone(box(0, 0, 1, 1), { division: "mdiv" })]),
  ];
  assert.equal(startsMovement(pages, 0, 0), true);
  assert.equal(startsMovement(pages, 0, 1), false);
  assert.equal(startsMovement(pages, 1, 0), true);
  assert.equal(sbActive(pages, 1, 0), true);
  assert.equal(sbActive(pages, 0, 1), false);
});

test("markNames and zoneTitle name a measure's marks and breaks", () => {
  const zone = editZone(box(0, 0, 1, 1), {
    rptStart: true,
    ending: "1",
    signs: ["segno"],
  });
  assert.deepEqual(markNames(zone), ["Repeat start", "Ending 1", "Segno"]);
  assert.equal(
    zoneTitle([editPage([zone])], 0, 0),
    "First measure on the page: starts a system · Repeat start · Ending 1 · Segno",
  );
});

test("markEntries lists an ending over several measures once and each measure's own marks", () => {
  const pages = [
    editPage([
      editZone(box(0, 0, 100, 100), { barline: "dbl" }),
      editZone(box(100, 0, 200, 100), { ending: "1" }),
    ]),
    editPage([
      editZone(box(0, 0, 100, 100), {
        ending: "1",
        rptEnd: true,
        signs: ["segno"],
      }),
      editZone(box(100, 0, 200, 100), { ending: "2" }),
      editZone(box(200, 0, 300, 100)),
      editZone(box(300, 0, 400, 100), { ending: "2" }),
    ]),
  ];
  const at = pages.flatMap((pg, p) => pg.zones.map((_, z) => ({ p, z })));
  const short = (measures: typeof at) =>
    markEntries(pages, measures).map((e) => [
      `${e.first.p}/${e.first.z}-${e.last.p}/${e.last.z}`,
      e.ending ?? e.marks.map((m) => m.name).join(", "),
    ]);
  assert.deepEqual(short(at), [
    ["0/0-0/0", "Double barline"],
    ["0/1-1/0", "1"],
    ["1/0-1/0", "Repeat end, Segno"],
    ["1/1-1/1", "2"],
    ["1/3-1/3", "2"],
  ]);
  // Of the measures of a segment only.
  assert.deepEqual(short(at.slice(2, 4)), [
    ["1/0-1/0", "1"],
    ["1/0-1/0", "Repeat end, Segno"],
    ["1/1-1/1", "2"],
  ]);
});

test("measureEdges puts a barline halfway between the boxes of a system and takes the overlap off its last box", () => {
  const pages = [
    editPage([
      editZone(box(0, 0, 110, 100)),
      editZone(box(90, 0, 210, 100)),
      editZone(box(190, 0, 310, 100)),
      editZone(box(0, 200, 100, 300), { sb: true }),
    ]),
  ];
  assert.deepEqual(measureEdges(pages, 0), [
    { left: 0, right: 100 },
    { left: 100, right: 200 },
    { left: 200, right: 300 },
    { left: 0, right: 100 },
  ]);
});

test("a row whose system start was switched off keeps its own edges", () => {
  const pages = [
    editPage([
      editZone(box(0, 100, 110, 200)),
      editZone(box(90, 100, 200, 200), { ending: "1", rptEnd: true }),
      editZone(box(0, 300, 110, 400), { ending: "1", rptStart: true }),
      editZone(box(90, 300, 200, 400)),
    ]),
  ];
  assert.deepEqual(measureEdges(pages, 0), [
    { left: 0, right: 100 },
    { left: 100, right: 190 },
    { left: 0, right: 100 },
    { left: 100, right: 190 },
  ]);
  const { bars, brackets } = marksOn(pages);
  assert.ok(bars.every((b) => b.fs > 0));
  assert.deepEqual(
    bars.map((b) => b.side),
    ["left", "left"],
  );
  // One bracket in each row.
  assert.equal(brackets.length, 2);
  assert.ok(brackets.every((b) => b.left < b.right));
});

const marksOn = (pages: EditPage[], has: (z: number) => boolean = () => true) =>
  markPlaces(pages, 0, {
    fs: 10,
    top: 0,
    has,
    numberAt: (z) => {
      const { ulx, uly } = pages[0].zones[z].box;
      return { right: ulx + 20, top: uly + 6, bottom: uly + 21 };
    },
  });

test("markPlaces draws one bracket over an ending's measures in a system and closes one another ending follows", () => {
  const pages = [
    editPage([
      editZone(box(0, 110, 100, 200), { ending: "1" }),
      editZone(box(100, 100, 200, 200), { ending: "1" }),
      editZone(box(200, 100, 300, 200), { ending: "2" }),
      editZone(box(0, 400, 100, 500), { ending: "2", sb: true }),
    ]),
  ];
  const { brackets, tags, bars } = marksOn(pages);
  assert.deepEqual(
    brackets.map((b) => [b.left, b.right, b.bottom, b.closed]),
    [
      [1.25, 198.75, 100, true],
      [201.25, 298.75, 100, false],
      [1.25, 98.75, 400, false],
    ],
  );
  assert.ok(brackets.every((b) => b.y < b.bottom));
  assert.deepEqual(
    tags.map((t) => t.text),
    ["1.", "2.", "2."],
  );
  assert.deepEqual(bars, []);
});

test("markPlaces puts the marks of a measure's start and end at its edges, above it", () => {
  const pages = [
    editPage([
      editZone(box(0, 100, 210, 200), {
        rptStart: true,
        signs: ["segno", "fine"],
        rptEnd: true,
      }),
      editZone(box(190, 100, 400, 200), { rptStart: true }),
    ]),
  ];
  const { bars, tags, brackets } = marksOn(pages);
  assert.deepEqual(brackets, []);
  assert.deepEqual(
    bars.map((b) => [b.icon, b.x, b.side, b.bottom]),
    [
      ["repeat-start", 0, "left", 200],
      ["repeat-end", 200, "left", 200],
      ["repeat-start", 200, "right", 200],
    ],
  );
  assert.deepEqual(
    tags.map((t) => t.icon ?? t.text),
    ["repeat-start", "segno", "Fine", "repeat-end", "repeat-start"],
  );
  assert.ok(tags.every((t) => t.y < 100));
  assert.ok(tags.slice(0, 4).every((t) => t.x >= 0 && t.x + t.w <= 200));
  assert.ok(tags[4].x >= 200);
  // One row.
  assert.equal(new Set(tags.map((t) => t.y)).size, 1);
});

test("markPlaces makes the tags of a narrow measure smaller and then stacks them", () => {
  const zone = { rptStart: true, rptEnd: true };
  const at = (width: number) =>
    marksOn([editPage([editZone(box(0, 100, width, 200), zone)])]);
  assert.deepEqual(
    at(100).tags.map((t) => t.fs),
    [10, 10],
  );
  const [first, last] = at(30).tags;
  assert.ok(first.fs < 10 && first.y === last.y && first.x + first.w <= last.x);
  // A size that just fits keeps one row at every width.
  for (let width = 28; width < 40; width += 0.7) {
    const [a, b] = at(width).tags;
    assert.equal(a.y, b.y);
  }
  const [start, end] = at(20).tags;
  assert.ok(end.y + TAG_H * end.fs <= start.y);
  assert.ok(at(20).bars.every((b) => b.fs < 10));
});

test("markPlaces moves marks without room above into the page, beside the number or below it", () => {
  const zone = { ending: "1", rptEnd: true };
  const at = (width: number) =>
    marksOn([editPage([editZone(box(0, 5, width, 100), zone)])]);
  const wide = at(200);
  assert.ok(wide.tags.every((t) => t.y >= 0));
  assert.ok(wide.tags[0].x >= 20);
  const narrow = at(40);
  assert.ok(narrow.tags.every((t) => t.y >= 26));
  assert.ok(narrow.brackets[0].y >= 0 && narrow.brackets[0].y < 11);
});

test("markPlaces leaves out the measures it is not asked for and splits an ending there", () => {
  const pages = [
    editPage([
      editZone(box(0, 100, 100, 200), { ending: "1", rptEnd: true }),
      editZone(box(100, 100, 200, 200), { ending: "1" }),
    ]),
  ];
  const places = marksOn(pages, (z) => z === 1);
  assert.equal(places.bars.length, 0);
  assert.deepEqual(
    places.brackets.map((b) => [b.left, b.right]),
    [[101.25, 198.75]],
  );
});

test("overlaps gives the intersection of the pairs on a layer, of measures those sharing half of the smaller box", () => {
  const pg = editPage(
    [
      editZone(box(0, 0, 100, 100)),
      // Reaches into its neighbour, as the detector's boxes do.
      editZone(box(58, 0, 158, 100)),
      // A second box on the first half of that measure.
      editZone(box(90, 0, 130, 100)),
    ],
    { staves: [{ box: box(0, 0, 100, 10) }, { box: box(0, 8, 100, 18) }] },
  );
  assert.deepEqual(overlaps(pg, "measures"), [box(90, 0, 130, 100)]);
  assert.deepEqual(overlaps(pg, "staves"), [box(0, 8, 100, 10)]);
});

test("staffRoom measures the free space to the nearest box above and below", () => {
  const list = [
    { box: box(0, 0, 100, 50) },
    { box: box(0, 80, 100, 120) },
    { box: box(0, 200, 100, 250) },
    { box: box(500, 60, 600, 70) },
  ];
  assert.deepEqual(staffRoom(list, 1), { top: 30, bottom: 80 });
  assert.deepEqual(staffRoom(list, 3), { top: Infinity, bottom: Infinity });
});

test("the divisions, their names and the score definition changes pass from the page models to the editor and back", () => {
  const zones = [
    zoneModel(box(0, 0, 100, 100), "1", { mdivName: "Allegro" }),
    zoneModel(box(100, 0, 200, 100), "2", {
      division: "section",
      sectionName: "Trio",
      defChange: true,
    }),
    zoneModel(box(200, 0, 300, 100), "1", {
      division: "mdiv",
      mdivName: "Finale",
      sectionName: "A",
    }),
  ];
  const pages = editPagesFrom({
    model: { pages: [pageModel(zones)] } as never,
    regions: [],
    imageUrls: ["https://example.org/01.jpg"],
  });
  assert.deepEqual(
    pages[0].zones.map((z) => z.label),
    ["1", "2", "1"],
  );
  assert.deepEqual(
    toPageModels(pages, false)[0].zones.map(
      ({ division, mdivName, sectionName, defChange }) => ({
        division,
        mdivName,
        sectionName,
        defChange,
      }),
    ),
    zones.map(({ division, mdivName, sectionName, defChange }) => ({
      division,
      mdivName,
      sectionName,
      defChange,
    })),
  );
});

test("toPageModels marks each page's first measure as the page break and adds staves for an OMR-prepared piece", () => {
  const pages = [
    editPage(
      [
        editZone(box(0, 0, 1, 1), { label: "1", rptEnd: false, signs: [] }),
        editZone(box(1, 0, 2, 1), { label: "2", ending: "1" }),
      ],
      {
        staves: [{ box: box(0, 0, 5, 1), staff: "s1" }],
        grandstaves: [{ box: box(0, 0, 5, 2) }],
      },
    ),
  ];
  const [zones] = toPageModels(pages, false);
  assert.deepEqual(
    zones.zones.map((z) => [z.label, z.pb, z.rptEnd, z.signs, z.ending]),
    [
      ["1", true, undefined, undefined, undefined],
      ["2", false, undefined, undefined, "1"],
    ],
  );
  assert.equal(zones.staves, undefined);
  const [layout] = toPageModels(pages, true);
  assert.deepEqual(layout.staves, [{ ...box(0, 0, 5, 1), staff: "s1" }]);
  assert.deepEqual(layout.grandstaves, [box(0, 0, 5, 2)]);
});

test("clonePages copies the boxes, so a change to the copy leaves the pages alone", () => {
  const pages = [
    editPage([editZone(box(0, 0, 1, 1))], {
      staves: [{ box: box(0, 0, 2, 2) }],
    }),
  ];
  const copy = clonePages(pages);
  copy[0].zones[0].box.lrx = 9;
  copy[0].staves[0].box.lrx = 9;
  assert.equal(pages[0].zones[0].box.lrx, 1);
  assert.equal(pages[0].staves[0].box.lrx, 2);
});

test("layers name their boxes and give their items", () => {
  const pages = [
    editPage([editZone(box(0, 0, 1, 1), { label: "12" })], {
      staves: [{ box: box(0, 0, 2, 2) }],
    }),
  ];
  assert.equal(layerItems(pages[0], "staves"), pages[0].staves);
  assert.equal(itemName(pages, "measures", 0, 0), "Measure 12");
  assert.equal(itemName(pages, "grandstaves", 0, 1), "Grand staff 2");
  assert.equal(boxNameOf("grandstaves"), "grand staff");
  assert.equal(boxNamesOf("staves"), "staves");
});

/** Six measures, and what starts at each: "M", "S", "MS" or "-", a movement
    or section with its name. */
const sixMeasures = () => {
  const pages = [
    editPage(
      [0, 1, 2, 3, 4, 5].map((i) =>
        editZone(box(100 * i, 0, 100 * i + 100, 100)),
      ),
    ),
  ];
  renumber(pages);
  return pages;
};
const startsOf = (pages: EditPage[]) =>
  pages[0].zones
    .map((zone, z) => {
      const movement = startsMovement(pages, 0, z)
        ? `M${zone.mdivName ? `(${zone.mdivName})` : ""}`
        : "";
      const section = startsSection(pages, 0, z)
        ? `S${zone.sectionName ? `(${zone.sectionName})` : ""}`
        : "";
      return movement + section || "-";
    })
    .join(" ");

test("a movement and a section start at a measure independently of each other", () => {
  const pages = sixMeasures();
  // The first measure always starts the first movement; its section is free.
  assert.equal(setMovement(pages, 0, 0, false), false);
  assert.equal(startsOf(pages), "M - - - - -");
  assert.equal(setSection(pages, 0, 0, true), true);
  assert.equal(setSection(pages, 0, 0, true), false);
  assert.equal(startsOf(pages), "MS - - - - -");
  // A section that becomes a movement start as well stays one.
  setSection(pages, 0, 3, true);
  pages[0].zones[3].sectionName = "Trio";
  setMovement(pages, 0, 3, true);
  pages[0].zones[3].mdivName = "Menuetto";
  assert.equal(startsOf(pages), "MS - - M(Menuetto)S(Trio) - -");
  assert.deepEqual(
    pages[0].zones.map((z) => z.label),
    ["1", "2", "3", "1", "2", "3"],
  );
  setMovement(pages, 0, 3, false);
  assert.equal(startsOf(pages), "MS - - S(Trio) - -");
  assert.equal(pages[0].zones[3].mdivName, undefined);
  setMovement(pages, 0, 3, true);
  setSection(pages, 0, 3, false);
  assert.equal(startsOf(pages), "MS - - M - -");
  assert.equal(pages[0].zones[3].sectionName, undefined);
});

test("a later section implies the movement's first one until it is taken back", () => {
  const pages = sixMeasures();
  setSection(pages, 0, 2, true);
  assert.equal(startsOf(pages), "MS - S - - -");
  assert.equal(sectionImplied(pages, 0, 0), true);
  assert.equal(setSection(pages, 0, 0, false), false);
  // Without a name it goes with the later one, with a name it stays.
  setSection(pages, 0, 2, false);
  assert.equal(startsOf(pages), "M - - - - -");
  setSection(pages, 0, 2, true);
  pages[0].zones[0].sectionName = "Allegro";
  setSection(pages, 0, 2, false);
  assert.equal(startsOf(pages), "MS(Allegro) - - - - -");
  assert.equal(sectionImplied(pages, 0, 0), false);
  // Also where a movement that starts there takes the later section away.
  setSection(pages, 0, 2, true);
  setMovement(pages, 0, 2, true);
  assert.equal(startsOf(pages), "MS(Allegro) - MS - - -");
  setSection(pages, 0, 0, false);
  assert.equal(startsOf(pages), "M - MS - - -");
});

test("the piece's first measure starts the first movement also after a page without measures", () => {
  const pages = [
    editPage([]),
    editPage([editZone(box(0, 0, 100, 100))]),
    editPage([]),
    editPage([editZone(box(0, 0, 100, 100)), editZone(box(100, 0, 200, 100))]),
  ];
  assert.equal(setMovement(pages, 1, 0, false), false);
  assert.equal(setSection(pages, 3, 0, true), true);
  assert.equal(sectionImplied(pages, 1, 0), true);
  pages[1].zones[0].sectionName = "Intro";
  assert.equal(setSection(pages, 3, 0, false), true);
  assert.equal(startsSection(pages, 1, 0), true);
  assert.equal(startsMovement(pages, 3, 0), false);
});

test("a first section keeps its switch and its name when a second one comes and goes", () => {
  // Set by hand without a name.
  const plain = sixMeasures();
  setSection(plain, 0, 0, true);
  setSection(plain, 0, 3, true);
  setSection(plain, 0, 3, false);
  assert.equal(startsOf(plain), "MS - - - - -");
  // Named, with the work saved and read again while there are two.
  const named = sixMeasures();
  setSection(named, 0, 0, true);
  named[0].zones[0].sectionName = "Allegro";
  setSection(named, 0, 3, true);
  const read = editPagesFrom({
    model: parseFacsimileMei(
      buildFacsimileMei(
        { headXml: "<meiHead></meiHead>", pages: toPageModels(named, false) },
        { withBreaks: true },
      ),
    ),
    regions: [[]],
    imageUrls: [""],
  });
  assert.equal(startsOf(read), "MS(Allegro) - - S - -");
  setSection(read, 0, 3, false);
  assert.equal(startsOf(read), "MS(Allegro) - - - - -");
});

test("a movement start taken back or moved leaves no mark of a first section behind", () => {
  const pages = sixMeasures();
  setMovement(pages, 0, 2, true);
  setSection(pages, 0, 2, true);
  pages[0].zones[2].sectionName = "Trio";
  assert.equal(pages[0].zones[2].firstSection, true);
  // The section is a start of its own and stays one, as a later section.
  setMovement(pages, 0, 2, false);
  assert.equal(pages[0].zones[2].firstSection, undefined);
  assert.equal(startsOf(pages), "MS - S(Trio) - - -");
  // Moved to the next measure, nothing stays at the old one.
  setSection(pages, 0, 2, false);
  setMovement(pages, 0, 3, true);
  assert.equal(startsOf(pages), "M - - M - -");
  assert.ok(pages[0].zones.every((zone) => !zone.firstSection));
});

test("a movement start taken back leaves its sections to the movement before", () => {
  const pages = sixMeasures();
  setMovement(pages, 0, 2, true);
  setSection(pages, 0, 4, true);
  assert.equal(startsOf(pages), "M - MS - S -");
  // The section only implied at its start goes with it.
  setMovement(pages, 0, 2, false);
  assert.equal(startsOf(pages), "MS - - - S -");
  setMovement(pages, 0, 2, true);
  setMovement(pages, 0, 2, false);
  assert.equal(startsOf(pages), "MS - - - S -");
  // Named or switched on, it stays.
  setMovement(pages, 0, 2, true);
  pages[0].zones[2].sectionName = "Trio";
  setMovement(pages, 0, 2, false);
  assert.equal(startsOf(pages), "MS - S(Trio) - S -");
  setSection(pages, 0, 2, false);
  setSection(pages, 0, 2, true);
  setMovement(pages, 0, 2, true);
  setMovement(pages, 0, 2, false);
  assert.equal(startsOf(pages), "MS - S - S -");
  setMovement(pages, 0, 3, true);
  assert.equal(startsOf(pages), "MS - S MS S -");
  // A movement without sections leaves nothing.
  setSection(pages, 0, 4, false);
  setSection(pages, 0, 3, false);
  setMovement(pages, 0, 3, false);
  assert.equal(startsOf(pages), "MS - S - - -");
});
