// The way through the score definition task (setup-walk.svelte.ts), with the
// editor and the page view it walks through replaced by plain objects.

import "./svelte-modules.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

import type { SetupWalkHost } from "../setup/setup-walk.svelte.ts";

const { SetupWalk } = await import("../setup/setup-walk.svelte.ts");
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
        get shownPages() {
          return view.get("shown")!;
        },
        showPage: (p: number) => view.set("shown", [p]),
      },
      ed: { clear() {} },
    },
    openPage: async () => void view.set("shown", []),
    get lastPage() {
      return view.get("shown")!.at(-1) ?? 0;
    },
    selected: null,
  };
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
    }),
    opened() {},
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
