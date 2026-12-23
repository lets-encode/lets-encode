import { test } from "node:test";
import assert from "node:assert/strict";

import {
  correctedLayoutJson,
  grandStaffSpans,
  layoutBoxes,
  layoutInstruments,
  layoutRecord,
  layoutSource,
  pageSystems,
  shortStaves,
  withDetectedStaves,
  staffCrops,
  withCorrectedLayout,
} from "../omr-layout.ts";
import {
  buildFacsimileMei,
  parseFacsimileMei,
  sortReadingOrder,
  type PageModel,
} from "../mei-facsimile.ts";

// The category ids the layout model uses (layout.json's `categories`).
const categories = [
  { id: 0, name: "staff" },
  { id: 2, name: "grandstaff" },
  { id: 3, name: "system" },
  { id: 4, name: "staffMeasure" },
  { id: 6, name: "systemMeasure" },
];

test("systemMeasure boxes become measures, staff boxes staves, grandstaff boxes grand staves; other categories are ignored", () => {
  const layout = {
    categories,
    images: [{ id: 0, width: 1000, height: 1500, file_name: "image.jpg" }],
    annotations: [
      {
        category_id: 6,
        bbox: [100.4, 200.6, 300, 120] as [number, number, number, number],
      },
      {
        category_id: 0,
        bbox: [90, 210, 800, 40] as [number, number, number, number],
      },
      {
        category_id: 3,
        bbox: [80, 190, 850, 150] as [number, number, number, number],
      },
      {
        category_id: 4,
        bbox: [100, 210, 300, 40] as [number, number, number, number],
      },
      {
        category_id: 2,
        bbox: [80, 190, 850, 150] as [number, number, number, number],
      },
    ],
  };
  assert.deepEqual(layoutBoxes(layout, { width: 1000, height: 1500 }), {
    measures: [{ ulx: 100, uly: 201, lrx: 400, lry: 321 }],
    staves: [{ ulx: 90, uly: 210, lrx: 890, lry: 250 }],
    grandstaves: [{ ulx: 80, uly: 190, lrx: 930, lry: 340 }],
  });
});

test("boxes are scaled to the page when the document declares another image size, and clamped", () => {
  const layout = {
    categories,
    images: [{ width: 500, height: 750 }],
    annotations: [
      {
        category_id: 6,
        bbox: [400, 700, 200, 100] as [number, number, number, number],
      },
      // No area once clamped to the page: dropped.
      {
        category_id: 0,
        bbox: [500, 10, 50, 20] as [number, number, number, number],
      },
    ],
  };
  assert.deepEqual(layoutBoxes(layout, { width: 1000, height: 1500 }), {
    measures: [{ ulx: 800, uly: 1400, lrx: 1000, lry: 1500 }],
    staves: [],
    grandstaves: [],
  });
});

type Bbox = [number, number, number, number];
const annotated = (category_id: number, bboxes: Bbox[]) =>
  bboxes.map((bbox) => ({ category_id, bbox }));

test("a system whose measures come back several times takes them from the boxes per staff, other systems keep theirs", () => {
  // Three staves with two measures; on one staff they are read as one.
  const perStaff: Bbox[] = [
    [100, 100, 700, 40],
    [100, 200, 300, 40],
    [404, 200, 396, 40],
    [102, 300, 298, 40],
    [400, 300, 400, 40],
    [101, 400, 300, 40],
    [402, 400, 398, 40],
  ];
  const layout = (boxes: Bbox[]) => ({
    categories,
    annotations: [
      ...annotated(6, [
        [100, 100, 300, 240],
        [110, 200, 295, 240],
        [400, 100, 400, 340],
        [100, 600, 350, 140],
        [450, 600, 350, 140],
      ]),
      ...annotated(4, boxes),
      // The second system's boxes per staff.
      ...annotated(4, [
        [100, 600, 340, 40],
        [460, 600, 340, 40],
      ]),
    ],
  });
  const page = { width: 1000, height: 1500 };
  const measures = [
    { ulx: 101, uly: 100, lrx: 400, lry: 440 },
    { ulx: 402, uly: 100, lrx: 800, lry: 440 },
    { ulx: 100, uly: 600, lrx: 450, lry: 740 },
    { ulx: 450, uly: 600, lrx: 800, lry: 740 },
  ];
  assert.deepEqual(
    sortReadingOrder(layoutBoxes(layout(perStaff), page).measures),
    measures,
  );
  assert.deepEqual(
    sortReadingOrder(
      layoutBoxes(layout([...perStaff].reverse()), page).measures,
    ),
    measures,
  );
});

