import { test } from "node:test";
import assert from "node:assert/strict";
import { NO_INSTRUMENTS } from "../instrument-naming.ts";
import type { OmrPipeline } from "../omr-client.ts";
import type { EditPage, Layer } from "../zones/edit-pages.ts";
import {
  draftInput,
  firstUnseen,
  layoutSubmission,
  lookAt,
  pagesWord,
  rawLayoutRecord,
  submitBlock,
  wrongSteps,
  type SubmitState,
  type ZoneWork,
} from "../zones/submission.ts";

const model = { name: "layout", version: "1" } as unknown as OmrPipeline;

const page = (
  image: string,
  boxes: { zones?: number; staves?: number } = {},
): EditPage => ({
  image,
  width: 100,
  height: 100,
  url: "",
  failed: false,
  zones: Array.from({ length: boxes.zones ?? 0 }, (_, i) => ({
    box: { ulx: i * 10, uly: 0, lrx: i * 10 + 10, lry: 10 },
    override: null,
    label: String(i + 1),
    sb: false,
    sbOverride: null,
    pickup: false,
  })),
  staves: Array.from({ length: boxes.staves ?? 0 }, (_, i) => ({
    box: { ulx: 0, uly: i * 20, lrx: 100, lry: i * 20 + 10 },
  })),
  grandstaves: [],
  regions: [],
});

const seen = (s: Partial<Record<Layer, number[]>> = {}) => ({
  staves: [],
  grandstaves: [],
  measures: [],
  ...s,
});

const state = (s: Partial<SubmitState>): SubmitState => ({
  omr: false,
  naming: false,
  // Of an OMR-prepared piece the staff naming's or the staff layout's steps.
  steps: !s.omr ? [] : s.naming ? [4] : [1, 2],
  pages: [],
  seen: seen(),
  named: NO_INSTRUMENTS,
  shownNamed: NO_INSTRUMENTS,
  namingModels: [],
  runningKey: null,
  recognisedKey: "",
  staffKey: "",
  ...s,
});

const work = (w: Partial<ZoneWork>): ZoneWork => ({
  omr: false,
  naming: false,
  pages: [],
  rawLayouts: {},
  named: NO_INSTRUMENTS,
  recognition: null,
  ...w,
});

test("pagesWord names one page or several", () => {
  assert.equal(pagesWord([0]), "page 1");
  assert.equal(pagesWord([1, 3]), "pages 2, 4");
});

test("lookAt names what is still to be looked at", () => {
  assert.equal(lookAt([]), null);
  assert.equal(lookAt([1]), "Look at page 2 before submitting.");
  assert.equal(
    lookAt([1, 2], "going on"),
    "Look at pages 2, 3 before going on.",
  );
});

test("a measure correction waits for every page with measures to be shown", () => {
  const pages = [page("a", { zones: 2 }), page("b"), page("c", { zones: 1 })];
  assert.equal(
    submitBlock(state({ pages, seen: seen({ measures: [0] }) })),
    "Look at page 3 before submitting.",
  );
  assert.equal(
    submitBlock(state({ pages, seen: seen({ measures: [0, 2] }) })),
    null,
  );
});

test("firstUnseen leads to the first page not shown, step by step", () => {
  const pages = [
    page("a", { zones: 1, staves: 1 }),
    page("b", { zones: 1, staves: 1 }),
  ];
  assert.deepEqual(
    firstUnseen(state({ pages, seen: seen({ measures: [0] }) })),
    { page: 1, step: null },
  );
  assert.deepEqual(
    firstUnseen(state({ omr: true, pages, seen: seen({ staves: [1] }) })),
    { page: 0, step: 1 },
  );
  assert.equal(
    firstUnseen(state({ omr: true, pages, seen: seen({ staves: [0, 1] }) })),
    null,
  );
});

test("a correction with a box outside the piece's regions is not submitted", () => {
  const pages = [page("a", { zones: 2, staves: 1 })];
  // The second measure (10-20) lies outside.
  pages[0].regions = [{ ulx: 0, uly: 0, lrx: 9, lry: 100 }];
  const all = seen({ staves: [0], grandstaves: [0], measures: [0] });
  assert.match(
    submitBlock(state({ pages, seen: all })) ?? "",
    /^Remove the boxes outside this piece on page 1 before/,
  );
  assert.match(
    submitBlock(state({ omr: true, pages, seen: all })) ?? "",
    /outside this piece on page 1 in step 1 before/,
  );
  pages[0].regions = [{ ulx: 0, uly: 0, lrx: 100, lry: 100 }];
  assert.equal(submitBlock(state({ pages, seen: all })), null);
});

test("the staff layout asks for its own steps and for staves on every page with measures", () => {
  const steps = { omr: true };
  const pages = [page("a", { zones: 2, staves: 1 }), page("b", { zones: 1 })];
  assert.equal(
    submitBlock(state({ ...steps, pages })),
    "Look at page 1 in step 1 before submitting.",
  );
  const shown = seen({ staves: [0], grandstaves: [0] });
  assert.equal(
    submitBlock(state({ ...steps, pages, seen: shown })),
    "Page 2 has measures but no staff boxes. Draw the staff boxes before submitting.",
  );
  assert.equal(
    submitBlock(state({ ...steps, pages: [pages[0]], seen: shown })),
    null,
  );
  // The measure correction of the same piece looks at the measures only.
  assert.equal(
    submitBlock(state({ omr: true, steps: [3], pages: [pages[1]] })),
    "Look at page 1 before submitting.",
  );
});

