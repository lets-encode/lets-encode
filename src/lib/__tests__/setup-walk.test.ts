// The way through the score definition task (setup-walk.svelte.ts), with the
// editor and the page view it walks through replaced by plain objects.

import "./svelte-modules.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

import type { SetupWalkHost } from "../setup/setup-walk.svelte.ts";

const { SetupWalk } = await import("../setup/setup-walk.svelte.ts");
const { stavesNamed } = await import("../setup/setup-text.ts");
const { flushSync } = await import("svelte");
const { SvelteMap } = await import("svelte/reactivity");
const { effect_root } = (await import(
  // @ts-expect-error Svelte's own entry point for the $effect.root rune.
  "svelte/internal/client"
)) as { effect_root: (run: () => void) => () => void };

/** A walk through segments of a measure each on the pages `pages` (from 1), those
    in `openings` (from 1) starting a movement. */
function walkThrough(pages: number[], openings: number[]) {
  const segments = pages.map((_, i) => ({
    id: `s${i + 1}`,
    kind: "mdiv",
    label: `Part ${i + 1}`,
    movement: "",
    from: i,
    to: i + 1,
  }));
  const model = {
    pages: Array.from({ length: Math.max(...pages) }, (_, p) => ({
      zones: pages.filter((page) => page === p + 1).map(() => ({})),
    })),
  };
  // What the desk shows, as PageView gives it: nothing right after a segment
  // was opened, until its page is drawn.
  const view = new SvelteMap<string, number[]>([["shown", []]]);
  const changes = {
    pages: {
      view: {
        get desk() {
          return walk.inChanges ? {} : null;
        },
      },
      ed: { clear() {} },
    },
    get shownPages() {
      return view.get("shown")!;
    },
    openPage: async () => void view.set("shown", []),
    showPage: async (p: number) => void view.set("shown", [p]),
    get lastPage() {
      return view.get("shown")!.at(-1) ?? 0;
    },
    selected: null,
  };
  // The segments opened, by the measure they start at.
  const opened: number[] = [];
  const preview = { pickedStaff: null as number | null };
  const host = {
    model: () => model,
    defs: () => ({
      segments,
      opens: (id: string) => openings.includes(Number(id.slice(1))),
      openMovement() {},
      changesIn: () => [],
      problem: null,
      summary: () => "",
    }),
    changes: () => changes,
    editor: () => ({
      anchorPage: null,
      goStep() {},
      model: { staves: [], groups: [] },
      preview,
    }),
    opened: (measure: number) => opened.push(measure),
    closeSheet() {},
  } as unknown as SetupWalkHost;
  let walk!: InstanceType<typeof SetupWalk>;
  const stop = effect_root(() => {
    walk = new SetupWalk(host);
  });
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    flushSync();
  };
  return {
    walk,
    stop,
    settle,
    opened,
    preview,
    start: async () => {
      walk.load({ key: null, stamp: "" });
      await settle();
    },
    next: async () => {
      const label = walk.next?.label ?? null;
      walk.next?.go();
      await settle();
      return label;
    },
  };
}

test("Next leads through the parts and pages of every segment", async () => {
  const { walk, start, next, stop } = walkThrough([1, 2, 3], [1, 3]);
  await start();
  assert.equal(walk.part, "staves");
  const labels: (string | null)[] = [];
  for (let i = 0; i < 12 && walk.next; i++) labels.push(await next());
  assert.deepEqual(labels, [
    "groups",
    "changes",
    "Part 2",
    "page 2",
    "Part 3",
    "groups",
    "changes",
  ]);
  assert.equal(walk.next, null);
  assert.equal(walk.steps.count, 3);
  stop();
});

test("a segment opened from the staves of another one counts its own staves as shown", async () => {
  const { walk, start, next, settle, stop } = walkThrough([1, 2], [1, 2]);
  await start();
  await next();
  await next();
  // Back to the staves of the first movement, then on.
  walk.goPart("staves");
  await settle();
  assert.equal(await next(), "Part 2");
  assert.equal(walk.part, "staves");
  assert.equal(await next(), "groups");
  assert.equal(await next(), "changes");
  assert.equal(walk.next, null);
  stop();
});

