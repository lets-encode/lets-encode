// The movements of a piece prepared by OMR, each read by its own score
// definition: random pieces with transposing staves, staves printed without a
// key, percussion staves and misread clefs, compared with the values they were
// made from.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SCORE_DEF,
  staffKeysig,
  type PageModel,
  type ParsedFacsimile,
  type ScoreDefModel,
  type StaffModel,
} from "../mei-facsimile.ts";
import { staffPlan } from "../instrument-naming.ts";
import { transcribedDefinitions } from "../omr-definitions.ts";
import type { LayoutInstruments } from "../omr-layout.ts";
import { fifthsFor, keysigFor } from "../omr-musicxml.ts";
import { namedPieceStaves } from "../omr-page-checks.ts";
import { stitchPage } from "../omr-stitch.ts";
import {
  clefsAt,
  placementsOf,
  scoreMeasures,
  stavesBetween,
} from "../omr-timeline.ts";
import { appliedChange, keyMeterOf } from "../setup/segment-definitions.ts";
import { omrRecord } from "./omr-record-fixture.ts";

/** Numbers from 0 up to but excluding `n`, the same for the same `seed`. */
const randomFrom = (seed: number) => (n: number) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return Math.floor((seed / 0x7fffffff) * n);
};

/** What a measure's staff is printed with. */
interface Measure {
  /** MusicXML of its attributes. */
  attributes?: string;
  notes?: string;
}
/** A piece of `systems`, each a number of measures, with a movement start at the
    ordinals `starts`; `read` gives what is read at a measure of a staff, and
    `opens` whether the measure is its system's first. A system leaves out the
    staves `hidden` names. */
function pieceOf(
  staves: StaffModel[],
  systems: number[],
  starts: number[],
  read: (staff: number, measure: number, opens: boolean) => Measure,
  hidden: (staff: number, system: number) => boolean = () => false,
) {
  let ordinal = 0;
  const xmls: string[][] = [];
  const pages: PageModel[] = systems.map((count, p) => {
    const first = ordinal;
    xmls.push(
      staves.map(
        (_, n) =>
          `<score-partwise version="3.1"><part id="P1">${Array.from(
            { length: count },
            (_, m) => {
              const { attributes = "", notes = "" } = read(
                n,
                first + m,
                m === 0,
              );
              return `<measure><attributes>${m ? "" : "<divisions>1</divisions>"}${attributes}</attributes>${notes}<note><rest/><duration>1</duration></note></measure>`;
            },
          ).join("")}</part></score-partwise>`,
      ),
    );
    return {
      image: `img/${p + 1}.jpg`,
      width: 1000,
      height: 2000,
      zones: Array.from({ length: count }, (_, m) => ({
        box: { ulx: 100 + 100 * m, uly: 80, lrx: 200 + 100 * m, lry: 1900 },
        label: String(++ordinal),
        pb: m === 0,
        sb: false,
        ...(starts.includes(first + m) && first + m
          ? { division: "mdiv" as const }
          : {}),
      })),
      staves: staves.flatMap((_, n) =>
        hidden(n, p)
          ? []
          : [
              {
                ulx: 100,
                uly: 100 + 200 * n,
                lrx: 100 + 100 * count,
                lry: 160 + 200 * n,
                staff: `s${n}`,
              },
            ],
      ),
    };
  });
  const named: LayoutInstruments = {
    fixed: true,
    groups: [],
    instruments: staves.map((_, n) => ({
      id: `i${n}`,
      name: `Staff ${n + 1}`,
      abbr: "",
      grand: false,
      parts: [],
      staves: [{ id: `s${n}`, parts: [] }],
    })),
  };
  const record = omrRecord(
    xmls.map((system, p) =>
      system
        .filter((_, n) => !hidden(n, p))
        .map((musicxml, k) => ({ box: pages[p].staves![k], musicxml })),
    ),
  );
  return { pages, named, record };
}

const plain = (n: number): StaffModel => ({
  ...DEFAULT_SCORE_DEF.staves[0],
  id: `s${n}`,
  label: `Staff ${n + 1}`,
});
const defOf = (staves: StaffModel[], keysig: string): ScoreDefModel => ({
  ...DEFAULT_SCORE_DEF,
  staves,
  keysig,
});
const TREBLE = "<clef><sign>G</sign><line>2</line></clef>";
const keyXml = (keysig: string) =>
  `<key><fifths>${fifthsFor(keysig)}</fifths></key>`;
