import assert from "node:assert/strict";
import { test } from "node:test";
import { commentAnchor, type CommentRow } from "../campaign-tables.ts";
import { measuresNamed } from "../measure-marks.ts";

// Two movements that count from 1, on pages of three measures.
const LABELS = ["0", "1", "2", "3", "4", "1", "2", "3", "3a"];

test("a comment's measures are found on its page and run on to the next", () => {
  assert.deepEqual(measuresNamed(LABELS, { m1: 2, m2: 3 }, [0, 3]), [2, 3]);
  assert.deepEqual(measuresNamed(LABELS, { m1: 2, m2: 3 }, [6, 9]), [6, 7, 8]);
});

test("the run ends where the labels count anew", () => {
  assert.deepEqual(
    measuresNamed(LABELS, { m1: 1, m2: 4 }, [0, 3]),
    [1, 2, 3, 4],
  );
});

test("without the page, or where it has none of them, the first match counts", () => {
  assert.deepEqual(measuresNamed(LABELS, { m1: 2, m2: 2 }, null), [2]);
  assert.deepEqual(measuresNamed(LABELS, { m1: 4, m2: 4 }, [6, 9]), [4]);
  assert.deepEqual(measuresNamed(LABELS, { m1: 9, m2: 9 }, [6, 9]), []);
});

test("a comment on a page alone names no measure, one on measure 0 the pickup", () => {
  const named = (measure_start: string) =>
    measuresNamed(
      LABELS,
      commentAnchor({
        page: "1",
        measure_start,
        measure_end: "",
      } as CommentRow),
      [0, 3],
    );
  assert.deepEqual(named(""), []);
  assert.deepEqual(named("3a"), []);
  assert.deepEqual(named("0"), [0]);
});

test("a pickup is looked for on the comment's page only", () => {
  assert.deepEqual(measuresNamed(LABELS, { m1: 0, m2: 0 }, [3, 6]), []);
});

test("a measure without a number does not end the run", () => {
  assert.deepEqual(
    measuresNamed(["1", "", "2", "3"], { m1: 1, m2: 2 }, [0, 4]),
    [0, 2],
  );
});
