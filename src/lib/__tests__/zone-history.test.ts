// The undo history of the measure correction where a text field and a press on
// the page meet.

import "./svelte-modules.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

const { BoxEditor } = await import("../box-editor.svelte.ts");
const { ZonePages } = await import("../zones/zone-pages.svelte.ts");
type Item = { box: import("../mei-facsimile.ts").MeasureBox };
type Snapshot = import("../zones/zone-pages.svelte.ts").ZoneSnapshot;

test("a measure number typed before a press on the page is a step of its own", () => {
  const listeners = new Map<string, (e: PointerEvent) => void>();
  Object.assign(globalThis, {
    window: {
      addEventListener: (type: string, f: (e: PointerEvent) => void) =>
        listeners.set(type, f),
      removeEventListener() {},
    },
    getComputedStyle: () => ({ cursor: "" }),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  });
  const zone = (i: number) => ({
    box: { ulx: i * 100, uly: 0, lrx: i * 100 + 90, lry: 100 },
    label: String(i + 1),
    pb: i === 0,
    sb: false,
  });
  const model = new ZonePages({
    canEdit: () => true,
    commit: () => editor.commit(),
    segment: () => null,
  });
  model.load({
    model: {
      pages: [
        {
          image: "a",
          width: 1000,
          height: 1000,
          zones: [zone(0), zone(1), zone(2)],
        },
      ],
    },
    imageUrls: [""],
    regions: [[]],
    instruments: null,
  } as unknown as Parameters<typeof model.load>[0]);
  const surface = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000 }),
    setPointerCapture() {},
    style: {},
  } as unknown as Element;
  const editor = new BoxEditor<Item, Snapshot>({
    items: (p) => model.items(p, "measures"),
    box: (item) => item.box,
    page: (p) => model.pages[p],
    surface: () => surface,
    screenWidth: () => 1000,
    canEdit: () => true,
    canDraw: () => true,
    shown: () => true,
    touch: () => false,
    scope: () => "measures",
    add: (p, box) =>
      model.items(p, "measures")[model.addBox(p, "measures", box)],
    remove() {},
    minSize: () => 5,
    dropBelow: () => 8,
    nudge: { near: 2, far: 10 },
    changed: () => editor.commit(),
    snapshot: () => model.snapshot(),
    restore: (s) => model.restore(s),
  });
  editor.resetHistory();
  editor.listen();
  const event = (buttons: number) =>
    ({
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      buttons,
      clientX: 150,
      clientY: 50,
      target: {},
      shiftKey: false,
    }) as unknown as PointerEvent;
  const state = () =>
    model.pages[0].zones.map((z) => [z.override, z.pickup] as const);

  model.togglePickup(0, 2);
  editor.select(0, model.pages[0].zones[0]);
  model.setLabel(0, 0, "10");
  // The press on the next box comes first, then the field reports its change.
  editor.boxDown(event(1), 0, model.pages[0].zones[1]);
  editor.commit();
  listeners.get("pointerup")!(event(0));
  editor.undo();
  assert.deepEqual(state(), [
    [null, false],
    [null, false],
    [null, true],
  ]);
  editor.redo();
  assert.equal(model.pages[0].zones[0].override, "10");
  // A press beside the boxes does the same.
  model.setLabel(0, 0, "20");
  editor.pageDown(event(1), 0);
  editor.commit();
  listeners.get("pointerup")!(event(0));
  editor.undo();
  assert.equal(model.pages[0].zones[0].override, "10");
});