const TRANSPOSITIONS = [
  [0, 0],
  [0, 0],
  [-4, -7],
  [-1, -2],
  [-5, -9],
  [-7, -12],
];

test("a later movement and its changes have the keys the staves were printed with", () => {
  const below = randomFrom(20261225);
  for (let run = 0; run < 1500; run++) {
    const key = () => keysigFor(below(7) - 3);
    const [first, second, third] = [key(), key(), key()];
    const count = 2 + below(4);
    const staves = Array.from({ length: count }, (_, n): StaffModel => {
      const [transDiat, transSemi] =
        TRANSPOSITIONS[n ? below(TRANSPOSITIONS.length) : below(2)];
      const staff = transSemi
        ? { ...plain(n), transDiat, transSemi }
        : plain(n);
      // A horn or trumpet printed without a key, which the first movement shows.
      return transSemi % 12 && staffKeysig(first, staff) !== "0" && !below(3)
        ? { ...staff, keysig: "0" }
        : staff;
    });
    // The staff that sounds as it is printed stands anywhere.
    const at = below(count);
    [staves[0], staves[at]] = [staves[at], staves[0]];
    staves.forEach((s, n) => (s.id = `s${n}`));
    const inForce = [first, second, third];
    const { pages, named, record } = pieceOf(
      staves,
      [1, 1, 1],
      [0, 1],
      (n, m) => ({
        attributes: keyXml(staffKeysig(inForce[m], staves[n])) + TREBLE,
      }),
    );
    const out = transcribedDefinitions(
      {
        pages,
        scoreDef: defOf(staves, first),
        movementDefs: {},
      } as unknown as ParsedFacsimile,
      record,
      named,
    );
    const told = `run ${run}: ${JSON.stringify([inForce, staves.map((s) => [s.transSemi, s.keysig])])}`;
    const { scoreDef } = out[1];
    assert.equal(scoreDef.keysig, second, told);
    const printed = (score: string) => staves.map((s) => staffKeysig(score, s));
    assert.deepEqual(
      scoreDef.staves.map((s) => staffKeysig(scoreDef.keysig, s)),
      printed(second),
      told,
    );
    const { keysig } = appliedChange(
      keyMeterOf(scoreDef),
      out[2]?.change ?? {},
    );
    assert.equal(keysig, third, told);
    assert.deepEqual(
      scoreDef.staves.map((s) => staffKeysig(keysig, s)),
      printed(third),
      told,
    );
  }
});

test("a transposing staff misread or printed without a key does not give the score's", () => {
  const horn = { ...plain(1), transDiat: -4, transSemi: -7 };
  const read = (keys: string[][], before = defOf([plain(0), horn], "0")) => {
    const { pages, named, record } = pieceOf(
      before.staves,
      keys.map(() => 1),
      [0, 1],
      (n, m) => ({ attributes: keyXml(keys[m][n]) + TREBLE }),
    );
    const out = transcribedDefinitions(
      {
        pages,
        scoreDef: before,
        movementDefs: {},
      } as unknown as ParsedFacsimile,
      record,
      named,
    );
    const { keysig, staves } = out[1].scoreDef;
    return [keysig, staves.map((s) => s.keysig), out[2]?.change];
  };
  assert.deepEqual(
    read([
      ["0", "0"],
      ["2s", "0"],
      ["3s", "0"],
    ]),
    ["2s", [undefined, "0"], { keysig: "3s" }],
  );
  assert.deepEqual(
    read([
      ["0", "1s"],
      ["2s", "1s"],
      ["3s", "4s"],
    ]),
    ["2s", [undefined, "1s"], { keysig: "3s" }],
  );
  // Without a key before and in F major, where a horn's would be none as well.
  assert.deepEqual(
    read(
      [
        ["2s", "0"],
        ["1f", "0"],
        ["2f", "0"],
      ],
      defOf([plain(0), { ...horn, keysig: "0" }], "2s"),
    ),
    ["1f", [undefined, "0"], { keysig: "2f" }],
  );
});

