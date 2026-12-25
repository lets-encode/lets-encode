// The score definition editor's state after an edit is the one a reload of it
// gives: random edits of keys, time signatures, clefs and staves, each compared
// with the score written and read again, in what is in force, in what the next
// edit makes of it, and in the time signatures drawn. Staves taken back from an
// uploaded encoding have what the encoding has for them.

import "./svelte-modules.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildFacsimileMei,
  openingTimes,
  parseFacsimileMei,
  staffKeysig,
  timeOf,
  type ParsedFacsimile,
  type ScoreDefModel,
  type StaffModel,
  type TimeSignature,
} from "../mei-facsimile.ts";
import { tidyMei } from "../mei-format.ts";
import { plainStaff } from "../setup/score-def.ts";
import {
  definitionStarts,
  withDefinition,
} from "../setup/segment-definitions.ts";
import { definitionStates } from "../encoding-structure.ts";
import type { UploadedEncoding } from "../segment-submission.ts";
import type { SetupEditor } from "../setup/setup-editor.svelte.ts";
import { meterText } from "../setup/setup-text.ts";
import { createToolkit } from "../verovio-toolkit.ts";
import { editPagesFrom } from "../zones/edit-pages.ts";
import { alignTo, measure as fileMeasure, upload } from "./encoding-fixture.ts";
import { liedModel, scoreOf } from "./score-fixture.ts";

const { SetupModel } = await import("../setup/setup-model.svelte.ts");
const { StaffListEditor } = await import("../setup/staff-list.svelte.ts");
const { DefinitionStarts } =
  await import("../setup/definition-starts.svelte.ts");
const { ScoreSurface } = await import("../setup/score-surface.svelte.ts");
const { flushSync } = await import("svelte");
const { effect_root, proxy } = (await import(
  // @ts-expect-error Svelte's own entry point for the $effect.root and $state runes.
  "svelte/internal/client"
)) as {
  effect_root: (run: () => void) => () => void;
  proxy: <T>(value: T) => T;
};
Object.assign(globalThis, {
  document: { activeElement: null },
  HTMLInputElement: class {},
});
const toolkit = await createToolkit();

const MEASURES = 5;
const time = (text: string): TimeSignature => {
  const [meterCount, meterUnit] = text.split("/");
  return { meterCount, meterUnit, meterSym: "" };
};
const scoreWith = (staves: StaffModel[], score = "4/4"): ParsedFacsimile =>
  parseFacsimileMei(
    scoreOf({
      ...liedModel(MEASURES),
      scoreDef: { staves, groups: [], keysig: "2s", ...time(score) },
    }),
  );

function open(
  model: ParsedFacsimile,
  encoding: UploadedEncoding | null = null,
) {
  const input = { model, imageUrls: [""], hasNotation: true };
  const form = new SetupModel({ canEdit: () => true, taskId: () => "T" });
  const pages = proxy(editPagesFrom({ ...input, regions: [] }));
  const defs = new DefinitionStarts(form, { pages: () => pages });
  const list = new StaffListEditor(form, (from) => defs.restaff(from));
  const editor = {
    model: form,
    staffList: list,
    preview: { sheetEl: null, previewSvg: "", previewSize: null },
  } as unknown as SetupEditor;
  let surface!: InstanceType<typeof ScoreSurface>;
  const stop = effect_root(() => {
    surface = new ScoreSurface(editor, () => defs, {
      headXml: () => model.headXml,
      canEdit: () => true,
      stavesFixed: () => false,
      columnAt: (_: number, def: ScoreDefModel) => ({ def, music: null }),
    });
  });
  defs.load(input, { movement: "mdiv-1", encoding, fresh: !!encoding });
  flushSync();
  const at = (measure: number) => {
    const def = defs.defAt(measure)!;
    const times = openingTimes(def);
    return def.staves.map((staff, i) => [
      staff.clefShape,
      staffKeysig(def.keysig, staff),
      meterText(times.staffMeters?.[i + 1] ?? times),
    ]);
  };
  const measures = Array.from({ length: MEASURES }, (_, i) => i);
  return {
    form,
    defs,
    list,
    surface,
    stop,
    /** What each staff has at each measure. */
    state: () => {
      flushSync();
      return measures.map(at);
    },
    /** What is stated: the opening and each change. */
    stated: () =>
      JSON.stringify([
        form.keysig,
        timeOf(form.time),
        form.staves.map(({ keysig, meter }) => [keysig, meter]),
        defs.changes.map(({ measure, own }) => [
          measure,
          Object.entries(own).sort(),
        ]),
      ]),
    /** The score written. */
    written: () => {
      const blank = scoreWith([plainStaff()]);
      const found = definitionStarts(scoreOf(blank), blank.pages);
      assert.ok(!("error" in found));
      const defined = withDefinition(
        blank,
        found.movements,
        0,
        defs.values,
        true,
      );
      assert.ok(!("error" in defined));
      return tidyMei(buildFacsimileMei(defined, { withBreaks: true }));
    },
  };
}
type Session = ReturnType<typeof open>;