test("measures that come back several times are kept when there are no boxes per staff", () => {
  const layout = {
    categories,
    annotations: annotated(6, [
      [100, 100, 300, 240],
      [110, 200, 295, 240],
    ]),
  };
  assert.equal(
    layoutBoxes(layout, { width: 1000, height: 1500 }).measures.length,
    2,
  );
});

test("of several boxes on one staff the one with the highest confidence is kept", () => {
  const staff = (bbox: Bbox, score: number) => ({
    category_id: 0,
    bbox,
    score,
  });
  const layout = {
    categories,
    annotations: [
      staff([100, 90, 700, 50], 0.38),
      staff([100, 100, 740, 40], 0.84),
      // The next staff, and two halves of the one after it.
      staff([100, 145, 740, 40], 0.37),
      staff([100, 200, 380, 40], 0.5),
      staff([470, 200, 370, 40], 0.6),
      staff([420, 298, 400, 44], 0.28),
      staff([100, 300, 740, 40], 0.81),
    ],
  };
  assert.deepEqual(
    layoutBoxes(layout, { width: 1000, height: 1500 }).staves.map((b) => [
      b.ulx,
      b.uly,
    ]),
    [
      [100, 100],
      [100, 145],
      [100, 200],
      [470, 200],
      [100, 300],
    ],
  );
});

test("a layout without annotations or categories is an empty page", () => {
  assert.deepEqual(layoutBoxes({}, { width: 10, height: 10 }), {
    measures: [],
    staves: [],
    grandstaves: [],
  });
});

test("staffCrops grows each staff by its height times the margin, clamped to the page", () => {
  assert.deepEqual(
    staffCrops(
      [
        { ulx: 100, uly: 50, lrx: 900, lry: 110 },
        { ulx: 100, uly: 500, lrx: 900, lry: 560 },
      ],
      { width: 1000, height: 600 },
    ),
    [
      { ulx: 46, uly: 0, lrx: 954, lry: 164 },
      { ulx: 46, uly: 446, lrx: 954, lry: 600 },
    ],
  );
});

// A measure zone; `start` marks the first measure of a system.
const zone = (uly: number, lry: number, ulx: number, start = false) => ({
  box: { ulx, uly, lrx: ulx + 500, lry },
  label: "",
  pb: false,
  sb: start,
});
const staff = (uly: number) => ({ ulx: 0, uly, lrx: 1000, lry: uly + 60 });

test("pageSystems groups staves by the systems of measure zones, whatever their staff count", () => {
  // System 1 (100–400) holds three staves, system 2 (600–800) two; one staff
  // box lies on no system, one straddles the gap but overlaps system 2 more.
  const page = {
    zones: [
      zone(100, 400, 0, true),
      zone(100, 400, 500),
      zone(600, 800, 0, true),
      zone(600, 800, 500),
    ],
    staves: [
      staff(700),
      staff(300),
      staff(120),
      staff(210),
      staff(560),
      staff(900),
    ],
  };
  const { systems, unplaced } = pageSystems(page);
  assert.deepEqual(
    systems.map((system) => system.map((s) => s.uly)),
    [
      [120, 210, 300],
      [560, 700],
    ],
  );
  assert.equal(unplaced, 1);
});

test("pageSystems puts a staff beside measure boxes drawn too short on their system, not one between two", () => {
  // The measure boxes of system 1 reach neither its first nor its last staff.
  const zones = [zone(200, 280, 0, true), zone(900, 1200, 0, true)];
  const at = (...ulys: number[]) =>
    pageSystems({ zones, staves: ulys.map(staff) });
  assert.deepEqual(
    at(100, 210, 320, 950).systems.map((s) => s.map((b) => b.uly)),
    [[100, 210, 320], [950]],
  );
  assert.equal(at(560).unplaced, 1);
});

test("withDetectedStaves gives pages without staff boxes those of the layout record in the piece's regions", () => {
  const page = {
    image: "img/1.jpg",
    width: 1000,
    height: 1000,
    zones: [zone(0, 400, 0, true)],
  };
  const record = JSON.stringify(
    layoutRecord({ name: "m", version: "1" } as never, [
      {
        image: "img/1.jpg",
        layout: {
          categories: [
            { id: 1, name: "staff" },
            { id: 2, name: "grandstaff" },
          ],
          annotations: [
            { category_id: 1, bbox: [0, 200, 900, 50] },
            { category_id: 1, bbox: [0, 100, 900, 50] },
            { category_id: 1, bbox: [0, 800, 900, 50] },
            { category_id: 2, bbox: [0, 100, 900, 150] },
          ],
        },
      },
    ]),
  );
  const regions = [[{ ulx: 0, uly: 0, lrx: 1000, lry: 500 }]];
  const [filled] = withDetectedStaves([page], record, regions);
  assert.deepEqual(
    filled.staves?.map((s) => s.uly),
    [100, 200],
  );
  assert.equal(filled.grandstaves?.length, 1);
  // Boxes corrected already stay.
  const own = { ...page, staves: [staff(10)] };
  assert.deepEqual(withDetectedStaves([own], record, regions), [own]);
  assert.deepEqual(withDetectedStaves([page], null, regions), [page]);
});

