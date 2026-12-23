import { test } from "node:test";
import assert from "node:assert/strict";

import { labelWords, type OcrWord } from "../ocr.ts";

const word = (text: string, ...box: OcrWord["box"]): OcrWord => ({ text, box });

test("a number behind a name on its line belongs to the label", () => {
  // The margin of a page of a string quartet, as the recognition reads it.
  const read = [
    word("16", 100, 80, 125, 97),
    word("Violin", 124, 272, 168, 284),
    word("1", 174, 273, 181, 284),
    word("Violin", 124, 338, 168, 350),
    word("2", 174, 338, 181, 350),
    word("Violoncello", 101, 499, 181, 511),
    word("10", 101, 578, 120, 591),
    word("|", 141, 1128, 151, 1139),
  ];
  assert.deepEqual(
    labelWords(read)
      .sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0])
      .map((w) => w.text),
    ["Violin", "1", "Violin", "2", "Violoncello"],
  );
});

test("several numbers follow one another; a brace or a number apart does not", () => {
  const horn = word("Horn", 20, 100, 60, 112);
  const texts = (...rest: OcrWord[]) =>
    labelWords([...rest, horn]).map((w) => w.text);
  assert.deepEqual(
    texts(word("2.", 78, 100, 86, 112), word("1.", 66, 100, 74, 112)),
    ["Horn", "1.", "2."],
  );
  // As high as two staves, below the name, before it, too far off.
  assert.deepEqual(texts(word("1", 66, 60, 74, 160)), ["Horn"]);
  assert.deepEqual(texts(word("1", 30, 116, 38, 128)), ["Horn"]);
  assert.deepEqual(texts(word("12", 4, 100, 16, 112)), ["Horn"]);
  assert.deepEqual(texts(word("5", 100, 100, 108, 112)), ["Horn"]);
});