test("a percussion staff read with a key in the next movement is none there", () => {
  const drum = { ...plain(1), clefShape: "perc", clefLine: 3 };
  const read = (keysig: string) => {
    const { pages, named, record } = pieceOf(
      [plain(0), drum],
      [1, 1],
      [0, 1],
      (n, m) => ({
        attributes:
          keyXml(n || !m ? (m ? keysig : "0") : "1s") +
          (n ? "<clef><sign>F</sign><line>4</line></clef>" : TREBLE),
      }),
    );
    const { scoreDef } = transcribedDefinitions(
      {
        pages,
        scoreDef: defOf([plain(0), drum], "0"),
        movementDefs: {},
      } as unknown as ParsedFacsimile,
      record,
      named,
    )[1];
    const [, staff] = scoreDef.staves;
    return [staff.clefShape, staffKeysig(scoreDef.keysig, staff)];
  };
  assert.deepEqual(read("1s"), ["F", "1s"]);
  assert.deepEqual(read("0"), ["perc", "0"]);
});

// Per clef its sign, line and the diatonic number of its bottom line.
const CLEFS = { G2: 30, F4: 18, C3: 24, C4: 22, perc: 30 };
type Clef = keyof typeof CLEFS;
const PITCHED: Clef[] = ["G2", "F4", "C3", "C4"];
const clefXmlOf = (clef: Clef) =>
  `<clef><sign>${clef[0]}</sign><line>${clef[1]}</line></clef>`;
const withClef = (n: number, clef: Clef): StaffModel => ({
  ...plain(n),
  clefShape: clef === "perc" ? "perc" : clef[0],
  clefLine: clef === "perc" ? 3 : Number(clef[1]),
});
/** A note at `place` steps above the bottom line of a staff read in `clef`. */
const noteAt = (clef: Clef, place: number) => {
  const pitch = CLEFS[clef] + place;
  return `<note><pitch><step>${"CDEFGAB"[pitch % 7]}</step><octave>${Math.floor(pitch / 7)}</octave></pitch><duration>1</duration></note>`;
};
/** The clefs a transcription has and the places of its notes in them. */
const placesIn = (xml: string, clef: Clef) => ({
  clefs: [...xml.matchAll(/<sign>(\w+)<\/sign>(?:<line>(\d)<\/line>)?/g)].map(
    ([, sign, line]) => (sign === "percussion" ? "perc" : sign + line),
  ),
  places: [
    ...xml.matchAll(
      clef === "perc"
        ? /<display-step>(\w)<\/display-step><display-octave>(\d)</g
        : /<pitch><step>(\w)<\/step><octave>(\d)</g,
    ),
  ].map(
    ([, step, octave]) =>
      Number(octave) * 7 + "CDEFGAB".indexOf(step) - CLEFS[clef],
  ),
});