test("no page of a segment counts while the desk still shows the one before", async () => {
  const { walk, start, next, stop } = walkThrough([1, 2], []);
  await start();
  assert.equal(await next(), "page 1");
  assert.equal(await next(), "Part 2");
  assert.ok(!walk.steps.done(1));
  assert.equal(walk.next?.label, "page 2");
  // The first segment is done, and is not opened again.
  assert.equal(await next(), "page 2");
  assert.equal(walk.next, null);
  stop();
});

test("a segment says what of it was not seen yet", async () => {
  const { walk, start, next, stop } = walkThrough([1, 2], [1]);
  await start();
  assert.equal(walk.content("s1"), "groups not seen yet");
  await next();
  assert.equal(walk.content("s1"), "page 1 not seen yet");
  await next();
  assert.equal(walk.content("s1"), "");
  stop();
});

test("the staves a change request names are read from its text", () => {
  assert.deepEqual(stavesNamed("Staff 2 (Klavier): the name"), [2, 2]);
  assert.deepEqual(stavesNamed("Staves 2–3 (brace): no brace"), [2, 3]);
  assert.equal(stavesNamed("Staff names are missing"), null);
  assert.equal(stavesNamed("The staff 2: is wrong"), null);
});

test("choosing the open segment again changes nothing", async () => {
  const { walk, start, next, opened, stop } = walkThrough([1, 2], [1, 2]);
  await start();
  await next();
  assert.equal(walk.part, "groups");
  walk.openSegment(0);
  assert.equal(walk.part, "groups");
  assert.deepEqual(opened, [0]);
  walk.openSegment(1);
  assert.deepEqual(opened, [0, 1]);
  stop();
});

test("a request on a staff opens the staves of its movement", async () => {
  // Movement 1 has sections on the pages 1 and 2, movement 2 two on page 3.
  const { walk, start, preview, opened, stop } = walkThrough(
    [1, 2, 3, 3],
    [1, 3],
  );
  await start();
  const show = async (page: number) => {
    opened.length = 0;
    await walk.showStaves([2, 2], page);
    assert.equal(walk.part, "staves");
    assert.equal(preview.pickedStaff, 1);
    return walk.steps.open;
  };
  // The page of a later section leads to the movement's first segment.
  walk.openSegment(3);
  assert.equal(await show(2), 0);
  walk.openSegment(1);
  assert.equal(await show(2), 0);
  walk.openSegment(3);
  assert.equal(await show(3), 2);
  // The open segment is not opened anew.
  assert.equal(await show(3), 2);
  assert.deepEqual(opened, []);
  stop();
});

test("of two movements that begin on a page the open one is kept", async () => {
  const { walk, start, opened, stop } = walkThrough([1, 1, 2], [1, 2]);
  await start();
  walk.openSegment(1);
  opened.length = 0;
  await walk.showStaves([1, 1], 1);
  assert.equal(walk.steps.open, 1);
  assert.deepEqual(opened, []);
  // A page of the other movement alone leads there.
  walk.openSegment(0);
  await walk.showStaves([1, 1], 2);
  assert.equal(walk.steps.open, 1);
  stop();
});

test("a request on staves marks and opens the segment that Show leads to", async () => {
  // Movement 1 has sections on the pages 1 and 2, movement 2 starts on page 2.
  const { walk, start, stop } = walkThrough([1, 2, 2], [1, 3]);
  await start();
  const request = (body: string, measure_start = "") => ({
    page: "2",
    measure_start,
    body,
  });
  const staff = request("Staff 2 (Klavier): the name");
  assert.equal(walk.segmentFor(staff)?.id, "s1");
  // Without staves, or on a measure, it is the segment on the page.
  assert.equal(walk.segmentFor(request("The key is wrong"))?.id, "s2");
  assert.equal(walk.segmentFor(request(staff.body, "9"))?.id, "s2");

  // The task opens with it.
  walk.load({ key: null, stamp: "", noted: [walk.segmentFor(staff)!.id] });
  assert.equal(walk.segment?.id, "s1");

  for (const open of [2, 1, 0]) {
    walk.openSegment(open);
    const marked = walk.segmentFor(staff)?.id;
    await walk.showStaves([2, 2], 2);
    assert.equal(walk.segment?.id, marked);
  }
  stop();
});
