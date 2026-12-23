import { test } from "node:test";
import assert from "node:assert/strict";

import {
  encodingReport,
  encodingSize,
  licenceName,
  licenceNote,
  type EncodingReport,
} from "../encoding-report.ts";

const measure = (n: string | number, attributes = "") =>
  `<measure n="${n}"${attributes}><staff n="1"><layer n="1"><mRest/></layer></staff></measure>`;
const DEF = `<scoreDef><staffGrp><staffDef n="1"/></staffGrp></scoreDef>`;
const file = (
  body: string,
  { head = "", def = DEF, facsimile = "" } = {},
): string =>
  `<mei><meiHead>${head}</meiHead><music>${facsimile}<body><mdiv><score>${def}<section>${body}</section></score></mdiv></body></music></mei>`;
const report = (body: string, parts = {}, pages: string[] = []) =>
  encodingReport(file(body, parts), pages);
/** The note of `notes` whose text holds `words`; null for none. */
const noteOn = (notes: EncodingReport["check"], words: string) =>
  notes.find(({ text }) => text.includes(words)) ?? null;
const three = [1, 2, 3].map((n) => measure(n)).join("");

test("an encoding with nothing to note has its size only", () => {
  assert.deepEqual(report(three), {
    counts: ["1 movement", "3 measures", "1 staff"],
    check: [],
    info: [],
    licence: "",
  });
});

test("the size counts multi-measure rests as their measures, and the staves per movement", () => {
  const rest = `<measure n="2"><staff n="1"><layer n="1"><multiRest num="3"/></layer></staff></measure>`;
  const mei = file(measure(1) + rest);
  assert.deepEqual(encodingSize(mei), ["4 measures", "1 staff"]);
  const def = (staves: number) =>
    `<scoreDef><staffGrp>${Array.from({ length: staves }, (_, i) => `<staffDef n="${i + 1}"/>`).join("")}</staffGrp></scoreDef>`;
  const second = (staves: number) =>
    file(three, { def: def(5) }).replace(
      "</mdiv>",
      `</mdiv><mdiv><score>${def(staves)}<section>${measure(1)}</section></score></mdiv>`,
    );
  assert.deepEqual(encodingReport(second(3), []).counts, [
    "2 movements",
    "4 measures",
    "3 to 5 staves",
  ]);
  assert.deepEqual(encodingSize(second(5)), ["4 measures", "5 staves"]);
});

test("U10 counts the innermost sections and the pages the breaks give", () => {
  const mei = file(
    `<section><pb/>${measure(1)}<sb/>${measure(2)}</section>` +
      `<section><pb/>${measure(3)}<ending n="1">${measure(4)}</ending></section>`,
  );
  assert.deepEqual(encodingReport(mei, []).counts, [
    "1 movement",
    "2 sections",
    "4 measures",
    "1 staff",
    "2 pages",
  ]);
});

test("U11 names the places where the numbers do not follow on", () => {
  const jumps = (body: string) =>
    noteOn(report(body).check, "numbers do not follow")?.list ?? [];
  const numbered = (...labels: (string | number)[]) =>
    labels.map((n) => measure(n)).join("");
  assert.deepEqual(jumps(numbered(1, 2, 5, 5, 6, 1)), [
    "2 → 5",
    "5 → 5",
    "6 → 1",
  ]);
  assert.deepEqual(jumps(numbered(0, 1, 2)), []);
  assert.deepEqual(jumps(numbered(1, "X1", 2)), []);
  // A new movement, and the halves of a divided measure.
  assert.deepEqual(
    jumps(
      `${numbered(1, 2)}</section></score></mdiv><mdiv><score><section>${numbered(1, 2)}`,
    ),
    [],
  );
  assert.deepEqual(
    jumps(
      numbered(1) +
        measure(2, ` metcon="false"`) +
        measure(2, ` metcon="false"`) +
        numbered(3),
    ),
    [],
  );
});

test("U11 lets a second ending repeat the numbers of the first", () => {
  const jumps = (first: string, second: string) =>
    noteOn(
      report(
        `${measure(1)}<ending n="1">${first}</ending><ending n="2">${second}</ending>${measure(4)}`,
      ).check,
      "numbers do not follow",
    )?.list ?? [];
  const both = measure(2) + measure(3);
  assert.deepEqual(jumps(both, both), []);
  assert.deepEqual(jumps(measure(2), measure(3)), []);
  assert.deepEqual(jumps(both, measure(2)), []);
  assert.deepEqual(jumps(both, measure(3)), ["3 → 3"]);
});