test("each movement is read in the clefs of its own definition, wherever in a system it starts and its staves enter", () => {
  const below = randomFrom(7);
  const pick = <T>(list: T[]) => list[below(list.length)];
  // How often a clef was taken from the definition for a staff that enters
  // later or is printed at the start without a clef read, how often it stood as
  // read against it, and how often such a staff had a real change of clef.
  const seen = { taken: 0, stood: 0, changed: 0 };
  for (let run = 0; run < 2500; run++) {
    const count = 1 + below(3);
    const systems = Array.from({ length: 2 + below(4) }, () => 1 + below(4));
    const length = systems.reduce((a, b) => a + b);
    const starts = [
      ...new Set([0, 1 + below(length - 1), 1 + below(length - 1)]),
    ].sort((a, b) => a - b);
    const movementAt = (m: number) => starts.findLastIndex((s) => s <= m);
    const firsts = systems.map((_, p) =>
      systems.slice(0, p).reduce((a, b) => a + b, 0),
    );
    const systemAt = (m: number) => firsts.findLastIndex((f) => f <= m);
    // Staff 1 is always printed, so no system is empty.
    const out = Array.from({ length: count }, (_, n) =>
      systems.map(() => n > 0 && below(5) < 2),
    );
    // Every staff is printed somewhere.
    for (const own of out)
      if (own.every((gone) => gone)) own[below(own.length)] = false;
    // Whether staff `n` is printed anywhere in movement `k`.
    const enters = (n: number, k: number) =>
      out[n]
        .slice(systemAt(starts[k]), systemAt((starts[k + 1] ?? length) - 1) + 1)
        .some((gone) => !gone);
    // Per staff and movement the clef printed, the one the model reads for it,
    // the one of the definition, and the one its notes are to be read in. A clef
    // that stays is not printed again within a system.
    const printed: Clef[][] = [];
    const read: Clef[][] = [];
    const defined: Clef[][] = [];
    const wanted: Clef[][] = [];
    // Per staff and movement whether no clef is read in the system it starts with,
    // and the clef it then changes to in the next ones; null for none.
    const unread: boolean[][] = [];
    const changed: (Clef | null)[][] = [];
    for (let n = 0; n < count; n++) {
      const [own, model, def, want]: Clef[][] = [[], [], [], []];
      const missed: boolean[] = [];
      const change: (Clef | null)[] = [];
      // Per movement the correction its first clef read is given; null for none,
      // undefined where none is read.
      const corrected: ({ read: Clef; to: Clef } | null | undefined)[] = [];
      starts.forEach((from, k) => {
        const start = systemAt(from);
        const later = out[n]
          .slice(start + 1, systemAt((starts[k + 1] ?? length) - 1) + 1)
          .some((gone) => !gone);
        missed.push(
          k > 0 && firsts[start] === from && !out[n][start] && later
            ? !below(2)
            : false,
        );
        const clef =
          k && below(2) ? own[k - 1] : pick([...PITCHED, "perc" as Clef]);
        own.push(clef);
        model.push(
          k && clef === own[k - 1]
            ? model[k - 1]
            : clef !== "perc" && below(2)
              ? clef
              : pick(PITCHED),
        );
        const opening = !out[n][start] && !missed[k];
        const before = out[n]
          .slice(0, start)
          .some(
            (gone, p) =>
              !gone && !missed.some((m, j) => m && systemAt(starts[j]) === p),
          );
        // A staff that enters later was looked up there, or keeps its clef.
        const kept = k > 0 && !opening && before && below(2) > 0;
        def.push(kept ? def[k - 1] : clef);
        // One corrected in the last movement it was read in is the same
        // misreading again.
        const last = corrected.findLast((c) => c !== undefined);
        const known = (clef: Clef) => last?.read === clef && last.to === def[k];
        // The definition is right for the first system, and the clef changes
        // after it.
        const other = pick(PITCHED);
        const real =
          kept &&
          missed[k] &&
          def[k] !== "perc" &&
          other !== def[k] &&
          !known(other) &&
          below(2) > 0;
        change.push(real ? other : null);
        if (real) own[k] = model[k] = def[k];
        const decided =
          opening || !before || def[k] !== def[k - 1] || known(model[k]);
        want.push(decided || def[k] === "perc" ? def[k] : model[k]);
        corrected.push(
          !enters(n, k)
            ? undefined
            : !real && want[k] !== model[k]
              ? { read: model[k], to: want[k] }
              : null,
        );
        if (real) seen.changed++;
        else if (!opening && enters(n, k) && def[k] !== model[k])
          seen[want[k] === def[k] ? "taken" : "stood"]++;
      });
      printed.push(own);
      read.push(model);
      defined.push(def);
      wanted.push(want);
      unread.push(missed);
      changed.push(change);
    }
    /** The clef changed to by system `p` of movement `k`; undefined for none. */
    const changeAt = (n: number, k: number, p: number) =>
      p > systemAt(starts[k]) ? (changed[n][k] ?? undefined) : undefined;
    // The place on the staff of the note of each measure.
    const places = Array.from({ length: count }, () =>
      Array.from({ length }, () => below(9)),
    );
    const { pages, named, record } = pieceOf(
      Array.from({ length: count }, (_, n) => plain(n)),
      systems,
      starts,
      (n, m, opens) => {
        const k = movementAt(m);
        const shown = opens
          ? !(starts[k] === m && unread[n][k])
          : starts[k] === m &&
            printed[n][k] !== (changed[n][k - 1] ?? printed[n][k - 1]);
        const clef = changeAt(n, k, systemAt(m)) ?? read[n][k];
        return {
          attributes: shown ? clefXmlOf(clef) : "",
          notes: noteAt(clef, places[n][m]),
        };
      },
      (n, p) => out[n][p],
    );
    const defs = starts.map((_, k) =>
      defOf(
        defined.map((own, n) => withClef(n, own[k])),
        "0",
      ),
    );
    const parsed = {
      pages,
      scoreDef: defs[0],
      movementDefs: Object.fromEntries(
        starts.slice(1).map((from, i) => [from, defs[i + 1]]),
      ),
    } as unknown as ParsedFacsimile;
    const measures = scoreMeasures(parsed);
    const plan = staffPlan(named, pages);
    const all = starts.map((from, k) => ({ from, scoreDef: defs[k] }));
    starts.forEach((from, k) => {
      const to = starts[k + 1] ?? length;
      // Read up to this movement, as for a draft, and with the later ones.
      for (const movements of [all.slice(0, k + 1), all]) {
        const staves = namedPieceStaves(parsed, record, plan, movements);
        const told = `run ${run}, movement ${k + 1}: ${JSON.stringify({ systems, starts, out, printed, read, defined, unread, changed })}`;
        const parts = stavesBetween(parsed, staves, measures, from, to);
        places.forEach((own, n) => {
          const found: number[] = [];
          let p = systemAt(from);
          for (const { staves: part } of parts)
            part.transcriptions.forEach((system, s) => {
              const want = changeAt(n, k, p++) ?? wanted[n][k];
              const xml = system[part.assigned[s].indexOf(n + 1)];
              if (!xml) return;
              const { clefs, places } = placesIn(xml, want);
              for (const clef of clefs) assert.equal(clef, want, told);
              found.push(...places);
            });
          assert.deepEqual(
            found,
            own.filter((_, m) => m >= from && m < to && !out[n][systemAt(m)]),
            `staff ${n + 1}, ${told}`,
          );
        });
      }
    });
  }
  assert.ok(
    Object.values(seen).every((times) => times > 50),
    JSON.stringify(seen),
  );
});

