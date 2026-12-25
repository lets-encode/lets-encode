// The score definition editor as a whole (score-editor.svelte.ts), without a
// page: the way to the pages out of the view that shows the score alone, and a
// score loaded again while a name is being typed.

import "./svelte-modules.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

import { parseFacsimileMei } from "../mei-facsimile.ts";
import { encodedPiece } from "../unit-pages/encoded-piece.ts";
import type { SetupInput } from "../setup/host.ts";

const page = Object.assign(new EventTarget(), {
  activeElement: null,
  querySelector: () => null,
});
Object.assign(globalThis, {
  document: page,
  window: Object.assign(new EventTarget(), {
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  }),
  HTMLInputElement: class {},
  requestAnimationFrame: (run: () => void) => setTimeout(run),
  cancelAnimationFrame: clearTimeout,
  matchMedia: () => ({ matches: false, addEventListener() {} }),
});

// Verovio's drawing is cleaned with the page's own parser: nothing is drawn here.
registerHooks({
  resolve: (specifier, context, next) =>
    specifier.endsWith("/verovio-render.ts")
      ? {
          url: "data:text/javascript,export const getVerovio = () => new Promise(() => {}); export const renderPage = () => '';",
          shortCircuit: true,
        }
      : next(specifier, context),
});

const { ScoreEditor } = await import("../setup/score-editor.svelte.ts");
const { flushSync } = await import("svelte");
const { effect_root, proxy } = (await import(
  // @ts-expect-error Svelte's own entry point for the $effect.root and $state runes.
  "svelte/internal/client"
)) as {
  effect_root: (run: () => void) => () => void;
  proxy: <T>(value: T) => T;
};

/** The editor on the piece of the unit page, entered by hand, in a tool column
    of `width`. */
async function open(width: number, movement = "mdiv-1") {
  const input = (): SetupInput => ({
    model: parseFacsimileMei(encodedPiece(2).score),
    imageUrls: ["", ""],
    hasNotation: false,
  });
  const held = proxy({ data: null as SetupInput | null });
  let editor!: InstanceType<typeof ScoreEditor>;
  const stop = effect_root(() => {
    editor = new ScoreEditor({
      data: () => held.data,
      canEdit: () => true,
      stavesFixed: () => false,
      taskId: () => "T",
      runner: {
        busy: false,
        log: { step() {}, detail() {} },
        run: <T>(work: () => T) => work(),
      },
      closeSheet() {},
    });
  });
  const settle = async () => {
    flushSync();
    await new Promise((resolve) => setTimeout(resolve, 20));
    flushSync();
  };
  const load = async () => {
    const d = (held.data = input());
    editor.load(d, { movement, fresh: true }, () => ({
      key: null,
      stamp: "",
      shown: false,
    }));
    await settle();
  };
  await load();
  editor.changes.pages.view.toolW = width;
  await settle();
  return { editor, load, settle, stop };
}

test("Next leads out of the score shown alone, to the page", async () => {
  const { editor, settle, stop } = await open(375);
  editor.show("score");
  await settle();
  assert.equal(editor.shown, "score");
  assert.match(editor.walk.next!.label, /page 1/);
  editor.walk.next!.go();
  await settle();
  assert.equal(editor.shown, "page");
  stop();
});

test("a comment and what the submission is refused for lead out of it too", async () => {
  const { editor, settle, stop } = await open(375);
  const leads = async (go: () => unknown) => {
    editor.show("score");
    await settle();
    await go();
    await settle();
    assert.notEqual(editor.shown, "score");
  };
  for (const measure_start of ["", "2"])
    await leads(() =>
      editor.walk.showAnchorFor({ page: "1", measure_start, body: "Key?" }),
    );
  await leads(() =>
    editor.walk.showAnchorFor({
      page: "1",
      measure_start: "",
      body: "Staff 1: no",
    }),
  );
  editor.changes.pages.ed.clear();
  editor.setup.model.setTime({ meterCount: "", meterUnit: "4", meterSym: "" });
  await settle();
  // The time signature that cannot be read opens with it.
  const button = () => editor.walk.solve?.label;
  await leads(() => editor.walk.solve?.go());
  const { choice } = editor.surface;
  assert.equal(choice?.kind === "time" && choice.scope, "all");
  assert.equal(button(), undefined);
  editor.surface.close();
  assert.equal(button(), "Show");
  stop();
});

test("a score loaded again takes nothing of a name being typed", async () => {
  const { editor, load, settle, stop } = await open(1000);
  const { surface, setup } = editor;
  const { model } = setup;
  const before = JSON.stringify([model.staves, model.groups]);
  surface.addStaff(model.staves.length);
  assert.ok(surface.choice?.kind === "name");
  surface.typeName(surface.choice.staff, "Klavier");
  await settle();
  await load();
  assert.equal(surface.choice, null);
  assert.equal(JSON.stringify([model.staves, model.groups]), before);
  stop();
});

test("a page left for another does not count as shown on the way there", async () => {
  const { editor, settle, stop } = await open(1200, "mdiv-2");
  const { changes } = editor;
  const { view } = changes.pages;
  changes.pages.ed.clear();
  await settle();
  const [first, last] = editor.walk.movement!.pages;
  assert.ok(last > first);
  // The desk stands at the second page, as an enlarged first one may leave it.
  const rowOf = (page: number) =>
    view.spreads.findIndex(({ pages }) => pages.includes(page));
  view.shownRows = [rowOf(last)];
  view.showPage = (page) => (view.shownRows = [rowOf(page)]);
  assert.deepEqual(changes.shownPages, [last]);
  const turned = changes.showPage(first);
  assert.deepEqual(changes.shownPages, []);
  await turned;
  assert.deepEqual(changes.shownPages, [first]);
  stop();
});