test("pageSystems keeps a system without staves in its place", () => {
  // Three systems; the staves of the first are missing.
  const page = {
    zones: [
      zone(0, 200, 0, true),
      zone(300, 500, 0, true),
      zone(600, 800, 0, true),
    ],
    staves: [staff(320), staff(420), staff(620), staff(720)],
  };
  assert.deepEqual(
    pageSystems(page).systems.map((system) => system.map((s) => s.uly)),
    [[], [320, 420], [620, 720]],
  );
  assert.deepEqual(pageSystems({ zones: [], staves: [staff(0)] }), {
    systems: [],
    measures: [],
    unplaced: 1,
  });
});

test("a staff box that covers fewer measures than its system is named", () => {
  const zone = (ulx: number, uly: number, sb = false) => ({
    box: { ulx, uly, lrx: ulx + 100, lry: uly + 200 },
    label: "",
    pb: false,
    sb,
  });
  const box = (ulx: number, uly: number, lrx: number) => ({
    ulx,
    uly,
    lrx,
    lry: uly + 40,
  });
  const page = {
    zones: [
      ...[0, 100, 200].map((x) => zone(x, 0)),
      ...[0, 100, 200, 300].map((x) => zone(x, 300, x === 0)),
    ],
    staves: [
      box(0, 20, 300),
      // A little over the edges at both ends.
      box(80, 320, 320),
      box(-10, 420, 390),
      box(120, 120, 300),
    ],
  };
  assert.deepEqual(shortStaves(page), [
    { staff: 3, covers: { from: 1, to: 3 }, system: { from: 0, to: 3 } },
    { staff: 1, covers: { from: 4, to: 6 }, system: { from: 3, to: 7 } },
  ]);
});

test("layoutRecord marks the raw layouts as uncorrected and names the model", () => {
  const layout = {
    categories,
    images: [{ width: 10, height: 10 }],
    annotations: [],
  };
  const record = layoutRecord({ name: "dvorak-ola", version: "2.0" }, [
    { image: "img/01.jpg", layout },
  ]);
  assert.equal(record.corrected, false);
  assert.deepEqual(record.model, { name: "dvorak-ola", version: "2.0" });
  assert.match(record.note, /not corrected/);
  assert.deepEqual(record.pages, [{ image: "img/01.jpg", layout }]);
  assert.match(record.detected!, /^\d{4}-\d{2}-\d{2}$/);
});

test("the corrected layout names the layout model of its raw layout, and layoutSource reads it from either file", () => {
  const source = {
    model: { name: "dvorak-ola", version: "2.0" },
    detected: "2026-11-20",
  };
  const raw = JSON.stringify({
    ...layoutRecord(source.model, []),
    detected: source.detected,
  });
  assert.deepEqual(layoutSource(raw), source);
  const page: PageModel = {
    image: "img/01.jpg",
    width: 10,
    height: 10,
    zones: [],
  };
  const corrected = correctedLayoutJson([page], undefined, layoutSource(raw));
  assert.deepEqual(layoutSource(corrected), source);
  assert.equal(layoutSource(correctedLayoutJson([page])), null);
  assert.equal(layoutSource(null), null);
  // A record written without a date names the model with no day.
  const undated = JSON.stringify({ model: source.model, pages: [] });
  assert.deepEqual(layoutSource(undated), {
    model: source.model,
    detected: "",
  });
});

