import { test } from "node:test";
import assert from "node:assert/strict";

import { readMeasures } from "../encoding-align.ts";
import { unevenMeasures } from "../encoding-durations.ts";

const note = (dur: number | string, rest = "") =>
  `<note dur="${dur}" oct="4" pname="c"${rest}/>`;
const quarters = (n: number) => note(4).repeat(n);
/** A measure with one entry per staff: its content, or the content of its layers. */
const measure = (
  n: number,
  staves: (string | string[])[],
  attributes = "",
): string =>
  `<measure n="${n}"${attributes}>${staves
    .map(
      (content, s) =>
        `<staff n="${s + 1}">${[content]
          .flat()
          .map((layer, l) => `<layer n="${l + 1}">${layer}</layer>`)
          .join("")}</staff>`,
    )
    .join("")}</measure>`;
const DEF = `<scoreDef meter.count="4" meter.unit="4"><staffGrp><staffDef n="1"/><staffDef n="2"/></staffGrp></scoreDef>`;
const score = (body: string, definition = DEF) =>
  `<mei><music><body><mdiv><score>${definition}<section>${body}</section></score></mdiv></body></music></mei>`;
/** "label:staff kind" of each uneven measure. */
const uneven = (body: string, definition = DEF): string[] => {
  const mei = score(body, definition);
  return unevenMeasures(mei, readMeasures(mei)).map(
    ({ label, staves }) =>
      `${label}:${[...staves].map(([n, kind]) => `${n} ${kind}`).join(",")}`,
  );
};
const full = (n: number, attributes = "") =>
  measure(n, [quarters(4), quarters(4)], attributes);
/** Measure 2 with this content on staff 1, between full measures. */
const between = (content: string | string[], other = quarters(4)) =>
  uneven(full(1) + measure(2, [content, other]) + full(3));

test("a staff shorter or longer than the meter is named with its measure", () => {
  assert.deepEqual(between(quarters(3)), ["2:1 short"]);
  assert.deepEqual(between(quarters(5), quarters(3)), ["2:1 long,2 short"]);
  // All staves alike, away from any division of the score.
  assert.deepEqual(between(quarters(3), quarters(3)), ["2:1 short,2 short"]);
});

test("dots, tuplets, tremolos, grace notes and chords count as they sound", () => {
  for (const content of [
    note(2, ` dots="1"`) + quarters(1),
    note(2, ` dots="2"`) + note(8),
    `<note dur="2" oct="4" pname="c"><dot/></note>${quarters(1)}`,
    `<chord dur="2"><note oct="4" pname="c"/><dot/></chord>${quarters(1)}`,
    `<tuplet num="3" numbase="2"><beam>${note(4).repeat(3)}</beam></tuplet>` +
      note(2),
    `<tuplet num="3" numbase="2">${note(4).repeat(2)}<tuplet num="3" numbase="2">${note(8).repeat(3)}</tuplet></tuplet>${note(2)}`,
    `<bTrem>${note(1)}</bTrem>`,
    `<fTrem>${note(1).repeat(2)}</fTrem>`,
    note(8, ` grace="acc"`) + quarters(4),
    `<graceGrp>${note(8)}</graceGrp>${quarters(4)}`,
    `<chord dur="1"><note dur="1"/><note/></chord>`,
    `<rest dur="2"/><space dur="2"/>`,
    note(4, ` num="3" numbase="2"`).repeat(6),
  ])
    assert.deepEqual(between(content), [], content);
});

test("whole-measure rests and repeats, empty layers and unstated durations are not compared", () => {
  for (const content of [
    "<mRest/>",
    "<mRpt/>",
    "<mSpace/>",
    "",
    `<beatRpt/>${quarters(1)}`,
    `<note/>${quarters(1)}`,
  ])
    assert.deepEqual(between(content), [], content);
});

test("a second voice may be written only where it sounds", () => {
  assert.deepEqual(between([quarters(4), quarters(1)]), []);
  assert.deepEqual(between([quarters(1), "<mRest/>"]), []);
  assert.deepEqual(between([quarters(3), quarters(1)]), ["2:1 short"]);
  assert.deepEqual(between([quarters(4), quarters(5)]), ["2:1 long"]);
});

