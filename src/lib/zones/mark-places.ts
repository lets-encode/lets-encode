// Where the marks set on a page's measures are drawn (SetMarks): each barline
// at its edge of the measure, a tag for each barline and sign above the
// measure, and a bracket over the measures of an ending, all in page pixels.
//
// Two boxes of a system that overlap or leave a gap meet halfway: detected
// boxes reach over the barline by the same margin on both sides. The tags stand
// in a row on the box, those of the measure's start from its left edge, those
// of its end from its right edge. In a narrow measure they are smaller, and
// where one row is still too narrow, those of the end stand in a second. An
// ending's number is the first tag of its first measure in a system. Its
// bracket runs above the tags of its measures.

import type { EditPage } from "./edit-pages.ts";
import {
  barlineMarks,
  sbActive,
  signMarks,
  type MeasureMark,
} from "./measures.ts";

/** A barline over the height of its measure. */
export interface MarkBar {
  icon: NonNullable<MeasureMark["icon"]>;
  /** The barline's place, and the side of it the strokes stand on: the
      measure's, but left of a system's first measure, clear of its clefs. */
  x: number;
  side: "left" | "right";
  top: number;
  bottom: number;
  /** The font size its strokes are measured in. */
  fs: number;
}
/** A barline's or sign's tag, or the number of an ending. */
export interface MarkTag {
  icon?: MeasureMark["icon"];
  text?: string;
  ending: boolean;
  x: number;
  y: number;
  w: number;
  fs: number;
}
/** The bracket over an ending's measures in one system. */
export interface MarkBracket {
  left: number;
  right: number;
  y: number;
  /** Where its strokes at the sides end. */
  bottom: number;
  /** Another ending follows, so the bracket closes at the right. */
  closed: boolean;
}
export interface PageMarks {
  bars: MarkBar[];
  tags: MarkTag[];
  brackets: MarkBracket[];
}

/** A tag's height, and the space between tags and around them, in font sizes. */
export const TAG_H = 1.6;
const GAP = 0.25;
/** The smallest tags of a narrow measure against the full font size. */
const TAG_MIN = 0.7;
/** The largest font size of a barline's strokes against the measure's width. */
const BAR_MAX = 0.14;

const textWidth = (text: string) => text.length * 0.58 + 0.9;

/** Whether measure z of page p stands beside the one before it. A row whose
    system start was switched off begins left of the end of the row above. */
const besideLast = (pages: EditPage[], p: number, z: number) => {
  const { zones } = pages[p];
  return (
    z > 0 &&
    z < zones.length &&
    !sbActive(pages, p, z) &&
    zones[z].box.ulx > zones[z - 1].box.ulx
  );
};

/** The barlines at a page's measures, left and right of each. */
export function measureEdges(
  pages: EditPage[],
  p: number,
): { left: number; right: number }[] {
  const { zones } = pages[p];
  return zones.map(({ box }, z) => {
    const before = besideLast(pages, p, z) ? zones[z - 1].box : null;
    const after = besideLast(pages, p, z + 1) ? zones[z + 1].box : null;
    // A system's last box reaches over its barline as far as over the one
    // before it.
    const reach = before ? Math.max(0, before.lrx - box.ulx) / 2 : 0;
    return {
      left: before ? (before.lrx + box.ulx) / 2 : box.ulx,
      right: after ? (box.lrx + after.ulx) / 2 : box.lrx - reach,
    };
  });
}

/**
 * The places of the marks of page `p` whose measures `has` holds for, at the
 * font size `fs`, smaller in a narrow measure. `top` is the upper edge of the
 * part of the page that is shown: marks without room above their measure move
 * down into it, right of its number or, in a narrow measure, below it.
 * `numberAt` gives the edges of a measure's number.
 */
