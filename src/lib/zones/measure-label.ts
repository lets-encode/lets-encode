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
