import { test } from "node:test";
import assert from "node:assert/strict";

import { definitionStates } from "../encoding-structure.ts";
import {
  encodingProposal,
  sectionNameOf,
  type ProposedMeasure,
} from "../encoding-proposal.ts";
import { parseFacsimileMei } from "../mei-facsimile.ts";
import { placedEncoding } from "../encoding-movements.ts";
import {
  proposedChange,
  proposedChanges,
  withEncodingStaves,
} from "../setup/segment-definitions.ts";
import { clonePages, editPagesFrom } from "../zones/edit-pages.ts";
import { proposalText, withProposal } from "../zones/proposal.ts";
import { alignTo, measure, skeleton, upload } from "./encoding-fixture.ts";

const DEF =
  `<scoreDef><staffGrp>` +
  `<staffDef n="1" lines="5" clef.shape="G" clef.line="2"><keySig sig="1s"/><meterSig count="2" unit="4"/></staffDef>` +
  `<staffDef n="2" lines="5" clef.shape="G" clef.line="2" trans.diat="-1" trans.semi="-2"><keySig sig="3s"/><meterSig count="2" unit="4"/></staffDef>` +
  `<staffDef n="3" lines="5" clef.shape="F" clef.line="4"><meterSig count="2" unit="4"/></staffDef>` +
  `</staffGrp></scoreDef>`;
/** A change of every staff's key, the timpani (staff 3) without one. */
const keys = (a: string, b: string, c: string) =>
  `<scoreDef><staffGrp><staffDef n="1"><keySig sig="${a}"/></staffDef><staffDef n="2"><keySig sig="${b}"/></staffDef><staffDef n="3"><keySig sig="${c}"/></staffDef></staffGrp></scoreDef>`;
const m = (n: number, attrs = "") => measure(n, 3, attrs);

// Eight measures: "Marsch" (1–4) with an ending pair, "Trio2" (5–8) with a
// change of key at its start, written before the end of the section before,
// and a change of meter and transposition at 7.
const FILE = upload(
  `<section xml:id="Marsch">${m(1, ' left="rptstart"')}${m(2)}` +
    `<ending n="1.">${m(3, ' right="rptend"')}</ending><ending n="2.">${m(4)}</ending>` +
    `${keys("2s", "4s", "0")}</section>` +
    `<section xml:id="Trio2">${m(5)}${m(6, ' right="rptstart"')}` +
    `<scoreDef><meterSig count="3" unit="4"/></scoreDef><staffDef n="2" trans.diat="-2" trans.semi="-3"><keySig sig="1f"/></staffDef>` +
    `${m(7)}${m(8).replace("</measure>", '<repeatMark func="daCapo" staff="1" tstamp="3">D.C.</repeatMark></measure>')}</section>`,
  DEF,
);

const align = (file: string, measures: number, pins = []) => {
  const current = skeleton([measures], 1);
  const aligned = alignTo(current, file, { pins });
  return {
    aligned,
    proposal: encodingProposal(file, aligned.record),
  };
};
const marks = (proposal: ProposedMeasure[]) =>
  proposal.map(({ scoreDef: _, change, ...rest }) => ({
    ...rest,
    ...(Object.keys(change).length ? { change } : {}),
  }));

test("definitionStates: the score's key and meter apart from what else a definition says", () => {
  const states = definitionStates(FILE);
  assert.deepEqual(states[4].change, { keysig: "2s" });
  // The timpani's own key stays with its staff.
  assert.equal(states[4].kept.length, 1);
  assert.match(states[4].kept[0], /<staffDef n="3" keysig="0"\/>/);
  assert.doesNotMatch(states[4].kept[0], /n="1"|n="2"/);
  assert.equal(states[4].def.staves[2].keysig, "0");
  // The clarinet's follows its transposition.
  assert.equal(states[4].def.staves[1].keysig, undefined);
  assert.deepEqual(states[6].change, { meterCount: "3", meterUnit: "4" });
  // A new transposition keeps the key written with it.
  assert.equal(states[6].kept.length, 1);
  assert.match(
    states[6].kept[0],
    /^<staffDef n="2" trans.diat="-2" trans.semi="-3" keysig="1f"\/>$/,
  );
  assert.equal(states[6].def.staves[1].transDiat, -2);
});

test("definitionStates: a change that states only the beats keeps the unit in force", () => {
  const states = definitionStates(
    upload(
      `<section>${m(1)}<scoreDef meter.count="3"/>${m(2)}<scoreDef><meterSig count="6" unit="8"/></scoreDef>${m(3)}<scoreDef meter.count="9"/>${m(4)}</section>`,
      DEF,
    ),
  );
  assert.deepEqual(
    states.map(({ def }) => `${def.meterCount}/${def.meterUnit}`),
    ["2/4", "3/4", "6/8", "9/8"],
  );
});

