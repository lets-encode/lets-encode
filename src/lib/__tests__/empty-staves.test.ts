import { test } from "node:test";
import assert from "node:assert/strict";

import {
  optimized,
  optimizes,
  withBreaksBeforeMovements,
} from "../empty-staves.ts";
import { createToolkit } from "../verovio-toolkit.ts";
import { skeleton } from "./encoding-fixture.ts";

test("a score is optimized in each of its definitions, once", () => {
  const plain = skeleton([2, 2], 2).replace(
    "</section>",
    `<scoreDef meter.count="3" meter.unit="4"/><scoreDef optimize="false" keysig="1f"/></section>`,
  );
  assert.equal(optimizes(plain), false);
  const hidden = optimized(plain);
  assert.equal(optimizes(hidden), true);
  const tags = hidden.match(/<scoreDef\b[^>]*>/g)!;
  assert.equal(tags.length, 3);
  for (const tag of tags) assert.equal(tag.split("optimize=").length, 2, tag);
  assert.match(tags[1], /meter\.count="3" meter\.unit="4"\/>$/);
  assert.equal(optimized(hidden), hidden);
});

test("the first system of every movement shows all its staves", async () => {
  // Per movement three systems on a page of their own; staff 1 plays in the
  // first, staff 2 in the second, both in the third.
  const measure = (n: number, staves: number, playing: number[]) =>
    `<measure n="${n}">${Array.from(
      { length: staves },
      (_, i) =>
        `<staff n="${i + 1}"><layer n="1">${playing.includes(i + 1) ? '<note dur="1" pname="c" oct="4"/>' : "<mRest/>"}</layer></staff>`,
    ).join("")}</measure>`;
  const movement = (page: number, staves: number) =>
    `<mdiv><score><scoreDef meter.count="4" meter.unit="4"><staffGrp>${Array.from({ length: staves }, (_, i) => `<staffDef n="${i + 1}" lines="5" clef.shape="G" clef.line="2"/>`).join("")}</staffGrp></scoreDef>` +
    `<section><pb n="${page}"/>${measure(1, staves, [1])}<sb/>${measure(2, staves, [2])}<sb/>${measure(3, staves, [1, 2])}</section></score></mdiv>`;
  const mei = withBreaksBeforeMovements(
    optimized(
      `<mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.1"><meiHead><fileDesc><titleStmt><title/></titleStmt><pubStmt/></fileDesc></meiHead><music><body>${movement(1, 3)}${movement(2, 4)}${movement(3, 5)}</body></music></mei>`,
    ),
  );
  assert.equal(mei.match(/<pb/g)!.length, 3);
  assert.match(mei, /<section><pb n="1"\/><measure/);
  const tk = await createToolkit();
  tk.setOptions({ mdivAll: true, breaks: "encoded", condense: "encoded" });
  assert.ok(tk.loadData(mei));
  const staves = Array.from({ length: tk.getPageCount() }, (_, p) =>
    tk
      .renderToSVG(p + 1)
      .split('class="measure"')
      .slice(1)
      .map((text) => text.match(/class="staff"/g)!.length),
  );
  assert.deepEqual(staves, [
    [3, 1, 2],
    [4, 1, 2],
    [5, 1, 2],
  ]);
});
