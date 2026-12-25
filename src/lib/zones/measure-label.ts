// The size of a measure's number label on a page, near constant on the screen
// at every zoom: in the box editors and in the score viewer (MeasureMarks).

import type { MeasureBox } from "../mei-facsimile.ts";

// On-screen height (px) of the label at 100%.
const LABEL_PX = 11;
// A label is smaller in a narrow or low box: with its inset it takes at most
// LABEL_FIT_W of the box's width and LABEL_FIT_H of its height, and no less
// than LABEL_MIN_PX on screen, or the full size where that is smaller. The
// factors are the label's inset and background proportions in the markup.
const LABEL_FIT_W = 0.75;
const LABEL_FIT_H = 0.35;
const LABEL_MIN_PX = 10;

/** How much labels and box borders grow with the zoom (1 = the column's
    width): damped, so they are not oversized zoomed out or small zoomed in. */
export const zoomDamp = (zoom: number): number =>
  Math.min(1.7, Math.max(0.8, 0.7 + 0.3 * zoom));

/** A page as it is drawn. */
export interface DrawnPage {
  /** Its width on the screen; 0 while not known. */
  shownW: number;
  /** Its width in page pixels. */
  pageW: number;
  /** zoomDamp of the zoom. */
  damp: number;
}

/** The label's font size in page pixels. */
export const labelFont = ({ shownW, pageW, damp }: DrawnPage): number => {
  const target = LABEL_PX * damp;
  return shownW ? (target * pageW) / shownW : target;
};

/** The same for a label of `chars` characters in `box`. */
export function zoneLabelFont(
  page: DrawnPage,
  box: MeasureBox,
  chars: number,
): number {
  const full = labelFont(page);
  const byW = ((box.lrx - box.ulx) * LABEL_FIT_W) / (0.6 + chars * 0.62 + 0.9);
  const byH = ((box.lry - box.uly) * LABEL_FIT_H) / (0.6 + 1.55);
  const least = full * Math.min(1, LABEL_MIN_PX / (LABEL_PX * page.damp));
  return Math.max(least, Math.min(full, byW, byH));
}

/** The width of a label without signs, in page pixels. */
export const labelWidth = (chars: number, fs: number): number =>
  chars * fs * 0.62 + fs * 0.9;

/** A label's distance from the left and upper edge of its box, its width, with
    room for the bracket of a system start before the number, and its height, in
    page pixels. */
export const numberLabel = (label: string, fs: number, system: boolean) => ({
  inset: fs * 0.6,
  w: labelWidth(label.length, fs) + (system ? fs * 0.6 : 0),
  h: fs * 1.55,
});

type Size = { w: number; h: number };
type Place = { x: number; y: number };

/** Where the labels above the boxes of a page's measures stand in the score
    definition, in page pixels: their upper left corners. A number stands at its
    box's left edge, the `change` of key or time signature beside it, or where
    another label lies there above it, else below it. In the upper margin of
    `area`, the part of the page that is shown, they move down into the box. */
export function labelsAbove(
  measures: { box: MeasureBox; number: Size; change: Size | null }[],
  fs: number,
  area: Pick<MeasureBox, "ulx" | "uly" | "lrx">,
): { number: Place; change: Place | null }[] {
  const gap = fs * 0.3;
  const across = (x: number, w: number) =>
    Math.max(area.ulx, Math.min(x, area.lrx - w));
  const numbers = measures.map(({ box, number }) => ({
    x: across(box.ulx, number.w),
    y: Math.max(area.uly, box.uly - gap - number.h),
    ...number,
  }));
  const taken = [...numbers];
  const free = ({ x, y }: Place, { w, h }: Size) =>
    x >= area.ulx &&
    y >= area.uly &&
    x + w <= area.lrx &&
    taken.every(
      (t) => x >= t.x + t.w || t.x >= x + w || y >= t.y + t.h || t.y >= y + h,
    );
  return measures.map(({ box, change }, i) => {
    const { x, y, w, h } = numbers[i];
    if (!change) return { number: { x, y }, change: null };
    const left = across(box.ulx, change.w);
    const steps = Array.from({ length: 12 }, (_, k) => (k * change.h) / 3);
    const below = { x: left, y: y + h + gap };
    const at =
      [
        { x: x + w + gap, y: Math.max(area.uly, box.uly - gap - change.h) },
        ...steps.map((d) => ({ x: left, y: y - gap - change.h - d })),
        ...steps.map((d) => ({ x: left, y: below.y + d })),
      ].find((place) => free(place, change)) ?? below;
    taken.push({ ...at, ...change });
    return { number: { x, y }, change: at };
  });
}
