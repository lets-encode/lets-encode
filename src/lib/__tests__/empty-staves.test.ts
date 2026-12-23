import { test } from "node:test";
import assert from "node:assert/strict";

import { optimized, optimizes } from "../empty-staves.ts";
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
