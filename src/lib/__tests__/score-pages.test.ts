import { test } from "node:test";
import assert from "node:assert/strict";

import { loadScore, withinPage } from "../score-pages.ts";
import { createToolkit } from "../verovio-toolkit.ts";

/** A score of movements, each a list of pages, each a list of systems, each
    the staves that play in its one measure. */
function score(staves: number, movements: number[][][][]): string {
  const measure = (n: number, playing: number[]) =>
    `<measure xml:id="m${n}" n="${n}">${Array.from(
      { length: staves },
      (_, i) =>
        `<staff n="${i + 1}"><layer n="1">${playing.includes(i + 1) ? '<note dur="1" pname="c" oct="4"/>' : "<mRest/>"}</layer></staff>`,
    ).join("")}</measure>`;
  const defs = Array.from(
    { length: staves },
    (_, i) => `<staffDef n="${i + 1}" lines="5" clef.shape="G" clef.line="2"/>`,
  ).join("");
  let n = 0;
  const body = movements
    .map(
      (pages) =>
        `<mdiv><score><scoreDef meter.count="4" meter.unit="4"><staffGrp>${defs}</staffGrp></scoreDef><section>${pages
          .map(
            (systems) =>
              `<pb/>${systems.map((playing) => measure(++n, playing)).join("<sb/>")}`,
          )
          .join("")}</section></score></mdiv>`,
    )
    .join("");
  return `<mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.1"><meiHead><fileDesc><titleStmt><title/></titleStmt><pubStmt/></fileDesc></meiHead><music><body>${body}</body></music></mei>`;
}

const all = (staves: number) => Array.from({ length: staves }, (_, i) => i + 1);

/** Per page, the space above the highest and below the lowest staff line, as
    shares of the page's height. */
async function margins(
  mei: string,
  options: { encodedBreaks: boolean; emptyStaves?: boolean },
) {
  const tk = await createToolkit();
  tk.setOptions({ footer: "none", svgViewBox: true, mdivAll: true });
  assert.ok(loadScore(tk, mei, options));
  return Array.from({ length: tk.getPageCount() }, (_, p) => {
    const svg = withinPage(tk, p + 1, tk.renderToSVG(p + 1));
    const height = Number(
      /class="definition-scale"[^>]*viewBox="0 0 \d+ (\d+)"/.exec(svg)![1],
    );
    const top = Number(
      /class="page-margin" transform="translate\(\d+, (\d+)\)"/.exec(svg)![1],
    );
    // How far withinPage moved the systems.
    const moved = Number(
      /class="system" transform="translate\(0, (-?\d+)\)"/.exec(svg)?.[1] ?? 0,
    );
    const lines = [
      ...svg.matchAll(/<path d="M\d+ (\d+) L\d+ \1" stroke-width/g),
    ].map(([, y]) => top + moved + Number(y));
    return {
      above: Math.min(...lines) / height,
      below: 1 - Math.max(...lines) / height,
    };
  });
}

test("a page with one system fills its page beside pages with two", async () => {
  const system = all(16);
  const pages = await margins(
    score(16, [[[system], [system, system], [system]]]),
    { encodedBreaks: true },
  );
  assert.equal(pages.length, 3);
  for (const { above, below } of pages) {
    assert.ok(above > 0.03 && above < 0.12, `above ${above}`);
    assert.ok(below > 0.03 && below < 0.12, `below ${below}`);
  }
});

test("a few staves stay together on a page that is not full", async () => {
  const two = all(2);
  const full = Array.from({ length: 12 }, () => two);
  const [sparse, dense] = await margins(score(2, [[[two], full, full]]), {
    encodedBreaks: true,
  });
  assert.ok(sparse.above < 0.12);
  assert.ok(sparse.below > 0.5, `below ${sparse.below}`);
  assert.ok(dense.below < 0.12, `below ${dense.below}`);
});

test("no page runs over where a movement begins with staves left out", async () => {
  const system = all(4);
  const pages = await margins(
    score(4, [
      [[system, system, system, system]],
      [[system, [1, 2], [1, 2, 3]]],
    ]),
    { encodedBreaks: true, emptyStaves: false },
  );
  assert.equal(pages.length, 2);
  for (const { above, below } of pages) {
    assert.ok(above > 0.03, `above ${above}`);
    assert.ok(below > 0.03, `below ${below}`);
  }
});

test("a page Verovio breaks itself is filled too", async () => {
  const system = all(9);
  const [first] = await margins(
    score(9, [[Array.from({ length: 60 }, () => system)]]).replace(
      /<[ps]b\/>/g,
      "",
    ),
    { encodedBreaks: false },
  );
  assert.ok(first.above > 0.02 && first.above < 0.12, `above ${first.above}`);
  assert.ok(first.below > 0.02 && first.below < 0.12, `below ${first.below}`);
});

test("the pages grow with a system taller than a page", async () => {
  const unbroken = (mei: string) => mei.replace(/<[ps]b\/>/g, "");
  const systems = (staves: number, measures: number) => [
    Array.from({ length: measures }, () => all(staves)),
  ];
  const tall = unbroken(score(24, [systems(24, 40)]));
  // The first movement fits its page, the second defines more staves.
  const second = tall.replace(
    "<body>",
    `<body>${/<mdiv>.*<\/mdiv>/.exec(unbroken(score(4, [systems(4, 20)])).replaceAll('xml:id="m', 'xml:id="a'))![0]}`,
  );
  for (const mei of [tall, second])
    for (const { above, below } of await margins(mei, {
      encodedBreaks: false,
    })) {
      assert.ok(above > 0.02, `above ${above}`);
      assert.ok(below > 0.02, `below ${below}`);
    }
});

test("the pages grow where only the notes below the last staff run over", async () => {
  const mei = score(16, [[Array.from({ length: 20 }, () => all(16))]])
    .replace(/<[ps]b\/>/g, "")
    .replace(
      /(<staff n="16"><layer n="1"><note dur="1" pname="c" oct=)"4"/g,
      '$1"1"',
    );
  const [{ below }] = await margins(mei, { encodedBreaks: false });
  // The lowest line is a ledger line.
  assert.ok(below > 0.015, `below ${below}`);
});