test("the first of several versions counts", () => {
  assert.deepEqual(
    between(
      `<app><lem>${note(1)}</lem><rdg>${note(2)}</rdg></app>` +
        `<choice><sic/><corr>${note(4)}</corr></choice>`,
    ),
    [],
  );
});

test("pickups and measures divided by a repeat, a section or an ending are complete", () => {
  const part = (n: number, count: number, attributes = "") =>
    measure(n, [quarters(count), quarters(count)], attributes);
  assert.deepEqual(uneven(part(0, 1) + full(1) + part(2, 3)), []);
  assert.deepEqual(
    uneven(full(1) + part(2, 3, ` right="rptend"`) + part(2, 2) + full(3)),
    [],
  );
  assert.deepEqual(
    uneven(`${full(1)}${part(2, 3)}</section><section>${full(3)}`),
    [],
  );
  assert.deepEqual(
    uneven(`${full(1)}<ending n="1">${part(2, 3)}</ending>${full(3)}`),
    [],
  );
  assert.deepEqual(
    uneven(full(1) + part(2, 2, ` metcon="false"`) + full(3)),
    [],
  );
  // One staff of a pickup differs from the others.
  assert.deepEqual(uneven(measure(0, [quarters(1), quarters(2)]) + full(1)), [
    "0:1 short,2 short",
  ]);
});

test("a measure split by a system break is completed by its other half", () => {
  const half = (n: number, count: number) =>
    measure(n, [quarters(count), quarters(count)]);
  assert.deepEqual(
    uneven(full(1) + half(2, 1) + "<sb/>" + half(2, 3) + full(3)),
    [],
  );
  assert.deepEqual(
    uneven(full(1) + half(2, 1) + "<sb/>" + half(3, 2) + full(4)),
    ["2:1 short,2 short", "3:1 short,2 short"],
  );
});

test("the meter in force is the staff's, from every form MEI writes it in", () => {
  const three = measure(2, [quarters(3), quarters(3)]);
  const change = (definition: string) =>
    uneven(
      full(1) +
        definition +
        three +
        measure(3, [quarters(3), "<mRest/>"]) +
        three,
    );
  assert.deepEqual(change(`<scoreDef meter.count="3" meter.unit="4"/>`), []);
  assert.deepEqual(
    change(`<scoreDef><meterSig count="3" unit="4"/></scoreDef>`),
    [],
  );
  assert.deepEqual(
    change(`<scoreDef><meterSig count="2+1" unit="4"/></scoreDef>`),
    [],
  );
  assert.deepEqual(
    change(
      `<scoreDef><staffGrp><staffDef n="1" meter.count="3" meter.unit="4"/><staffDef n="2"><meterSig count="6" unit="8"/></staffDef></staffGrp></scoreDef>`,
    ),
    [],
  );
  assert.deepEqual(change(`<staffDef n="1" meter.count="3" meter.unit="4"/>`), [
    "2:2 short",
  ]);
  // A meter without beats is free.
  assert.deepEqual(change(`<scoreDef><meterSig form="invis"/></scoreDef>`), []);
  assert.deepEqual(
    uneven(
      full(1) + three + full(3),
      `<scoreDef meter.sym="common"><staffGrp><staffDef n="1"/><staffDef n="2"/></staffGrp></scoreDef>`,
    ),
    ["2:1 short,2 short"],
  );
});

test("a meter signature inside a layer holds from its measure on", () => {
  const sig = `<meterSig count="3" unit="4"/>`;
  assert.deepEqual(
    uneven(
      full(1) +
        measure(2, [sig + quarters(3), sig + quarters(3)]) +
        measure(3, [quarters(3), quarters(3)]) +
        measure(4, [quarters(4), quarters(3)]) +
        measure(5, [quarters(3), quarters(3)]),
    ),
    ["4:1 long"],
  );
});

test("a movement starts with the meter of its own definition", () => {
  const next = `</section></score></mdiv><mdiv><score><scoreDef><staffGrp><staffDef n="1"/></staffGrp></scoreDef><section>`;
  assert.deepEqual(
    uneven(
      full(1) + next + measure(1, [quarters(3)]) + measure(2, [quarters(5)]),
    ),
    [],
  );
});

test("a measure without a number is named by its position", () => {
  assert.deepEqual(
    uneven(full(1) + measure(2, [quarters(3)]).replace(` n="2"`, "") + full(3)),
    ["2:1 short"],
  );
});
