// The way through the score definition edited in the score (score-walk.svelte.ts):
// the pages of the movement, with the page view replaced by a plain object.

import "./svelte-modules.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

import type { ScoreWalkHost } from "../setup/score-walk.svelte.ts";

const { ScoreWalk } = await import("../setup/score-walk.svelte.ts");
const { flushSync } = await import("svelte");
const { SvelteMap } = await import("svelte/reactivity");
const { effect_root } = (await import(
  // @ts-expect-error Svelte's own entry point for the $effect.root rune.
  "svelte/internal/client"
)) as { effect_root: (run: () => void) => () => void };

/** A walk through movement `own` (from 0) of those that start on the pages
    `starts` (from 1) of a piece of `count` pages with a measure each. */
function walkThrough(starts: number[], own: number, count: number) {
  const pages = Array.from({ length: count }, (_, p) => ({
    zones: [{ label: `${p + 1}` }],
  }));
  const place = (measure: number) => ({
    measure,
    label: `${measure + 1}`,
    at: { page: measure, zone: 0 },
  });
  const view = new SvelteMap<string, unknown>([
    ["page", 0],
    ["selected", null],
    ["problems", []],
  ]);
  const changes = {
    pages: {
      view: { desk: {} },
      ed: { clear: () => view.set("selected", null) },
    },
    get enlarged() {
      return view.get("selected") !== null;
    },
    get shownPages() {
      return this.enlarged ? [] : [view.get("page") as number];
    },
    get page() {
      return view.get("page") as number;
    },
    get lastPage() {
      return view.get("page") as number;
    },
    get selected() {
      return view.get("selected") as ReturnType<typeof place> | null;
    },
    async openPage(p: number, at?: ReturnType<typeof place>) {
      view.set("selected", at ?? null).set("page", p);
    },
    async showPage(p: number) {
      view.set("page", p);
    },
    async select(at: ReturnType<typeof place>) {
      view.set("page", at.at.page).set("selected", at);
    },
    async showAnchorFor(c: { page: string }) {
      view.set("page", Number(c.page) - 1);
    },
  };
  const staves: [number, number?][] = [];
  const removed: number[] = [];
  const host = {
    model: () => ({ pages }),
    defs: () => ({
      movements: starts.map((p) => ({ ...place(p - 1) })),
      inForm: own,
      definitionOf: () => ({ staves: [1, 2], groups: [] }),
      changes: [{ movement: 0 }],
      placeAt: place,
      get problems() {
        return view.get("problems");
      },
    }),
    changes: () => changes,
    surface: () => ({
      close() {},
      select: (a: number, b?: number) => staves.push([a, b]),
      removeChange: (measure: number) => removed.push(measure),
    }),
    showPages() {},
    closeSheet() {},
  } as unknown as ScoreWalkHost;
  let walk!: InstanceType<typeof ScoreWalk>;
  const stop = effect_root(() => {
    walk = new ScoreWalk(host);
  });
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    flushSync();
  };
  return {
    walk,
    view,
    staves,
    removed,
    stop,
    settle,
    start: async () => {
      walk.load({ key: null, stamp: "", shown: false });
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

test("Next leads through the pages of the movement, from its opening", async () => {
  const { walk, view, start, next, stop } = walkThrough([1, 3], 1, 4);
  await start();
  assert.deepEqual(view.get("selected"), {
    measure: 2,
    label: "3",
    at: { page: 2, zone: 0 },
  });
  const labels: (string | null)[] = [];
  for (let i = 0; i < 12 && walk.next; i++) labels.push(await next());
  assert.deepEqual(labels, ["whole page 3", "page 4"]);
  assert.equal(walk.next, null);
  assert.equal(walk.counts, "2 staves · no changes");
  assert.equal(walk.movement?.label, "Movement 2");
  stop();
});

test("a comment leads to the staves or the measure it names", async () => {
  const { walk, view, staves, start, settle, stop } = walkThrough([1, 3], 0, 4);
  await start();
  await walk.showAnchorFor({
    page: "2",
    measure_start: "",
    body: "Staves 1–2 (brace): no",
  });
  await settle();
  assert.deepEqual(staves, [[0, 1]]);
  assert.equal((view.get("selected") as { measure: number }).measure, 0);
  await walk.showAnchorFor({ page: "2", measure_start: "2", body: "Key?" });
  await settle();
  assert.equal(view.get("page"), 1);
  stop();
});

test("Show goes to what the submission is refused for, Remove then takes a change without values away", async () => {
  const { walk, view, removed, start, settle, stop } = walkThrough(
    [1, 3],
    1,
    4,
  );
  await start();
  const problem = { measure: 3, part: "changes", text: "Measure 4" };
  view.set("problems", [{ ...problem, fix: "remove" }]);
  assert.equal(walk.solve?.label, "Show");
  walk.solve?.go();
  await settle();
  assert.equal((view.get("selected") as { measure: number }).measure, 3);
  assert.deepEqual(removed, []);
  assert.equal(walk.solve?.label, "Remove");
  walk.solve?.go();
  assert.deepEqual(removed, [3]);
  view.set("problems", [problem]);
  assert.equal(walk.solve, undefined);
  stop();
});