test("encodingProposal: sections, changes, repeats, endings and signs at their measures", () => {
  const { aligned, proposal } = align(FILE, 8);
  assert.equal(aligned.summary.kind, "complete");
  assert.deepEqual(marks(proposal), [
    { sectionName: "Marsch", rptStart: true },
    {},
    { ending: "1", rptEnd: true },
    { ending: "2" },
    {
      division: "section",
      sectionName: "Trio 2",
      change: { keysig: "2s" },
      // The timpani, without a key signature.
      keyed: [3],
    },
    {},
    {
      rptStart: true,
      change: { meterCount: "3", meterUnit: "4" },
      keyed: [2],
    },
    { signs: ["daCapo"] },
  ]);
  assert.equal(proposal[4].scoreDef.keysig, "2s");
  assert.equal(proposal[7].scoreDef.meterCount, "3");
});

test("plain signs written as <dir> are proposed and left out of the score, other texts stay", () => {
  const dir = (text: string, attrs: string) =>
    `<dir ${attrs}><rend halign="center">${text}</rend></dir>`;
  const add = (xml: string, ...dirs: string[]) =>
    xml.replace("</measure>", `${dirs.join("")}</measure>`);
  const segno = (staff: number) =>
    dir("𝄋", `staff="${staff}" tstamp="0" place="above" type="segno"`);
  const file = upload(
    `<section>${add(m(1), segno(1), segno(3))}` +
      `${add(m(2), dir("Fine", 'staff="3" tstamp="3" place="below"'))}` +
      `${add(m(3), dir("𝄌", 'staff="1" tstamp="4" place="above"'))}` +
      `${add(m(4), dir("D.C. bis zum dann Schluss", 'staff="3" tstamp="2"'), dir("𝄌", 'staff="3" tstamp="1" place="below"'))}</section>`,
    DEF,
  );
  const { aligned, proposal } = align(file, 4);
  assert.deepEqual(marks(proposal), [
    { signs: ["segno"] },
    { signs: ["fine"] },
    {},
    {},
  ]);
  const { mei } = aligned.merged;
  assert.doesNotMatch(mei, /𝄋|Fine/);
  assert.equal(mei.match(/𝄌/g)?.length, 2);
  assert.match(mei, /D\.C\. bis zum dann Schluss/);
});

test("alignment by segment: the file's repeats are no conflict, its key, meter and signs stay out of the score", () => {
  const { aligned } = align(FILE, 8);
  assert.equal(aligned.summary.conflicts, 0);
  const { mei } = aligned.merged;
  assert.doesNotMatch(mei, /rptstart|rptend|<ending|repeatMark/);
  assert.equal(parseFacsimileMei(mei).defChanges, undefined);
  assert.doesNotMatch(mei, /<keySig|<meterSig/);
  assert.match(mei, /trans\.diat="-2"/);
});

test("encodingProposal: marks at a file measure without a place go to the next one with a place", () => {
  // The page lacks measures 5 and 6: the section and its key start at 7.
  const { proposal } = align(FILE, 6, [
    { box: 4, slot: { measure: 6, part: 0 } },
    { box: 5, slot: { measure: 7, part: 0 } },
  ] as never);
  assert.equal(proposal[4].division, "section");
  assert.equal(proposal[4].sectionName, "Trio 2");
  assert.deepEqual(proposal[4].change, {
    keysig: "2s",
    meterCount: "3",
    meterUnit: "4",
  });
});

test("encodingProposal: a later <mdiv> is a movement with its own definition", () => {
  const one = `<mdiv label="Allegro"><score>${DEF}<section>${m(1)}${m(2)}</section></score></mdiv>`;
  const two = one
    .replace("Allegro", "Finale")
    .replace('sig="1s"', 'sig="1f"')
    .replace('sig="3s"', 'sig="1s"');
  const file = FILE.replace(
    /<mdiv>[\s\S]*<\/mdiv>/,
    () => one + two.replace(/xml:id="[^"]*"/g, ""),
  );
  const { proposal } = align(file, 4);
  assert.deepEqual(marks(proposal)[0], { mdivName: "Allegro" });
  assert.equal(proposal[2].division, "mdiv");
  assert.equal(proposal[2].mdivName, "Finale");
  assert.equal(proposal[2].scoreDef.keysig, "1f");
});

