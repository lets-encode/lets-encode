// The undo history of the score definition (setup-history.svelte.ts) over the
// form, the staff list, the groups and the changes of a piece with an uploaded
// encoding: every kind of edit is undone and redone, and what is submitted is
// what stands in the form.

import "./svelte-modules.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

import { alignEncoding } from "../encoding-merge.ts";
import { parseFacsimileMei } from "../mei-facsimile.ts";
import { newGroup } from "../setup/score-def.ts";
import type { EditedPlace } from "../setup/setup-history.svelte.ts";
import { encodedPiece } from "../unit-pages/encoded-piece.ts";
import type { EditPage } from "../zones/edit-pages.ts";

// The history listens to the text fields of the page.
class Field extends EventTarget {
  type = "text";
}
const page = Object.assign(new EventTarget(), { activeElement: null });
Object.assign(globalThis, { document: page, HTMLInputElement: Field });
const field = new Field();
/** Fire `type` as if it came from `target`, by default a text field. */
function fire(type: string, target: EventTarget = field) {
  const event = new Event(type);
  Object.defineProperty(event, "target", { value: target });
  page.dispatchEvent(event);
}

const { SetupModel } = await import("../setup/setup-model.svelte.ts");
const { StaffListEditor } = await import("../setup/staff-list.svelte.ts");
const { EncodingStaves } = await import("../setup/encoding-staves.svelte.ts");
const { DefinitionStarts } =
  await import("../setup/definition-starts.svelte.ts");
const { SetupHistory } = await import("../setup/setup-history.svelte.ts");
const { flushSync, tick } = await import("svelte");
const { proxy, effect_root, user_effect } = (await import(
  // @ts-expect-error Svelte's own entry point for the runes.
  "svelte/internal/client"
)) as {
  proxy: <T>(value: T) => T;
  effect_root: (run: () => void) => () => void;
  user_effect: (run: () => void) => void;
};

/** The task on the second movement of the piece, which has two changes and one
    of a single staff. */
async function open(leave = () => {}) {
  const { score, upload } = encodedPiece(4);
  const { record } = alignEncoding({ current: score, upload, pins: [] });
  const model = parseFacsimileMei(score);
  const input = { model, imageUrls: ["", ""], hasNotation: true };
  const form = new SetupModel({ canEdit: () => true, taskId: () => "T" });
  const pages = proxy(structuredClone(model.pages)) as unknown as EditPage[];
  const defs = new DefinitionStarts(form, { pages: () => pages });
  const join = (start: number, end: number, symbol: string) => {
    form.groups = [...form.groups, newGroup(start, end, symbol, form.staves)];
  };
  const list = new StaffListEditor(form, (from) => defs.restaff(from));
  const shown: EditedPlace[] = [];
  let encoding!: InstanceType<typeof EncodingStaves>;
  let history!: InstanceType<typeof SetupHistory>;
  defs.load(input, {
    movement: "mdiv-2",
    encoding: { upload, record, staves: {} },
    fresh: true,
  });
  const stop = effect_root(() => {
    encoding = new EncodingStaves(form, defs, list, {
      data: () => input,
    });
    user_effect(() => form.followInstrumentGuess());
    history = new SetupHistory({
      canEdit: () => true,
      state: () => defs.snapshot(),
      leave,
      restore: (state) => defs.restore(state),
      busy: () => list.reorder.dragging !== null,
      show: (edit) => shown.push(edit),
    });
  });
  const settle = async () => {
    flushSync();
    for (let i = 0; i < 3; i++) await tick();
  };
  history.reset();
  await settle();
  const state = () =>
    JSON.stringify([
      defs.values,
      form.groups,
      form.staves.map((staff) => form.pitch.value(staff)),
      encoding.unused.map(({ n }) => n),
      encoding.changes.map(({ text }) => text),
      defs.problems,
    ]);
  return {
    form,
    defs,
    join,
    list,
    encoding,
    history,
    shown,
    settle,
    state,
    stop,
  };
}