test("U11 counts a multi-measure rest as its measures", () => {
  const rest = measure(2).replace("<mRest/>", `<multiRest num="4"/>`);
  assert.equal(
    noteOn(report(measure(1) + rest + measure(6)).check, "numbers"),
    null,
  );
});

test("U12 lists the measures with their staves", () => {
  const def = `<scoreDef meter.count="2" meter.unit="4"><staffGrp><staffDef n="1"/></staffGrp></scoreDef>`;
  const short = measure(2).replace("<mRest/>", `<note dur="4"/>`);
  const note = noteOn(
    report(measure(1) + short + measure(3), { def }).check,
    "time signature",
  );
  assert.deepEqual(note?.list, ["2: staff 1 too short"]);
  assert.match(note!.text, /of 1 measure do not add up/);
});

/** A score definition with these staves; an entry is a name, or a name and
    more of its `<staffDef>`. */
const staves = (...names: (string | [string, string, string?])[]) =>
  `<scoreDef><staffGrp>${names
    .map((entry, i) => {
      const [name, attributes = "", inner = ""] = [entry].flat() as string[];
      return `<staffDef n="${i + 1}"${attributes}><label>${name}</label>${inner}</staffDef>`;
    })
    .join("")}</staffGrp></scoreDef>`;

test("U13 names transposing instruments without a transposition", () => {
  const list = (def: string, body = three) =>
    noteOn(report(body, { def }).check, "transposing")?.list ?? [];
  assert.deepEqual(
    list(
      staves(
        "Clarinet in A",
        ["Corno in F", ` trans.diat="-4" trans.semi="-7"`],
        "Klarinette in C",
        "Flöte II, Piccolo",
        "Violoncello e Contrabasso",
        "1., 2. Horn in F",
        "Kontrabaß",
        ["Contrabass", ` clef.dis="8" clef.dis.place="below"`],
        ["Fl. picc.", "", `<layerDef n="1" trans.diat="7" trans.semi="12"/>`],
      ),
    ),
    [
      "Staff 1 (Clarinet in A)",
      "Staff 6 (1., 2. Horn in F)",
      "Staff 7 (Kontrabaß)",
    ],
  );
  // The name of the group, and a transposition stated later.
  const group = staves("I", "II").replace(
    "<staffGrp>",
    "<staffGrp><staffGrp><label>Hörner in F</label>",
  );
  const horns = group.replace("</staffGrp>", "</staffGrp></staffGrp>");
  assert.deepEqual(list(horns), [
    "Staff 1 (Hörner in F I)",
    "Staff 2 (Hörner in F II)",
  ]);
  assert.deepEqual(
    list(
      staves("Clarinet in A"),
      `${measure(1)}<staffDef n="1" trans.diat="-2" trans.semi="-3"/>${measure(2)}`,
    ),
    [],
  );
});

