import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boxChanges,
  joinedChanges,
  movedPins,
  numberedPages,
} from "../align/boxes.ts";
import { boxChangesOf } from "../encoding-align.ts";
import { alignEncoding } from "../encoding-merge.ts";
import { parseFacsimileMei, type ZoneModel } from "../mei-facsimile.ts";
import { measure, skeleton, upload } from "./encoding-fixture.ts";

const current = skeleton([4], 1);
const own = parseFacsimileMei(current).pages;
const ids = (zones: ZoneModel[]) => zones.map((z) => z.id);

/** The pages with the third box removed and a new one in front of the first. */
const corrected = () => {
  const [a, b, , d] = own[0].zones;
  const added: ZoneModel = {
    box: { ulx: 0, uly: 0, lrx: 5, lry: 5 },
    label: "1",
    pb: true,
    sb: false,
  };
  return numberedPages(current, [
    { ...own[0], zones: [added, { ...a, pb: false }, b, d] },
  ]);
};

test("corrected pages keep the measures' ids, a new box gets an unused one, and the changes name them", () => {
  const pages = corrected();
  assert.deepEqual(ids(pages[0].zones), [
    "measure-5",
    "measure-1",
    "measure-2",
    "measure-4",
  ]);
  // Numbered again, they stay as they are: the draft of a draft.
  assert.deepEqual(numberedPages(current, pages), pages);
  const changes = boxChanges(own, pages);
  assert.ok(changes.changed.includes("measure-5"));
  assert.ok(!changes.changed.includes("measure-2"));
  assert.deepEqual(changes.removed, ["measure-3"]);
  assert.deepEqual(joinedChanges(changes, changes), changes);
  assert.deepEqual(boxChanges(own, own), { changed: [], removed: [] });
});

test("fixed links stay on their measures when boxes are added and removed", () => {
  const slot = (measure: number) => ({ measure, part: 0 });
  assert.deepEqual(
    movedPins(
      [
        { box: 0, slot: slot(0) },
        { box: 2, slot: slot(2) },
        { box: 3, slot: null },
      ],
      ids(own[0].zones),
      ids(corrected()[0].zones),
    ),
    [
      { box: 1, slot: slot(0) },
      { box: 3, slot: null },
    ],
  );
});

test("the encoding is aligned with the corrected boxes, and the record names them", () => {
  const file = upload([1, 2, 3, 4, 5].map((n) => measure(n, 1)).join(""));
  const [first] = own[0].zones;
  const aligned = alignEncoding({
    current,
    corrected: null,
    upload: file,
    preparation: "measure-detection",
    division: "segment",
    pins: [],
    pages: numberedPages(current, [
      {
        ...own[0],
        zones: [
          ...own[0].zones,
          { ...first, id: undefined, zoneId: undefined, pb: false },
        ],
      },
    ]),
  });
  assert.equal(aligned.summary.kind, "complete");
  assert.equal(aligned.layout.length, 5);
  // The score gets the box and keeps its rests, the preview has the notes.
  assert.equal(aligned.score.match(/<mRest/g)?.length, 5);
  assert.doesNotMatch(aligned.score, /<note/);
  assert.match(aligned.merged.mei, /<note/);
  assert.deepEqual(boxChangesOf(aligned.record), {
    changed: ["measure-5"],
    removed: [],
  });
  assert.deepEqual(boxChangesOf(null), { changed: [], removed: [] });
});