test("encodingProposal: double and final barlines beside repeats and endings, and what the merge keeps is what is proposed", () => {
  const file = upload(
    `<section>${m(1, ' right="dbl"')}<scoreDef meter.count="3" meter.unit="4"/>${m(2, ' left="rptstart"')}` +
      `<ending n="1.">${m(3, ' right="rptend"')}</ending><ending n="2.">${m(4)}</ending>` +
      `${m(5, ' left="dbl"')}${m(6)}${m(7, ' right="end"')}</section>`,
    DEF,
  );
  const { aligned, proposal } = align(file, 7);
  const barlines = (of: { barline?: string }[]) => of.map((z) => z.barline);
  const none = undefined;
  const expected = ["dbl", none, none, "dbl", none, none, "end"];
  assert.deepEqual(barlines(proposal), expected);
  assert.deepEqual(
    barlines(parseFacsimileMei(aligned.merged.mei).pages[0].zones),
    expected,
  );
  assert.doesNotMatch(aligned.merged.mei, /left="dbl"/);
  assert.equal(proposal[1].rptStart, true);
  assert.equal(proposal[3].ending, "2");
  // The page lacks measure 7: its barline stands at the end of measure 6.
  const short = align(file, 6);
  assert.deepEqual(barlines(short.proposal), [...expected.slice(0, 5), "end"]);
  assert.deepEqual(
    barlines(parseFacsimileMei(short.aligned.merged.mei).pages[0].zones),
    [...expected.slice(0, 5), "end"],
  );

  // Taken over in the task: set, counted, and nothing left to take.
  const pages = editPagesFrom({
    model: parseFacsimileMei(skeleton([7], 1)),
    regions: [],
    imageUrls: [""],
  });
  const segment = { id: "mdiv-1", label: "", from: 0, to: 7 };
  const scope = { ...segment, pages: [0, 0] as [number, number] };
  assert.equal(
    proposalText(proposal, scope),
    "2 measures with a repeat, 2 double barlines, 1 final barline, 2 endings",
  );
  const taken = withProposal(pages, proposal, scope)!;
  assert.deepEqual(barlines(taken[0].zones), expected);
  assert.equal(withProposal(taken, proposal, scope), null);
  taken[0].zones[0].barline = "single";
  assert.ok(withProposal(taken, proposal, scope));
});

test("encodingProposal: a record that cannot be read throws", () => {
  assert.throws(() => encodingProposal(FILE, "{}"), /placement cannot be read/);
});

test("sectionNameOf: the label, else an xml:id typed as a name", () => {
  assert.equal(sectionNameOf("Trio I", "s1abc"), "Trio I");
  assert.equal(sectionNameOf("", "Walzer1"), "Walzer 1");
  assert.equal(sectionNameOf("", "Tempo_di_Valse"), "Tempo di Valse");
  assert.equal(sectionNameOf("", "Durchführung"), "Durchführung");
  for (const id of [
    "s1x2ab9",
    "u-section-1",
    "section-1-2",
    "Section1",
    "m-12",
  ])
    assert.equal(sectionNameOf("", id), "", id);
});

test("withProposal: the encoding's marks replace the task's own, and nothing else", () => {
  const { aligned, proposal } = align(FILE, 8);
  const pages = editPagesFrom({
    model: parseFacsimileMei(aligned.merged.mei),
    regions: [],
    imageUrls: [""],
  });
  pages[0].zones[1].rptStart = true;
  const divided = withProposal(pages, proposal, null)!;
  assert.equal(divided[0].zones[4].division, "section");
  assert.equal(divided[0].zones[4].sectionName, "Trio 2");
  assert.equal(divided[0].zones[1].rptStart, true);
  assert.equal(divided[0].zones[2].ending, undefined);
  // Taken over, there is nothing left to take.
  assert.equal(withProposal(divided, proposal, null), null);
  // Nor after a section of one's own, but after one of the encoding's is gone.
  const own = clonePages(divided);
  Object.assign(own[0].zones[2], { division: "section", sectionName: "Coda" });
  assert.equal(withProposal(own, proposal, null), null);
  own[0].zones[4].division = undefined;
  assert.ok(withProposal(own, proposal, null));
  const segment = {
    id: "section-1-1",
    label: "Marsch",
    from: 0,
    to: 4,
    pages: [0, 0] as [number, number],
  };
  const repeated = withProposal(divided, proposal, segment)!;
  assert.equal(repeated[0].zones[0].rptStart, true);
  assert.equal(repeated[0].zones[1].rptStart, undefined);
  assert.equal(repeated[0].zones[2].ending, "1");
  assert.equal(repeated[0].zones[7].signs, undefined);
  assert.equal(proposalText(proposal, null), "2 sections");
  assert.equal(
    proposalText(proposal, segment),
    "2 measures with a repeat, 2 endings",
  );
  assert.equal(withProposal(pages, proposal.slice(1), null), null);
});