test("the corrected layout restores the tight measure boxes and the staff boxes a padded score leaves out", () => {
  const zone = (box: PageModel["zones"][number]["box"], pb: boolean) => ({
    box,
    label: "1",
    pb,
    sb: false,
  });
  const pages: PageModel[] = [
    {
      image: "img/01.jpg",
      width: 1000,
      height: 1400,
      zones: [
        zone({ ulx: 100, uly: 100, lrx: 500, lry: 300 }, true),
        zone({ ulx: 500, uly: 100, lrx: 900, lry: 300 }, false),
      ],
      staves: [{ ulx: 100, uly: 120, lrx: 900, lry: 180 }],
      grandstaves: [{ ulx: 90, uly: 110, lrx: 900, lry: 290 }],
    },
    { image: "img/02.jpg", width: 1000, height: 1400, zones: [] },
  ];
  const head = '<meiHead xml:id="h"><fileDesc xml:id="f"/></meiHead>';
  const parsed = parseFacsimileMei(
    buildFacsimileMei(
      { headXml: head, pages },
      { withBreaks: true, emptyMeasures: true, padZones: true },
    ),
  );
  assert.deepEqual(parsed.pages[0].zones[0].box, {
    ulx: 85,
    uly: 85,
    lrx: 515,
    lry: 315,
  });
  const restored = withCorrectedLayout(
    parsed.pages,
    correctedLayoutJson(pages),
  );
  assert.deepEqual(
    restored.map((pg) => pg.zones.map((z) => z.box)),
    pages.map((pg) => pg.zones.map((z) => z.box)),
  );
  assert.deepEqual(restored[0].staves, pages[0].staves);
  assert.deepEqual(restored[0].grandstaves, pages[0].grandstaves);
  assert.deepEqual(restored[1].staves, []);
});

test("named instruments and each staff box's score staff survive the corrected layout", () => {
  const pages: PageModel[] = [
    {
      image: "img/01.jpg",
      width: 1000,
      height: 1400,
      zones: [],
      staves: [
        { ulx: 100.4, uly: 120, lrx: 900, lry: 180, staff: "i1" },
        { ulx: 100, uly: 220, lrx: 900, lry: 280, staff: "i2-s1" },
        { ulx: 100, uly: 320, lrx: 900, lry: 380 },
      ],
      grandstaves: [],
    },
  ];
  const named = {
    instruments: [
      {
        id: "i1",
        name: "Voce",
        abbr: "",
        grand: false,
        parts: [],
        staves: [{ id: "i1", parts: [] }],
      },
      {
        id: "i2",
        name: "Pianoforte",
        abbr: "Pfte.",
        grand: true,
        parts: [],
        staves: [
          { id: "i2-s1", parts: [] },
          { id: "i2-s2", parts: [] },
        ],
      },
    ],
    groups: [],
    fixed: true,
  };
  const json = correctedLayoutJson(pages, named);
  assert.deepEqual(layoutInstruments(json), named);
  assert.deepEqual(withCorrectedLayout(pages, json)[0].staves, [
    { ulx: 100, uly: 120, lrx: 900, lry: 180, staff: "i1" },
    { ulx: 100, uly: 220, lrx: 900, lry: 280, staff: "i2-s1" },
    { ulx: 100, uly: 320, lrx: 900, lry: 380 },
  ]);
  const unnamed = correctedLayoutJson(pages);
  assert.equal(layoutInstruments(unnamed), null);
  assert.ok(!unnamed.includes('"instruments"'));
});

test("withCorrectedLayout refuses a file that does not match the score, or a missing one for a score with zones", () => {
  const page = (zones: number): PageModel => ({
    image: "img/01.jpg",
    width: 100,
    height: 100,
    zones: Array.from({ length: zones }, () => ({
      box: { ulx: 0, uly: 0, lrx: 10, lry: 10 },
      label: "1",
      pb: false,
      sb: false,
    })),
  });
  const json = correctedLayoutJson([page(2)]);
  assert.throws(
    () => withCorrectedLayout([page(1)], json),
    /Page 1: layout-corrected.json has 2 measure boxes, the score 1 measure zones/,
  );
  assert.throws(
    () => withCorrectedLayout([page(2), page(0)], json),
    /layout-corrected.json has 1 pages, the score 2/,
  );
  assert.throws(
    () => withCorrectedLayout([page(1)], null),
    /no layout-corrected.json/,
  );
  const empty = [page(0)];
  assert.equal(withCorrectedLayout(empty, null), empty);
});

test("grandStaffSpans joins the staves whose middles a grand-staff box holds", () => {
  const staff = (uly: number) => ({ ulx: 100, uly, lrx: 900, lry: uly + 60 });
  const system = [staff(100), staff(200), staff(300), staff(400)];
  assert.deepEqual(
    grandStaffSpans(system, [{ ulx: 90, uly: 280, lrx: 910, lry: 480 }]),
    [{ start: 3, end: 4 }],
  );
  // A box holding one staff, or none, joins nothing.
  assert.deepEqual(
    grandStaffSpans(system, [{ ulx: 90, uly: 90, lrx: 910, lry: 170 }]),
    [],
  );
});
