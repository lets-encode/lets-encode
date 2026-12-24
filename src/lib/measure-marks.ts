// The measures marked in the score viewer: which ones a comment names, and
// where they stand on a rendered page.

import type { MeasureAnchor } from "./editor-units.ts";

const numbersOf = (label: string): number[] =>
  (label.match(/\d+/g) ?? []).map(Number);

/**
 * The positions of the measures a comment names, `labels` being the score's
 * measure labels in order and `page` the positions on the comment's page
 * (from, to; exclusive), null when that is not known. Labels restart in each
 * movement: the first match on that page counts, elsewhere only where the page
 * has none, and the run ends where the labels count anew.
 */
export function measuresNamed(
  labels: string[],
  { m1, m2 }: Pick<MeasureAnchor, "m1" | "m2">,
  page: [from: number, to: number] | null,
): number[] {
  const named = (label: string) =>
    numbersOf(label).some((n) => n >= m1 && n <= m2);
  let first = page
    ? labels.findIndex((l, i) => i >= page[0] && i < page[1] && named(l))
    : -1;
  // Measure 0 is a pickup, of which every movement can have one: only that on
  // the comment's own page counts.
  if (first < 0 && (!page || m1 > 0)) first = labels.findIndex(named);
  if (first < 0) return [];
  const out: number[] = [];
  let last = -1;
  for (let i = first; i < labels.length; i++) {
    const [n] = numbersOf(labels[i]);
    if (n === undefined) continue;
    if (n < last || !named(labels[i])) break;
    out.push(i);
    last = n;
  }
  return out;
}

/** A rectangle on a page, in percent of the page's width and height. */
export interface PageBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where the measures of a rendered page stand, by the id of their element:
 * each as wide as its staff lines and a staff space higher and lower than the
 * notes of its system reach, so the boxes of a system are level. Slurs, hairpins and other marks,
 * which can run on into later measures, do not count. `svg` is Verovio's
 * drawing in the document; a measure drawn without staves has no box.
 */
export function measureBoxes(svg: Element): Map<string, PageBox> {
  const boxes = new Map<string, PageBox>();
  const outer = svg.getBoundingClientRect();
  // The drawing inside the sheet's border, which is the same on every side.
  const border = parseFloat(getComputedStyle(svg).borderLeftWidth) || 0;
  const page = {
    left: outer.left + border,
    top: outer.top + border,
    width: outer.width - 2 * border,
    height: outer.height - 2 * border,
  };
  if (page.width <= 0 || page.height <= 0) return boxes;
  const rectsOf = (list: Iterable<Element>) =>
    [...list].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
  for (const system of svg.querySelectorAll("g.system")) {
    const staves = rectsOf(system.querySelectorAll("g.measure g.staff"));
    if (!staves.length) continue;
    const first = rectsOf(system.querySelectorAll("g.staff")[0].children);
    const space =
      first.length > 4 ? Math.abs(first[4].top - first[0].top) / 4 : 0;
    const top = Math.min(...staves.map((r) => r.top)) - space;
    const bottom = Math.max(...staves.map((r) => r.bottom)) + space;
    for (const measure of system.querySelectorAll("g.measure")) {
      const lines = rectsOf(measure.querySelectorAll("g.staff > path"));
      if (!lines.length) continue;
      const left = Math.min(...lines.map((r) => r.left));
      const right = Math.max(...lines.map((r) => r.right));
      boxes.set(measure.id, {
        x: ((left - page.left) / page.width) * 100,
        y: ((top - page.top) / page.height) * 100,
        width: ((right - left) / page.width) * 100,
        height: ((bottom - top) / page.height) * 100,
      });
    }
  }
  return boxes;
}
