import { test } from "node:test";
import assert from "node:assert/strict";

import { defaultPanelWidth, lanesWidth } from "../side-panels.ts";

test("the board's default panel leaves room for four lanes where it can", () => {
  assert.equal(lanesWidth(4), 844);
  assert.equal(lanesWidth(3), 630);
  assert.equal(defaultPanelWidth(1280, 800, "score"), 400);
  assert.equal(defaultPanelWidth(1280, 800, "board"), 358);
  assert.equal(defaultPanelWidth(1440, 900, "board"), 400);
  // Four lanes do not fit beside the narrowest panel either.
  assert.equal(defaultPanelWidth(1150, 800, "board"), 400);
  // A short window gives the panel its half.
  assert.equal(defaultPanelWidth(1000, 450, "board"), 500);
});