test("staves with a time signature of their own are named, at the opening and at a change", () => {
  const meter = (count: number, unit: number) =>
    ` meter.count="${count}" meter.unit="${unit}"`;
  const def = (...meters: string[]) =>
    `<scoreDef><staffGrp>${meters.map((own, i) => `<staffDef n="${i + 1}"${own}/>`).join("")}</staffGrp></scoreDef>`;
  const note = (opening: string, body = three) =>
    noteOn(report(body, { def: opening }).check, "of its own") ??
    noteOn(report(body, { def: opening }).check, "of their own");
  const [m34, m68, m24, m48] = [
    meter(3, 4),
    meter(6, 8),
    meter(2, 4),
    meter(4, 8),
  ];

  // The same one on every staff, also at a change, on the score alone, as
  // elements, and stated again.
  assert.equal(note(def(m34, m34)), null);
  assert.equal(
    note(def(m34, m34), measure(1) + def(m24, m24) + measure(2)),
    null,
  );
  const ofScore = def("", "").replace("<scoreDef", `<scoreDef${m34}`);
  assert.equal(note(ofScore, measure(1) + def(m34, m34) + measure(2)), null);
  const element = `<meterSig count="3" unit="4"/>`;
  assert.equal(
    note(
      def("", m34).replace(
        `<staffDef n="1"/>`,
        `<staffDef n="1">${element}</staffDef>`,
      ),
    ),
    null,
  );
  assert.equal(note(def("", "")), null);

  const opening = note(def(m34, m68, m68));
  assert.equal(
    opening?.text,
    "2 staves have time signatures of their own, which are not kept",
  );
  assert.deepEqual(opening?.list, ["Opening: staves 2, 3 in 6/8; kept: 3/4"]);
  assert.equal(
    note(def(m34, m68))?.text,
    "1 staff has a time signature of its own, which is not kept",
  );
  // A staff beside the score's own, and a symbol beside numbers.
  assert.deepEqual(
    note(ofScore.replace(`<staffDef n="2"`, `<staffDef n="2"${m68}`))?.list,
    ["Opening: staff 2 in 6/8; kept: 3/4"],
  );
  assert.deepEqual(note(def(` meter.sym="common"`, meter(4, 4)))?.list, [
    "Opening: staff 2 in 4/4; kept: common time",
  ]);

  // A change of all staves, of one staff alone, and back; what stays as it
  // was is named once.
  assert.deepEqual(
    note(
      def(m34, m34),
      measure(1) +
        def(m24, m48) +
        measure(2) +
        def(m24, m48) +
        measure(3) +
        def(m34, m34) +
        measure(4) +
        `<staffDef n="2"${m68}/>` +
        measure(5),
    )?.list,
    [
      "Measure 2: staff 2 in 4/8; kept: 2/4",
      "Measure 5: staff 1 in 3/4; kept: 6/8",
    ],
  );
  // A change of the score's applies to every staff.
  assert.deepEqual(
    note(
      def(m34, m68),
      `${measure(1)}<scoreDef${m24}/>${measure(2)}${measure(3)}`,
    )?.list,
    ["Opening: staff 2 in 6/8; kept: 3/4"],
  );

  const second = (opening: string) =>
    `${three}</section></score></mdiv><mdiv><score>${opening}<section>${measure(1)}`;
  assert.deepEqual(note(def(m34, m68), second(def(m34, m34)))?.list, [
    "Movement 1, opening: staff 2 in 6/8; kept: 3/4",
  ]);
  assert.deepEqual(note(def(m34, m34), second(def(m34, m68)))?.list, [
    "Movement 2, opening: staff 2 in 6/8; kept: 3/4",
  ]);
});

test("U14 names the people credited with the encoding", () => {
  const person = (name: string, role: string) =>
    `<persName role="${role}">${name}</persName>`;
  const head = `<fileDesc><titleStmt><title>T</title><respStmt>${person("A", "composer")}${person("L", "lyricist")}</respStmt></titleStmt><pubStmt><respStmt>${person("B", "encoder")}${person("C", "editor")}</respStmt><publisher><corpName>P</corpName></publisher></pubStmt></fileDesc>`;
  const note = noteOn(report(three, { head }).check, "credits");
  assert.deepEqual(note?.list, ["B (encoder)", "C (editor)"]);
});

test("U15 names versions of whole measures and staves, not those inside a staff", () => {
  const versions = (body: string) =>
    noteOn(report(body).check, "versions")?.list ?? [];
  const app = (lem: string, rdg: string) =>
    `<app><lem>${lem}</lem><rdg>${rdg}</rdg></app>`;
  assert.deepEqual(
    versions(measure(1) + app(measure(2) + measure(3), measure(2))),
    ["<app>, measure 2"],
  );
  const staff = `<staff n="1"><layer/></staff>`;
  assert.deepEqual(versions(`<measure n="4">${app(staff, staff)}</measure>`), [
    "<app>, measure 4",
  ]);
  assert.deepEqual(
    versions(measure(1).replace("<mRest/>", app("<mRest/>", "<rest/>"))),
    [],
  );
});

test("U15 names playing orders, except the one a conversion adds", () => {
  const order = `<expansion xml:id="short" plist="#a"/>`;
  assert.deepEqual(noteOn(report(order + three).info, "playing")?.list, [
    "short",
  ]);
  const head = `<encodingDesc><appInfo><application><p>Transcoded from MusicXML</p></application></appInfo></encodingDesc>`;
  assert.deepEqual(report(order + three, { head }).info, []);
  assert.equal(report(order + order + three, { head }).info.length, 1);
});