/** What a cello that enters in the second system of the second movement is
    drafted with: the clef it changes to there, and the places of its notes in
    `clef`. `first` and `second` are its clefs in the definitions, `keysig` the key
    read where it enters. */
function entering(
  read: [Clef, Clef],
  first: Clef,
  second: Clef,
  clef: Clef,
  keysig = "0",
) {
  const { pages, named, record } = pieceOf(
    [plain(0), plain(1)],
    [1, 1, 1],
    [0, 1],
    (n, m) => ({
      attributes:
        keyXml(n && m ? keysig : "0") + clefXmlOf(n ? read[m ? 1 : 0] : "G2"),
      notes: noteAt(n ? read[m ? 1 : 0] : "G2", 4),
    }),
    (n, p) => n === 1 && p === 1,
  );
  const defs = [first, second].map((c) =>
    defOf([plain(0), withClef(1, c)], "0"),
  );
  const parsed = {
    pages,
    scoreDef: defs[0],
    movementDefs: { 1: defs[1] },
  } as unknown as ParsedFacsimile;
  const measures = scoreMeasures(parsed);
  const staves = namedPieceStaves(parsed, record, staffPlan(named, pages), [
    { from: 0, scoreDef: defs[0] },
    { from: 1, scoreDef: defs[1] },
  ]);
  const [part] = stavesBetween(parsed, staves, measures, 2, 3);
  const { changes, clefs } = stitchPage(
    part.staves.transcriptions,
    clefsAt(parsed, staves, measures, 2),
    placementsOf(part.staves),
    part.given,
  );
  return {
    change: changes.some((c) => c.kind === "clef" && c.part === 1)
      ? clefs[1]
      : null,
    places: placesIn(part.staves.transcriptions[0][1]!, clef).places,
  };
}

test("a staff that enters after a movement's first system keeps the clef read, and it is reported, unless the definition was set for it", () => {
  // The definition keeps the bass clef of the movement before: a real tenor
  // clef, or a misread bass clef, which nothing tells from it.
  assert.deepEqual(entering(["F4", "C4"], "F4", "F4", "C4"), {
    change: "C4",
    places: [4],
  });
  // A percussion clef kept likewise stands for a staff read without a key.
  assert.deepEqual(entering(["F4", "F4"], "perc", "perc", "F4", "1s"), {
    change: "F4",
    places: [4],
  });
  assert.deepEqual(entering(["F4", "F4"], "perc", "perc", "perc"), {
    change: null,
    places: [4],
  });
  // An alto clef set by hand, read as a treble clef.
  assert.deepEqual(entering(["F4", "G2"], "F4", "C3", "C3"), {
    change: null,
    places: [4],
  });
});

/** The clefs and the places of its notes in `clef` that staff 2 is read with in
    the last movement of a piece, a system for each of `systems`: the movement it
    belongs to, the clef and key read for the staff there, null for none read, or
    no `read` where it is not printed. `defined` are its clefs per movement. */