/** An edit by its numbers, so that it can be made in two sessions. */
interface Edit {
  kind: number;
  staff: number;
  more: number;
  measure: number;
  value: number;
}
const KEYS = ["0", "1s", "3s", "2f"];
const TIMES = ["4/4", "3/4", "2/4", "6/8"];
const CLEFS = ["G2", "F4", "perc"];

function make({ form, list, surface }: Session, edit: Edit) {
  const { kind, measure } = edit;
  const n = form.staves.length;
  const staff = form.staves[edit.staff % n];
  const key = KEYS[edit.value % KEYS.length];
  const meter = time(TIMES[edit.value % TIMES.length]);
  const scope = edit.more % 3 ? "staves" : "all";
  if (edit.more % 4 === 1) surface.select(0, n - 1);
  else if (edit.more % 4 === 2) surface.select(edit.staff % n, edit.more % n);
  if (kind < 4) surface.setTime(staff, measure, meter, scope);
  else if (kind < 6) surface.setKey(staff, measure, key, scope);
  else if (kind === 6) {
    // From the heading.
    surface.openHeading("time", measure);
    const { choice } = surface;
    assert.ok(choice?.kind === "time");
    surface.setTime(choice.staff, measure, meter, "all");
  } else if (kind === 7)
    surface.setClef(staff, CLEFS[edit.value % CLEFS.length]);
  else if (kind === 8 && n < 5) list.addStaff(plainStaff(), edit.staff % n);
  else if (kind === 9) list.removeStaff(edit.staff % n);
  surface.close();
  flushSync();
}

/** Numbers from 0 up to but excluding `n`, the same for the same `seed`. */
const randomFrom = (seed: number) => (n: number) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return Math.floor((seed / 0x7fffffff) * n);
};