/** The measures with a change within movements that start at `starts`. */
const placesIn = (proposal: ProposedMeasure[], starts: number[]) => [
  ...proposedChanges(
    proposal,
    starts.map((measure) => ({ measure, staves: [] })),
  ).keys(),
];

test("the changes of an encoding with their places and values, in the staves chosen for a movement", () => {
  const { aligned, proposal } = align(FILE, 8);
  // The section starts at 4 with a new key; the first measure and movement
  // starts of the score's own have a definition instead.
  assert.deepEqual(placesIn(proposal, [0]), [4, 6]);
  assert.deepEqual(placesIn(proposal, [0, 4]), [6]);
  const movement = (measure: number) => ({
    measure,
    label: String(measure + 1),
    at: { page: 0, zone: measure },
    scoreDef: {
      ...proposal[0].scoreDef,
      staves: proposal[0].scoreDef.staves.map((s, i) => ({
        ...s,
        id: `own-${i}`,
      })),
    },
  });
  const model = parseFacsimileMei(aligned.score);
  model.pages[0].zones[4].id = "second";
  const opened = (recorded = {}) =>
    withEncodingStaves(
      [movement(0), movement(4)],
      model,
      placedEncoding(FILE, aligned.record),
      recorded,
    ).movements[1].scoreDef;
  const def = opened();
  assert.equal(def.keysig, "2s");
  assert.deepEqual(
    def.staves.map((s) => s.source),
    [1, 2, 3],
  );
  // The clarinet's key comes with its new transposition.
  assert.deepEqual(proposedChange(proposal, 6, def.staves, 4), {
    meterCount: "3",
    meterUnit: "4",
    staffKeys: { 2: "1f" },
  });
  // Where the movement's staves are recorded, its definition stays, and a
  // staff's key follows its source.
  const own = opened({ second: [2, null, 1] });
  assert.equal(own.staves[2].id, "own-2");
  assert.deepEqual(
    own.staves.map((s) => s.source),
    [2, null, 1],
  );
  assert.deepEqual(proposedChange(proposal, 6, own.staves, 4)?.staffKeys, {
    1: "1f",
  });
  // Staves without a source take none of the encoding's keys.
  assert.deepEqual(
    proposedChange(proposal, 6, movement(4).scoreDef.staves, 4),
    {
      meterCount: "3",
      meterUnit: "4",
    },
  );
  assert.equal(proposedChange(proposal, 5, def.staves, 4), null);
});

test("a movement of the encoding the score does not start is proposed as a change", () => {
  const file = FILE.replace(
    '<section xml:id="Trio2">',
    () => '</score></mdiv><mdiv><score><section xml:id="Trio2">',
  );
  assert.notEqual(file, FILE);
  const { proposal } = align(file, 8);
  assert.equal(proposal[4].division, "mdiv");
  assert.deepEqual(placesIn(proposal, [0]), [4, 6]);
  assert.deepEqual(placesIn(proposal, [0, 4]), [6]);
});

test("encodingProposal leaves out a repeat start whose measure has no place", () => {
  const file = upload(
    m(1) + m(2) + m(3, ' left="rptstart"') + m(4) + m(5),
    DEF,
  );
  const pins = [
    { box: 1, slot: { measure: 1, part: 0 } },
    { box: 2, slot: { measure: 3, part: 0 } },
  ];
  const { proposal } = align(file, 4, pins as never[]);
  assert.equal(
    proposal.some((measure) => measure.rptStart),
    false,
  );
  assert.equal(align(file, 5).proposal[2].rptStart, true);
});

test("a key the encoding writes for a single staff is a change of its own, for the staves chosen", () => {
  const key = (n: number, sig: string) =>
    `<staffDef n="${n}" keysig="${sig}"/>`;
  // Staff 2 changes at 2, staff 1 restates its key at 4, a clef alone at 5.
  const file = upload(
    `${m(1)}${key(2, "2f")}${m(2)}${m(3)}${key(1, "1s")}${m(4)}` +
      `<staffDef n="1" clef.shape="F" clef.line="4"/>${m(5)}`,
    DEF,
  );
  const { proposal } = align(file, 5);
  assert.deepEqual(
    proposal.map(({ keyed }) => keyed),
    [undefined, [2], undefined, [1], undefined],
  );
  const changes = (sources: (number | null)[]) => [
    ...proposedChanges(proposal, [
      {
        measure: 0,
        staves: sources.map((source) => ({
          ...proposal[0].scoreDef.staves[0],
          source,
        })),
      },
    ]),
  ];
  assert.deepEqual(changes([1, 2, 3]), [[1, { staffKeys: { 2: "2f" } }]]);
  assert.deepEqual(changes([2, null]), [[1, { staffKeys: { 1: "2f" } }]]);
  assert.deepEqual(changes([1, 3]), []);
});