function readLast(
  systems: { movement: number; read?: [Clef | null, string] }[],
  defined: Clef[],
  clef: Clef,
) {
  const starts = defined.map((_, k) =>
    systems.findIndex((s) => s.movement === k),
  );
  // Without a clef read the notes are those of the one the staff has.
  const inForce = (p: number) =>
    systems.slice(0, p + 1).findLast((s) => s.read?.[0])?.read![0] ?? "F4";
  const { pages, named, record } = pieceOf(
    [plain(0), plain(1)],
    systems.map(() => 1),
    starts,
    (n, m) => {
      const [own, keysig] = (n ? systems[m].read : null) ?? ["G2", "0"];
      return {
        attributes: keyXml(keysig) + (own ? clefXmlOf(own) : ""),
        notes: noteAt(n ? inForce(m) : "G2", 4),
      };
    },
    (n, p) => n === 1 && !systems[p].read,
  );
  const defs = defined.map((c) => defOf([plain(0), withClef(1, c)], "0"));
  const from = starts.at(-1)!;
  const parsed = {
    pages,
    scoreDef: defs[0],
    movementDefs: Object.fromEntries(
      starts.slice(1).map((start, k) => [start, defs[k + 1]]),
    ),
  } as unknown as ParsedFacsimile;
  const staves = namedPieceStaves(
    parsed,
    record,
    staffPlan(named, pages),
    starts.map((start, k) => ({ from: start, scoreDef: defs[k] })),
  );
  return stavesBetween(
    parsed,
    staves,
    scoreMeasures(parsed),
    from,
    systems.length,
  ).flatMap(({ staves: { assigned, transcriptions } }) =>
    transcriptions.flatMap((system, s) => {
      const xml = system[assigned[s].indexOf(2)];
      return xml ? [placesIn(xml, clef)] : [];
    }),
  );
}

test("a clef corrected in an earlier movement is corrected again where the staff enters later", () => {
  // A viola read in the treble clef throughout.
  assert.deepEqual(
    readLast(
      [
        { movement: 0, read: ["G2", "0"] },
        { movement: 1 },
        { movement: 1, read: ["G2", "0"] },
      ],
      ["C3", "C3"],
      "C3",
    ),
    [{ clefs: ["C3"], places: [4] }],
  );
  // A cello whose tenor clef stood as read in the second movement: it stands in
  // the third as well.
  assert.deepEqual(
    readLast(
      [
        { movement: 0, read: ["F4", "0"] },
        { movement: 1 },
        { movement: 1, read: ["C4", "0"] },
        { movement: 2 },
        { movement: 2, read: ["C4", "0"] },
      ],
      ["F4", "F4", "F4"],
      "C4",
    ),
    [{ clefs: ["C4"], places: [4] }],
  );
});

test("a clef read rightly since it was corrected is no longer taken for the misreading", () => {
  // A viola misread in the first movement only; in the third it enters in a
  // treble clef.
  assert.deepEqual(
    readLast(
      [
        { movement: 0, read: ["G2", "0"] },
        { movement: 1, read: ["C3", "0"] },
        { movement: 2 },
        { movement: 2, read: ["G2", "0"] },
      ],
      ["C3", "C3", "C3"],
      "G2",
    ),
    [{ clefs: ["G2"], places: [4] }],
  );
});

test("a percussion staff printed in a movement's first system stays one, also where no clef is read there", () => {
  assert.deepEqual(
    readLast(
      [
        { movement: 0, read: ["G2", "0"] },
        { movement: 1, read: [null, "0"] },
        { movement: 1, read: ["F4", "1s"] },
      ],
      ["perc", "perc"],
      "perc",
    ).map(({ clefs }) => clefs),
    [[], ["perc"]],
  );
});

test("a pitched staff printed at a movement's start without a clef read keeps the change of clef after it", () => {
  // A cello in the bass clef, which the definition keeps, then in a tenor clef.
  const read = (clef: Clef) =>
    readLast(
      [
        { movement: 0, read: ["F4", "0"] },
        { movement: 1, read: [null, "0"] },
        { movement: 1, read: ["C4", "0"] },
      ],
      ["F4", "F4"],
      clef,
    );
  assert.deepEqual(read("F4")[0], { clefs: [], places: [4] });
  assert.deepEqual(read("C4")[1], { clefs: ["C4"], places: [4] });
});