test("after random edits the state is the one a reload gives, and a staff that keeps its time signature is given no sign", () => {
  const below = randomFrom(20261225);
  const random = (): Edit => ({
    kind: below(10),
    staff: below(12),
    more: below(12),
    measure: below(MEASURES),
    value: below(12),
  });
  let compared = 0;
  let followed = 0;
  for (let run = 0; run < 60; run++) {
    const session = open(
      scoreWith(
        Array.from({ length: 1 + below(3) }, () => ({
          ...plainStaff(),
          ...(below(3) ? {} : { meter: time(TIMES[below(4)]) }),
          ...(below(4) ? {} : { keysig: KEYS[below(4)] }),
          ...(below(4) ? {} : { clefShape: "perc", clefLine: 3 }),
        })),
      ),
    );
    const edits: Edit[] = [];
    for (let step = 0; step < 8; step++) {
      edits.push(random());
      make(session, edits.at(-1)!);
      const told = `run ${run}: ${JSON.stringify(edits)}`;
      const mei = session.written();
      const again = open(parseFacsimileMei(mei));
      const state = session.state();
      assert.deepEqual(again.state(), state, told);
      compared++;

      // Verovio draws a time signature where a staff's changes and nowhere else.
      if (step % 4 === 3) {
        toolkit.setOptions({ breaks: "none", header: "none", footer: "none" });
        assert.ok(toolkit.loadData(mei));
        const count = state[0].length;
        const drawn = toolkit
          .renderToSVG(1)
          .split(/<g [^>]*class="staff/)
          .slice(1)
          .map((staff) => staff.includes('class="meterSig'));
        const changes = state.flatMap((staves, m) =>
          staves.map(([, , meter], i) => !m || meter !== state[m - 1][i][2]),
        );
        assert.equal(drawn.length, count * MEASURES);
        assert.deepEqual(drawn, changes, told);
      }

      // A change whose value is for now the one before it keeps it stated while
      // it is edited elsewhere, which no score holds.
      if (again.stated() === session.stated()) {
        const next = random();
        const twin = open(parseFacsimileMei(mei));
        make(twin, next);
        make(again, next);
        assert.deepEqual(twin.state(), again.state());
        const undo = session.defs.snapshot();
        make(session, next);
        assert.deepEqual(
          session.state(),
          again.state(),
          `${told}, then ${JSON.stringify(next)}`,
        );
        session.defs.restore(undo);
        flushSync();
        twin.stop();
        followed++;
      }
      again.stop();
    }
    session.stop();
  }
  assert.ok(followed > 0.8 * compared, `${followed} of ${compared}`);
});

test("a time signature the staves were given one after another is the score's at once", () => {
  const at = (session: Session, measure: number) =>
    session.state()[measure].map(([, , meter]) => meter);
  const session = open(scoreWith([plainStaff(), plainStaff(), plainStaff()]));
  const { form, surface, list, stop } = session;
  surface.select(0, 2);
  surface.setTime(form.staves[0], 3, time("3/4"), "staves");
  surface.close();
  assert.deepEqual(at(session, 3), ["3/4", "3/4", "3/4"]);
  // A staff added has it as well.
  list.addStaff();
  assert.deepEqual(at(session, 3), ["3/4", "3/4", "3/4", "3/4"]);
  surface.openHeading("time", 3);
  const { choice } = surface;
  assert.ok(choice?.kind === "time");
  surface.setTime(choice.staff, 3, time("2/4"), "all");
  assert.deepEqual(at(session, 3), ["2/4", "2/4", "2/4", "2/4"]);
  stop();
});

test("a staff that has the time signature already is given no sign where the others change to it", () => {
  const session = open(
    scoreWith([plainStaff(), { ...plainStaff(), meter: time("3/4") }]),
  );
  session.surface.setTime(session.form.staves[0], 3, time("3/4"), "staves");
  const [, marker] =
    /(<scoreDef xml:id="scoredef-change-1"[\s\S]*?<\/scoreDef>)/.exec(
      session.written(),
    )!;
  assert.doesNotMatch(marker, /<scoreDef[^>]*meter/);
  assert.match(marker, /<staffDef[^>]* n="1"[^>]*meter\.count="3"/);
  assert.doesNotMatch(marker, /<staffDef[^>]* n="2"/);
  session.stop();
});

// --- Staves of an uploaded encoding ------------------------------------------

/** The file aligned with an empty score and opened, and per measure and staff of
    the file its key and time signature. */
function openEncoding(file: string) {
  const base = tidyMei(scoreOf(liedModel(MEASURES)));
  const { record } = alignTo(base, file);
  const session = open(parseFacsimileMei(base), {
    upload: file,
    record,
    staves: {},
  });
  const encoded = definitionStates(file).map(({ def }) =>
    def.staves.map((staff) => [
      staffKeysig(def.keysig, staff),
      meterText(staff.meter ?? def),
    ]),
  );
  const { form, defs, list } = session;
  return {
    ...session,
    encoded,
    sources: () => form.staves.map(({ source }) => source!),
    /** Per measure and staff the key and time signature. */
    values: () =>
      session
        .state()
        .map((staves) => staves.map(([, key, meter]) => [key, meter])),
    remove: (source: number) => {
      list.removeStaff(form.staves.findIndex((s) => s.source === source));
      flushSync();
    },
    takeBack: (source: number, place = source - 1) => {
      const { staff } = defs.movement!.staves.find(({ n }) => n === source)!;
      list.addStaff({ ...staff, source }, Math.min(place, form.staves.length));
      flushSync();
    },
  };
}
const fileMeter = (text: string) => {
  const { meterCount, meterUnit } = time(text);
  return ` meter.count="${meterCount}" meter.unit="${meterUnit}"`;
};
/** A file whose measures hold `staves` staves, with `changes` before them. */
const fileOf = (
  staves: string[],
  score: string,
  changes: Record<number, string>,
) =>
  upload(
    Array.from(
      { length: MEASURES },
      (_, m) => (changes[m] ?? "") + fileMeasure(m + 1, staves.length),
    ).join(""),
    `<scoreDef${score}><staffGrp>${staves
      .map((own, i) => `<staffDef n="${i + 1}" lines="5"${own}/>`)
      .join("")}</staffGrp></scoreDef>`,
  );
const VIOLIN = ' clef.shape="G" clef.line="2"';

test("staves of an encoding removed and taken back in any order have what the encoding has for them", () => {
  const below = randomFrom(3);
  const pick = <T>(list: T[]) => list[below(list.length)];
  let changed = 0;
  for (let run = 0; run < 150; run++) {
    const count = 2 + below(3);
    const own = () =>
      (below(3) ? "" : ` keysig="${pick(KEYS)}"`) +
      (below(2) ? "" : fileMeter(pick(TIMES)));
    const changes = Object.fromEntries(
      [1, 2, 3, 4].flatMap((m) => {
        if (below(2)) return [];
        const score = below(2) ? own() : "";
        const single = Array.from({ length: count }, (_, i) => {
          const values = below(2) ? "" : own();
          return values && `<staffDef n="${i + 1}"${values}/>`;
        }).join("");
        return [
          [
            m,
            `<scoreDef${score}>${single && `<staffGrp>${single}</staffGrp>`}</scoreDef>`,
          ],
        ];
      }),
    );
    const file = fileOf(
      Array.from(
        { length: count },
        () =>
          pick([
            VIOLIN,
            VIOLIN,
            ' clef.shape="perc" clef.line="3"',
            `${VIOLIN} trans.diat="-1" trans.semi="-2"`,
          ]) + own(),
      ),
      ` keysig="${pick(KEYS)}"${fileMeter(pick(TIMES))}`,
      changes,
    );
    const session = openEncoding(file);
    const all = session.sources();
    const check = (told: string) => {
      const sources = session.sources();
      assert.deepEqual(
        session.values(),
        session.encoded.map((staves) => sources.map((n) => staves[n - 1])),
        `run ${run}, ${told}\n${file}`,
      );
      assert.deepEqual(
        session.defs.problems,
        [],
        `run ${run}, ${told}\n${file}`,
      );
    };
    check("opened");
    const told: string[] = [];
    for (let step = 0; step < 8; step++) {
      const sources = session.sources();
      const missing = all.filter((n) => !sources.includes(n));
      if (missing.length && (below(2) || sources.length === 1)) {
        const n = pick(missing);
        told.push(`${n} back`);
        session.takeBack(n, below(count));
      } else {
        const n = pick(sources);
        told.push(`${n} removed`);
        session.remove(n);
      }
      check(told.join(", "));
      changed += session.defs.changes.length;
    }
    const again = open(parseFacsimileMei(session.written()));
    assert.deepEqual(again.state(), session.state());
    again.stop();
    session.stop();
  }
  assert.ok(changed > 500, String(changed));
});

test("a staff taken back has its own time signature where the only other staff has another", () => {
  const session = openEncoding(
    fileOf([VIOLIN, VIOLIN], ` keysig="2s"${fileMeter("4/4")}`, {
      2: `<scoreDef><staffGrp><staffDef n="1"${fileMeter("2/4")}/></staffGrp></scoreDef>`,
    }),
  );
  session.remove(2);
  session.takeBack(2);
  assert.deepEqual(
    session.values().map((staves) => staves.map(([, meter]) => meter)),
    [
      ["4/4", "4/4"],
      ["4/4", "4/4"],
      ["2/4", "4/4"],
      ["2/4", "4/4"],
      ["2/4", "4/4"],
    ],
  );
  session.stop();
});

test("a staff taken back has what was entered for the staves that are as it is in the encoding", () => {
  const session = openEncoding(
    fileOf(
      [VIOLIN, `${VIOLIN} trans.diat="-1" trans.semi="-2"`, VIOLIN],
      ` keysig="2s"${fileMeter("4/4")}`,
      {
        1: `<scoreDef keysig="1f"${fileMeter("3/4")}/>`,
        3: `<scoreDef keysig="0"${fileMeter("2/4")}/>`,
      },
    ),
  );
  const { form, surface, defs } = session;
  surface.setKey(form.staves[0], 0, "3s", "all");
  surface.setTime(form.staves[0], 0, time("6/8"), "all");
  surface.setTime(form.staves[0], 1, time("2/4"), "all");
  defs.remove(3);
  flushSync();
  const entered = session.values();
  for (const n of [1, 2, 3]) {
    session.remove(n);
    session.takeBack(n);
    assert.deepEqual(session.values(), entered);
  }
  session.stop();
});

test("a change left empty by a change of clef goes", () => {
  const session = open(
    scoreWith([
      plainStaff(),
      { ...plainStaff(), clefShape: "perc", clefLine: 3, keysig: "2s" },
    ]),
  );
  const { form, surface, defs } = session;
  surface.setKey(form.staves[1], 3, "0", "staves");
  assert.equal(defs.changes.length, 1);
  surface.setClef(form.staves[1], "F4");
  flushSync();
  assert.deepEqual([defs.changes, defs.problems], [[], []]);
  // One just added has no values yet, and stays.
  defs.add(2);
  session.list.removeStaff(1);
  flushSync();
  assert.equal(defs.changes.length, 1);
  session.stop();
});