export function markPlaces(
  pages: EditPage[],
  p: number,
  {
    fs: full,
    top,
    has,
    numberAt,
  }: {
    fs: number;
    top: number;
    has: (z: number) => boolean;
    numberAt: (z: number) => { right: number; top: number; bottom: number };
  },
): PageMarks {
  const { zones } = pages[p];
  const edges = measureEdges(pages, p);
  const out: PageMarks = { bars: [], tags: [], brackets: [] };
  // The measures drawn together: an ending's in one system, else one alone.
  const groups: number[][] = [];
  zones.forEach((zone, z) => {
    if (!has(z)) return;
    const group = groups.at(-1);
    if (
      group?.at(-1) === z - 1 &&
      zone.ending &&
      zones[z - 1].ending === zone.ending &&
      besideLast(pages, p, z)
    )
      group.push(z);
    else groups.push([z]);
  });
  for (const group of groups) {
    const { ending } = zones[group[0]];
    // The tags of each measure, their widths in font sizes.
    const measures = group.map((z) => {
      const bars = barlineMarks(zones[z]);
      const tags = [...bars, ...signMarks(zones[z])].map((mark) => ({
        ...mark,
        ending: false,
        w: mark.text ? textWidth(mark.text) : TAG_H,
      }));
      const start = tags.filter((tag) => tag.at === "start");
      // A barline stands at the measure's edge, right of the signs.
      const end = tags.filter((tag) => tag.at === "end").reverse();
      if (ending && z === group[0]) {
        const text = `${ending}.`;
        start.unshift({
          name: "",
          at: "start",
          text,
          ending: true,
          w: textWidth(text),
        });
      }
      const wide = (row: typeof tags) =>
        row.reduce((sum, tag) => sum + tag.w + GAP, 0);
      const { left, right } = edges[z];
      return {
        z,
        bars,
        start,
        end,
        startW: wide(start),
        endW: wide(end),
        left,
        right,
        width: right - left,
      };
    });
    type Measure = (typeof measures)[number];
    if (measures.every((m) => !m.start.length && !m.end.length)) continue;
    // The largest font size at which rows of these widths fit.
    const fitting = (units: (m: Measure) => number) =>
      Math.max(
        full * TAG_MIN,
        Math.min(full, ...measures.map((m) => m.width / (units(m) || 1))),
      );
    const oneRow = fitting((m) => m.startW + m.endW);
    const stacked = (m: Measure) =>
      m.start.length > 0 &&
      m.end.length > 0 &&
      // Half a page pixel covers the rounding of a font size that just fits.
      (m.startW + m.endW) * oneRow > m.width + 0.5;
    const second = measures.some(stacked);
    const fs = second ? fitting((m) => Math.max(m.startW, m.endW)) : oneRow;
    const inset = GAP * fs;
    const step = (TAG_H + GAP) * fs;
    const above = Math.min(...group.map((z) => zones[z].box.uly));
    const height = (second ? 2 : 1) * step + (ending ? inset : 0);
    const lineY = Math.max(top + inset, above - height);
    // The lower edge of the tags; at the height of the numbers they stand
    // beside them, or below where that is too narrow.
    let bottom = lineY + height - inset;
    const numbers = group.map(numberAt);
    const among = numbers.some((number) => bottom > number.top);
    const below =
      among &&
      measures.some(
        (m, i) =>
          Math.max(m.left, numbers[i].right) +
            inset +
            (m.startW + (stacked(m) ? 0 : m.endW)) * fs >
          m.right,
      );
    if (below)
      bottom =
        Math.max(...numbers.map((number) => number.bottom)) +
        height -
        (ending ? inset : 0);
    const rowY = (row: number) => bottom - TAG_H * fs - row * step;
    measures.forEach((m, i) => {
      const { z, left, right } = m;
      const from = among && !below ? Math.max(left, numbers[i].right) : left;
      const place = (row: Measure["start"], from: number, y: number) => {
        let x = from;
        for (const { icon, text, ending, w } of row) {
          out.tags.push({ icon, text, ending, x, y, w: w * fs, fs });
          x += w * fs + inset;
        }
      };
      const endY = rowY(stacked(m) ? 1 : 0);
      place(m.start, from + inset, rowY(0));
      place(m.end, right - m.endW * fs, endY);
      for (const { icon, at } of m.bars)
        out.bars.push({
          icon: icon!,
          x: at === "start" ? left : right,
          side: at === "start" && besideLast(pages, p, z) ? "right" : "left",
          top: at === "end" ? endY : from > left ? above : rowY(0),
          bottom: zones[z].box.lry,
          fs: Math.min(full, m.width * BAR_MAX),
        });
    });
    if (ending) {
      const last = group[group.length - 1];
      const next = zones[last + 1] ?? pages[p + 1]?.zones[0];
      out.brackets.push({
        left: edges[group[0]].left + inset / 2,
        right: edges[last].right - inset / 2,
        y: lineY,
        bottom: bottom + inset,
        closed: !!next?.ending && next.ending !== ending,
      });
    }
  }
  return out;
}