test("U17 describes the facsimile and the pages its images show", () => {
  const box = `ulx="0" uly="0" lrx="10" lry="10"`;
  const image = (n: number) => `https://iiif.example.org/p${n}`;
  const surface = (n: number) =>
    `<surface><graphic target="${image(n)}/full/max/0/default.jpg"/><zone xml:id="z${n}" ${box}/><zone type="staff" ${box}/></surface>`;
  const facsimile = `<facsimile><surface/>${surface(1)}${surface(2)}</facsimile>`;
  const body = measure(1, ` facs="#z1"`) + measure(2, ` facs="#z2"`);
  const known = report(body, { facsimile }, ["", image(2)]).info[0];
  assert.match(known.text, /facsimile of 3 pages with 2 measure boxes/);
  assert.deepEqual(known.list, [
    "2 images named",
    "1 of 2 pages with measure boxes is in this upload",
    "2 other boxes not used",
  ]);
  const unknown = report(body, { facsimile }, ["", ""]).info[0];
  assert.match(unknown.help, /not recognised/);
  assert.deepEqual(unknown.list, ["2 images named", "2 other boxes not used"]);
  assert.match(
    report(three, { facsimile: "<facsimile><surface/></facsimile>" }).info[0]
      .text,
    /1 page with no measure boxes/,
  );
});

test("U18 names staves that share players or divide an instrument", () => {
  const def = staves(
    "1., 2. Oboe",
    ["Horn I und II in F", "", `<layerDef n="1"/><layerDef n="2"/>`],
    "Horn III und IV in F",
    "1. Violine",
    "2. Violine",
    "Klavier",
    "Klavier",
    "Violoncello I",
    "Violoncello II",
  );
  const note = noteOn(report(three, { def }).info, "Mozart");
  assert.deepEqual(note?.list, [
    "Staff 1 (1., 2. Oboe): 2 players, no <layerDef>",
    "Staff 3 (Horn III und IV in F): 2 players, no <layerDef>",
    "Staves 2 and 3 (Horn in F): one instrument on 2 staves",
    "Staves 8 and 9 (Violoncello): one instrument on 2 staves",
  ]);
});

test("U16 compares the file's licence with the campaign's", () => {
  const fits = (statement: string, campaign: string) =>
    licenceNote(statement, campaign) === null;
  const by = "https://creativecommons.org/licenses/by/4.0/";
  assert.equal(fits("", "CC0-1.0"), true);
  assert.equal(fits("OpenScore (CC0)", "CC-BY-NC-SA-4.0"), true);
  assert.equal(fits(by, "CC-BY-SA-4.0"), true);
  assert.equal(fits(by, "CC0-1.0"), false);
  assert.equal(fits("CC BY-SA 4.0", "CC-BY-SA-4.0"), true);
  assert.equal(fits("CC-BY-SA", "CC-BY-4.0"), false);
  assert.equal(fits("CC BY-SA 4.0", "CC-BY-NC-SA-4.0"), false);
  assert.equal(fits("CC BY-NC 4.0", "CC-BY-4.0"), false);
  assert.equal(fits("CC BY-NC 4.0", "CC-BY-NC-SA-4.0"), true);
  assert.equal(fits("CC BY-NC-SA 4.0", "CC-BY-NC-4.0"), false);
  assert.equal(fits("CC BY-ND 4.0", "CC-BY-4.0"), false);
  assert.equal(fits("All rights reserved", "CC-BY-4.0"), false);
  assert.equal(
    licenceName(
      "Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International",
    ),
    "CC BY-NC-SA 4.0",
  );
  assert.equal(licenceName(by), "CC BY 4.0");
  assert.equal(licenceName(""), "no licence named");
});

test("the licence is read from the header's availability", () => {
  const head = `<fileDesc><pubStmt><availability><useRestrict>Free to use <ref target="https://creativecommons.org/licenses/by-nc/4.0/">here</ref></useRestrict></availability></pubStmt></fileDesc>`;
  assert.equal(licenceName(report(three, { head }).licence), "CC BY-NC 4.0");
});
