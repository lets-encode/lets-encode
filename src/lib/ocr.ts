// Text recognition (OCR) in the browser with tesseract.js, used to read the
// instrument labels printed in front of the staves for the staff naming. Its
// worker and WASM core are bundled assets and its language data is served at
// /ocr/ (vite.config.js), all from the app's own origin and loaded on first use
// only.

import type { MeasureBox } from "./mei-facsimile.ts";
import { OCR_DATA_DIR, OCR_LANGUAGES } from "./ocr-data.ts";

/** A word read, with its box in image pixels: left, top, right, bottom. */
export interface OcrWord {
  text: string;
  box: [number, number, number, number];
}

/** The smallest part of a word's confidence kept; lower readings are noise. */
const MIN_WORD_CONF = 30;

/**
 * The words of a reading that can belong to a label: those with a letter, and
 * a number that follows one on its line ("Violin 1", "Horn 1. 2."), close to it
 * and no higher. Any other word without a letter is a measure number, or a
 * brace or bracket read as text.
 */
export function labelWords(words: OcrWord[]): OcrWord[] {
  const height = ({ box }: OcrWord) => box[3] - box[1];
  const kept = words.filter((word) => /\p{L}/u.test(word.text));
  const numbers = words
    .filter((word) => /^\d+(?:[.,]\d*)*$/.test(word.text))
    .sort((a, b) => a.box[0] - b.box[0]);
  for (const word of numbers) {
    const middle = (word.box[1] + word.box[3]) / 2;
    const follows = kept.some((before) => {
      const gap = word.box[0] - before.box[2];
      return (
        middle > before.box[1] &&
        middle < before.box[3] &&
        gap >= 0 &&
        gap <= 1.5 * height(before) &&
        height(word) <= 1.25 * height(before)
      );
    });
    if (follows) kept.push(word);
  }
  return kept;
}

async function createWorker() {
  const [tesseract, worker, core] = await Promise.all([
    import("tesseract.js"),
    import("tesseract.js/dist/worker.min.js?url"),
    import("tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url"),
  ]);
  // A failed start is reported through the error handler; createWorker's
  // promise does not settle then, so the failure is raced against it.
  let failed: (e: Error) => void = () => {};
  const failure = new Promise<never>((_, reject) => (failed = reject));
  return Promise.race([
    tesseract.createWorker(OCR_LANGUAGES, tesseract.OEM.LSTM_ONLY, {
      // The worker is started from its own URL rather than a blob, so the
      // page's script policy (same origin only) covers it.
      workerPath: worker.default,
      corePath: core.default,
      workerBlobURL: false,
      langPath: `/${OCR_DATA_DIR}`,
      errorHandler: (e: unknown) =>
        failed(new Error(`text recognition could not start (${String(e)}).`)),
    }),
    failure,
  ]);
}

/**
 * The label printed in front of each staff box of each system on a page
 * image: the words read in the margin left of the staves, enlarged, each
 * given to the staff of its system whose middle is nearest, within that
 * staff's height (a label between two braced staves goes to one of them). A
 * system's margin ends where its own staves begin, so a system indented
 * further than the others (an introduction) keeps the label in its indent.
 * A word outside every system's height, such as a page foot, right of its
 * system's margin, or that no label holds (labelWords) is given to none. '' for a box with
 * no label.
 *
 * With `again`, the boxes left without a label in a system that has one are
 * read a second time, each strip of margin beside them as a line of its own.
 * That finds short labels the first reading passes over, and at times makes
 * a brace a word, so it is for labels compared with known names.
 */
