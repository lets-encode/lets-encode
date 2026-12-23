import { test } from "node:test";
import assert from "node:assert/strict";

import { fieldAt } from "../setup/preview-fields.ts";

/** Edges as a DOMRect has them: read from its prototype. */
class Rect {
  #edges: [number, number];
  constructor(left: number, right: number) {
    this.#edges = [left, right];
  }
  get left() {
    return this.#edges[0];
  }
  get right() {
    return this.#edges[1];
  }
}

test("a click on a staff's opening means the name, clef, key or time signature", () => {
  const signs = {
    clef: new Rect(110, 130),
    key: new Rect(140, 150),
    meter: new Rect(160, 180),
  };
  const at = (x: number) => fieldAt(x, 100, signs);
  assert.equal(at(60), "name");
  assert.equal(at(104), "clef");
  assert.equal(at(134), "clef");
  assert.equal(at(137), "key");
  assert.equal(at(145), "key");
  assert.equal(at(170), "meter");
  assert.equal(at(185), "meter");
  assert.equal(at(200), null, "the music has no field");
});

test("a sign that is not drawn is not clicked", () => {
  const signs = { clef: new Rect(110, 130), key: new Rect(0, 0) };
  assert.equal(fieldAt(134, 100, signs), "clef");
  assert.equal(fieldAt(150, 100, signs), null);
  assert.equal(fieldAt(150, 100, {}), null);
});