const time = (meterCount: string, meterUnit: string, meterSym = "") => ({
  meterCount,
  meterUnit,
  meterSym,
});

test("every kind of edit is one step, undone and redone", async () => {
  const task = await open();
  const { form, defs, join, list, encoding, history, settle, state } = task;
  const change = (measure: number) => defs.fieldsAt(measure);
  const brace = () => form.groups.find((g) => g.symbol === "brace")!;
  const typed = (enter: () => void) => {
    for (const _ of "abc") fire("input");
    enter();
    fire("change");
  };
  const edits: [string, EditedPlace["part"], () => void][] = [
    ["key", "staves", () => (form.keysig = "3f")],
    ["symbol of the time", "staves", () => form.setTime(time("", "", "cut"))],
    ["time in numbers", "staves", () => form.setTime(time("5", "4"))],
    ["beats", "staves", () => typed(() => form.setTime(time("6", "4")))],
    ["beat unit", "staves", () => form.setTime(time("6", "8"))],
    [
      "a staff's time",
      "staves",
      () =>
        (form.staves[1].meter = {
          meterCount: "3",
          meterUnit: "4",
          meterSym: "",
        }),
    ],
    [
      "name with a pitch",
      "staves",
      () =>
        typed(() => {
          form.staves[0].label = "Clarinetto in B";
          form.pitch.fillFromLabel(form.staves[0]);
        }),
    ],
    ["clef", "staves", () => form.setClef(form.staves[2], "F4")],
    ["transposition", "staves", () => form.pitch.pick(form.staves[1], "0")],
    [
      "other transposition",
      "staves",
      () => form.pitch.pick(form.staves[1], "other"),
    ],
    [
      "its pitch",
      "staves",
      () => form.pitch.setCustom(form.staves[1], { pitch: "D", higher: true }),
    ],
    ["a staff's key", "staves", () => (form.staves[3].keysig = "4f")],
    ["percussion", "staves", () => form.setClef(form.staves[5], "perc")],
    ["empty staff", "staves", () => list.addStaff()],
    ["staff moved", "staves", () => list.moveStaff(0, 3)],
    ["staff removed", "staves", () => list.removeStaff(2)],
    ["staff used again", "staves", () => encoding.use(encoding.unused[0].n)],
    ["group added", "groups", () => join(1, 2, "brace")],
    ["another group", "groups", () => join(3, 6, "bracket")],
    ["group's last staff", "groups", () => (form.groups[1].end = 7)],
    ["group's name", "groups", () => typed(() => (brace().label = "Harfe"))],
    [
      "one instrument",
      "groups",
      () => form.setOneInstrument(brace(), !brace().oneInstrument),
    ],
    ["barlines", "groups", () => (brace().barThru = !brace().barThru)],
    ["group's symbol", "groups", () => (brace().symbol = "bracket")],
    ["group removed", "groups", () => (form.groups = form.groups.slice(1))],
    ["staff of a group removed", "staves", () => list.removeStaff(4)],
    ["change removed", "changes", () => defs.remove(5)],
    ["change used again", "changes", () => defs.use(5)],
    ["change added", "changes", () => defs.add(4)],
    ["its key", "changes", () => (change(4).keysig = "2s")],
    [
      "its beats",
      "changes",
      () => typed(() => change(4).setTime(time("5", "4"))),
    ],
    ["its symbol", "changes", () => change(4).setTime(time("", "", "common"))],
    ["a staff's key in it", "changes", () => change(4).setStaffKey(2, "5s")],
    [
      "a staff's time in it",
      "changes",
      () =>
        change(4).setStaffTime(1, {
          meterCount: "2",
          meterUnit: "2",
          meterSym: "",
        }),
    ],
    [
      "staff moved with a change of its own",
      "staves",
      () => list.moveStaff(1, 0),
    ],
  ];
  const states = [state()];
  assert.equal(history.canUndo, false);
  for (const [name, , edit] of edits) {
    edit();
    await settle();
    assert.notEqual(state(), states.at(-1), `${name} changes something`);
    states.push(state());
  }
  for (let round = 0; round < 2; round++) {
    for (let i = edits.length; i > 0; i--) {
      task.shown.length = 0;
      history.undo();
      await settle();
      assert.equal(state(), states[i - 1], `undo: ${edits[i - 1][0]}`);
      assert.deepEqual(
        task.shown.map(({ part }) => part),
        [edits[i - 1][1]],
        `undo leads to: ${edits[i - 1][0]}`,
      );
    }
    assert.equal(history.canUndo, false);
    for (const [i, [name]] of edits.entries()) {
      history.redo();
      await settle();
      assert.equal(state(), states[i + 1], `redo: ${name}`);
    }
    assert.equal(history.canRedo, false);
  }
  task.stop();
});