export async function readStaffLabels(
  image: Blob,
  systems: MeasureBox[][],
  again = false,
): Promise<string[][]> {
  const margins = systems.map((system) =>
    system.length ? Math.min(...system.map((box) => box.ulx)) - 2 : 0,
  );
  const right = Math.max(0, ...margins);
  if (right < 10) return systems.map((system) => system.map(() => ""));
  const bitmap = await createImageBitmap(image);
  const worker = await createWorker();
  try {
    // The margin, enlarged three times, read as sparse text (page
    // segmentation 11): scattered words rather than blocks.
    const scale = 3;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(right * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable.");
    ctx.drawImage(
      bitmap,
      0,
      0,
      right,
      bitmap.height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    await worker.setParameters({ tessedit_pageseg_mode: "11" as never });
    const wordsOn = async (sheet: HTMLCanvasElement): Promise<OcrWord[]> => {
      const { data } = await worker.recognize(
        sheet,
        {},
        { blocks: true, text: false },
      );
      return (data.blocks ?? []).flatMap((block) =>
        block.paragraphs.flatMap((paragraph) =>
          paragraph.lines.flatMap((line) =>
            line.words
              .filter((w) => w.confidence >= MIN_WORD_CONF && w.text.trim())
              .map((w) => ({
                text: w.text.trim(),
                box: [
                  Math.round(w.bbox.x0 / scale),
                  Math.round(w.bbox.y0 / scale),
                  Math.round(w.bbox.x1 / scale),
                  Math.round(w.bbox.y1 / scale),
                ] as OcrWord["box"],
              })),
          ),
        ),
      );
    };
    const read = labelWords(await wordsOn(canvas));
    const words = systems.map((system) => system.map(() => [] as OcrWord[]));
    for (const word of read) {
      const middle = (word.box[1] + word.box[3]) / 2;
      const s = systems.findIndex(
        (system) =>
          system.length > 0 &&
          middle >= Math.min(...system.map((box) => box.uly)) &&
          middle <= Math.max(...system.map((box) => box.lry)),
      );
      if (s < 0 || word.box[2] > margins[s]) continue;
      let best = -1;
      let distance = Infinity;
      systems[s].forEach((box, i) => {
        const d = Math.abs((box.uly + box.lry) / 2 - middle);
        if (d <= box.lry - box.uly && d < distance) {
          best = i;
          distance = d;
        }
      });
      if (best >= 0) words[s][best].push(word);
    }
    // The second reading: the strips beside the boxes without a label, a
    // little higher than the staff, one below the other.
    const strips = again
      ? systems.flatMap((system, s) =>
          words[s].some((w) => w.length)
            ? system.flatMap((box, i) => {
                const pad = (box.lry - box.uly) * 0.3;
                return words[s][i].length
                  ? []
                  : [
                      {
                        s,
                        i,
                        from: box.uly - pad,
                        height: box.lry - box.uly + 2 * pad,
                      },
                    ];
              })
            : [],
        )
      : [];
    if (strips.length) {
      const gap = 20;
      let y = gap;
      const at = strips.map((strip) => {
        const top = y;
        y += strip.height + gap;
        return { ...strip, top };
      });
      canvas.width = Math.round((right + gap) * scale);
      canvas.height = Math.round(y * scale);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      for (const { s, from, height, top } of at)
        ctx.drawImage(
          bitmap,
          0,
          from,
          margins[s],
          height,
          (gap / 2) * scale,
          top * scale,
          margins[s] * scale,
          height * scale,
        );
      // Page segmentation 6: one block of text lines.
      await worker.setParameters({ tessedit_pageseg_mode: "6" as never });
      for (const word of labelWords(await wordsOn(canvas))) {
        const middle = (word.box[1] + word.box[3]) / 2;
        const strip = at.find(
          ({ top, height }) => middle >= top && middle <= top + height,
        );
        if (strip) words[strip.s][strip.i].push(word);
      }
    }
    // A label may take two printed lines: its words in line order, left to
    // right within a line (a word starting below the middle of another is
    // on a later line).
    const byLine = (a: OcrWord, b: OcrWord) =>
      a.box[1] >= (b.box[1] + b.box[3]) / 2
        ? 1
        : b.box[1] >= (a.box[1] + a.box[3]) / 2
          ? -1
          : a.box[0] - b.box[0];
    return words.map((system) =>
      system.map((w) =>
        w
          .sort(byLine)
          .map((word) => word.text)
          .join(" "),
      ),
    );
  } finally {
    await worker.terminate();
    bitmap.close();
  }
}