test("a staff layout waits for each step's pages, then for measures on every page with staves", () => {
  const pages = [page("a", { staves: 2 }), page("b", { staves: 1, zones: 1 })];
  assert.equal(
    submitBlock(state({ omr: true, pages, seen: seen({ staves: [0] }) })),
    "Look at page 2 in step 1 before submitting.",
  );
  assert.equal(
    submitBlock(
      state({
        omr: true,
        pages,
        seen: seen({ staves: [0, 1], measures: [1] }),
      }),
    ),
    "Page 1 has staff boxes but no measures. Delete the staff boxes before submitting.",
  );
});

test("a staff layout is not submitted with two boxes on one staff", () => {
  const twice = page("a", { staves: 2, zones: 1 });
  const all = seen({ staves: [0], measures: [0] });
  const block = () =>
    submitBlock(state({ omr: true, pages: [twice], seen: all }));
  const [first, second] = twice.staves;
  first.box = { ulx: 100, uly: 100, lrx: 900, lry: 160 };
  second.box = { ulx: 500, uly: 105, lrx: 800, lry: 150 };
  assert.equal(
    block(),
    "Page 1 has two boxes on one staff (staves 1 and 2). Delete one of them before submitting.",
  );
  second.box = { ulx: 100, uly: 150, lrx: 900, lry: 210 };
  assert.equal(block(), null);
});

test("wrongSteps: the steps of a staff layout whose boxes block the submission", () => {
  const steps = [1, 2];
  const good = page("a", { staves: 1, zones: 1 });
  assert.deepEqual(wrongSteps({ steps, pages: [good] }), []);
  // Pages not looked at yet are no error; missing staves are one.
  assert.deepEqual(
    wrongSteps({ steps, pages: [good, page("b", { zones: 1 })] }),
    [1],
  );
  const outside = page("a", { staves: 1, zones: 1 });
  outside.regions = [{ ulx: 0, uly: 0, lrx: 100, lry: 50 }];
  outside.grandstaves = [{ box: { ulx: 0, uly: 60, lrx: 100, lry: 90 } }];
  assert.deepEqual(wrongSteps({ steps, pages: [outside] }), [2]);
  // The measure correction of the same piece has no staff boxes to correct.
  assert.deepEqual(
    wrongSteps({ steps: [3], pages: [page("b", { zones: 1 })] }),
    [],
  );
});

test("a staff naming waits for the other systems and the transcription", () => {
  const pages = [page("a", { staves: 1, zones: 1 })];
  const all = seen({ staves: [0], measures: [0] });
  const base = { omr: true, naming: true, pages, seen: all };
  assert.equal(
    submitBlock(state(base)),
    "Name the other systems (Other systems) before submitting.",
  );
  const fixed = { ...NO_INSTRUMENTS, fixed: true };
  assert.equal(
    submitBlock(state({ ...base, named: fixed, runningKey: "k" })),
    "Wait until the staves are transcribed before submitting.",
  );
  assert.equal(
    submitBlock(state({ ...base, named: fixed, staffKey: "k" })),
    "The staves have to be transcribed before submitting.",
  );
  assert.equal(
    submitBlock(
      state({ ...base, named: fixed, staffKey: "k", recognisedKey: "k" }),
    ),
    null,
  );
});

test("the raw layouts go with the work only when every page was detected", () => {
  const pages = [page("a"), page("b")];
  const layout = { annotations: [] };
  assert.equal(
    rawLayoutRecord(work({ pages, rawLayouts: { 0: layout } }), model),
    undefined,
  );
  const record = rawLayoutRecord(
    work({ pages, rawLayouts: { 0: layout, 1: layout } }),
    model,
  );
  assert.deepEqual(
    record?.pages.map((p) => p.image),
    ["a", "b"],
  );
});

test("the draft of a measure correction holds only its pages; an OMR-prepared piece's marks the layout", () => {
  const pages = [page("a", { zones: 1, staves: 1 })];
  const plain = draftInput(work({ pages }), model);
  assert.deepEqual(Object.keys(plain), ["pages"]);
  assert.equal(plain.pages?.[0].staves, undefined);
  const layout = draftInput(work({ omr: true, pages }), model);
  assert.deepEqual(Object.keys(layout), ["pages", "layout", "rawLayout"]);
  assert.equal(layout.layout, true);
  assert.equal(layout.pages?.[0].staves?.length, 1);
  const named = draftInput(work({ omr: true, naming: true, pages }), model);
  assert.deepEqual(named.instruments, NO_INSTRUMENTS);
});

test("a layout correction's submission carries its pages and raw layout", () => {
  const pages = [page("a", { zones: 1 })];
  const input = layoutSubmission(work({ omr: true, pages }), model);
  assert.deepEqual(Object.keys(input), ["pages", "layout"]);
  assert.equal(input.layout, undefined);
});