test("a drag is one step, typing is one until its field is left, and an edit after an undo ends the redo", async () => {
  const { form, list, history, settle, state, stop } = await open();
  const start = state();
  list.reorder.dragging = 0;
  for (const to of [1, 2, 3]) {
    list.moveStaff(to - 1, to);
    await settle();
  }
  assert.equal(history.canUndo, false);
  list.reorder.dragging = null;
  await settle();
  history.undo();
  await settle();
  assert.equal(state(), start);
  assert.equal(history.canUndo, false);

  // Undo while the cursor is still in the field takes back what was typed.
  fire("input");
  form.staves[0].label = "F";
  await settle();
  fire("input");
  form.staves[0].label = "Fl";
  await settle();
  assert.equal(history.canUndo, true);
  history.undo();
  await settle();
  assert.equal(state(), start);
  assert.equal(history.canRedo, true);
  form.keysig = "5s";
  await settle();
  assert.equal(history.canRedo, false);
  stop();
});

test("a staff put back is the same one, so what is hidden and open stays so", async () => {
  const { form, list, join, history, settle, stop } = await open();
  form.toggleStaff(1);
  join(1, 2, "brace");
  await settle();
  const [, hidden] = form.staves;
  const [group] = form.groups;
  form.keysig = "1f";
  await settle();
  history.undo();
  await settle();
  assert.equal(form.staves[1], hidden);
  assert.deepEqual(form.hiddenStaves, [1]);
  assert.equal(form.groups[0], group);
  list.removeStaff(1);
  await settle();
  assert.deepEqual(form.hiddenStaves, []);
  history.undo();
  await settle();
  assert.deepEqual(form.hiddenStaves, [1]);
  stop();
});

test("a press ends the typing before a drag it begins, also where the focus stays in the field", async () => {
  for (const blurs of [true, false]) {
    const { form, list, history, settle, state, stop } = await open();
    const start = state();
    fire("input");
    form.staves[0].label = "Oboe";
    await settle();
    const named = state();
    // A press on the field itself goes on with its text.
    fire("pointerdown");
    await settle();
    assert.equal(history.canRedo, false);
    const handle = new EventTarget();
    fire("pointerdown", handle);
    list.reorder.dragging = 0;
    if (blurs) {
      fire("change");
      fire("focusout");
    }
    await settle();
    list.moveStaff(0, 1);
    await settle();
    list.reorder.dragging = null;
    await settle();
    const moved = state();
    fire("pointerdown", handle);
    form.keysig = "5s";
    await settle();
    for (const before of [moved, named, start]) {
      history.undo();
      await settle();
      assert.equal(state(), before);
    }
    assert.equal(history.canUndo, false);
    stop();
  }
});

test("a field left by the undo itself makes no step of its own", async () => {
  // The choices close, and their field loses the focus.
  const { form, history, settle, state, stop } = await open(() =>
    fire("focusout"),
  );
  const start = state();
  form.keysig = "5s";
  await settle();
  const changed = state();
  history.undo();
  await settle();
  assert.equal(state(), start);
  assert.equal(history.canRedo, true);
  history.redo();
  await settle();
  assert.equal(state(), changed);
  stop();
});
