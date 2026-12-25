// How a score is laid out on pages: the page's size and margins, the breaks and
// how far the staves are spread. verovio-render.ts, which draws the pages, needs
// a document; this module does not.

import type { VerovioToolkit } from "verovio/esm";
import {
  optimized,
  optimizes,
  withBreaksBeforeMovements,
} from "./empty-staves.ts";

// Page geometry in Verovio's units, where the notation has a fixed size: A4
// at 2100 wide. Page options are set per load — the toolkit is shared, so a
// load leaves the options of the previous one behind.
const PAGE_WIDTH = 2100;
export const A4_ASPECT = 2970 / 2100;
const PAGE_MARGIN = 50;
// Pages with encoded breaks can grow with their content, so they have room for
// wider margins.
const ENCODED_PAGE_MARGIN = 75;
const pageMargins = (margin: number) => ({
  pageMarginTop: margin,
  pageMarginBottom: margin,
  pageMarginLeft: margin,
  pageMarginRight: margin,
});
// Output scale in percent; it zooms the drawing, the page included, and has no
// bearing on how much fits on a page.
const SCALE = 40;
// Leave staves out of a system only where the score asks for it
// (scoreDef@optimize). "auto" does so in every score with a brace inside or
// beside a bracket, down to no staves in a system without notes.
const CONDENSE = "encoded";

// For a score with breaks before its movements (withBreaksBeforeMovements),
// what each page's content needs below its lowest staff line, by toolkit.
const roomBelow = new WeakMap<VerovioToolkit, number[]>();

/**
 * Load a score for page-by-page rendering. Pages have the given proportions
 * (height over width; A4 by default), so a rendered page has the shape of the
 * facsimile page it stands next to. One page size serves the whole score:
 * A4-sized, or grown as a whole (in Verovio's units, so the notation and the
 * margins keep their proportion to each other) until the densest page's content
 * fits, so no page runs over. The staves of a page that is not full are spread
 * over it (spread).
 * `emptyStaves` shows or hides the staves without notes in every system but
 * the first of each movement; without it the score decides (@optimize).
 * Returns false when Verovio cannot parse the MEI.
 */
export function loadScore(
  tk: VerovioToolkit,
  mei: string,
  {
    aspect = A4_ASPECT,
    encodedBreaks,
    emptyStaves,
  }: { aspect?: number; encodedBreaks: boolean; emptyStaves?: boolean },
): boolean {
  if (emptyStaves === false) mei = optimized(mei);
  // Only where staves are left out does the place of a break matter.
  const moved = !emptyStaves && optimizes(mei);
  if (moved) mei = withBreaksBeforeMovements(mei);
  roomBelow.delete(tk);
  tk.setOptions({ condense: emptyStaves ? "none" : CONDENSE });
  const height = Math.round(PAGE_WIDTH * aspect);
  const breaks = encodedBreaks ? "encoded" : "auto";
  const margin = encodedBreaks ? ENCODED_PAGE_MARGIN : PAGE_MARGIN;
  let grown = 1;
  // A page's content takes up to half the page more than its own height.
  let justificationMaxVertical = 0.5;
  if (encodedBreaks) {
    // Only encoded breaks can overflow a page — automatic ones paginate to
    // fit. Trimmed pages first, to measure the height each one's content
    // needs; the trimmed page's viewBox is that height at the output scale.
    tk.setOptions({
      ...pageMargins(margin),
      pageWidth: PAGE_WIDTH,
      pageHeight: height,
      adjustPageHeight: true,
      adjustPageWidth: false,
      header: "auto",
      justifyVertically: false,
      scale: SCALE,
      breaks,
    });
    if (!tk.loadData(mei)) return false;
    const margins = 2 * margin;
    const needs: number[] = [];
    const below: number[] = [];
    for (let p = 1; p <= tk.getPageCount(); p++) {
      const svg = tk.renderToSVG(p);
      const need = (viewBoxHeight(svg) * 100) / SCALE - margins;
      needs.push(need);
      if (moved) below.push(need - lowestStaffLine(svg));
    }
    const room = height - margins;
    grown = Math.max(1, ...needs.map((need) => need / room));
    justificationMaxVertical = spread(needs, room * grown);
    if (moved) roomBelow.set(tk, below);
  }
  tk.setOptions({
    ...pageMargins(Math.round(margin * grown)),
    pageWidth: Math.round(PAGE_WIDTH * grown),
    pageHeight: Math.ceil(height * grown),
    adjustPageHeight: false,
    adjustPageWidth: false,
    header: "auto",
    justifyVertically: true,
    justificationMaxVertical,
    scale: SCALE,
    breaks,
  });
  return tk.loadData(mei);
}

/**
 * How much of a page's height may go into the space between its staves, from
 * the height each page's content needs and the height a page has. One value
 * serves the whole score: a page's content takes up to three times its own
 * height, so a full orchestral system fills its page and a few staves stay
 * together. Verovio multiplies the value by the share of the page in use on the
 * last page, whose content therefore at most doubles.
 */
function spread(needs: number[], room: number): number {
  return Math.min(1, ...needs.slice(0, -1).map((need) => (2 * need) / room));
}

/**
 * Load a snippet for a single trimmed render, such as a score definition's
 * blank first system: the page is cut to the content's height and width,
 * without the title.
 */
export function loadSnippet(tk: VerovioToolkit, mei: string): boolean {
  roomBelow.delete(tk);
  tk.setOptions({
    ...pageMargins(PAGE_MARGIN),
    pageWidth: PAGE_WIDTH,
    pageHeight: Math.round(PAGE_WIDTH * A4_ASPECT),
    adjustPageHeight: true,
    adjustPageWidth: true,
    header: "none",
    justifyVertically: false,
    scale: SCALE,
    breaks: "auto",
    condense: CONDENSE,
  });
  return tk.loadData(mei);
}

function viewBoxHeight(svg: string): number {
  const box = /viewBox="0 0 [\d.]+ ([\d.]+)"/.exec(svg);
  return box ? Number(box[1]) : 0;
}

// The y of a drawing's lowest staff line, in page units from the top margin.
function lowestStaffLine(svg: string): number {
  let lowest = 0;
  for (const [staff] of svg.matchAll(
    /class="staff"[^>]*>\s*(?:<path d="M\d+ \d+ L[^>]*>\s*)+/g,
  ))
    for (const [, y] of staff.matchAll(/d="M\d+ (\d+) L/g))
      lowest = Math.max(lowest, Number(y) / 10);
  return lowest;
}

/**
 * The drawing of a page of the score loadScore loaded, with its systems moved
 * up where they run into the bottom margin. A break before a movement leaves an
 * empty system at the top of the movement's first page, and Verovio 6.4 then
 * lowers the page's systems by more than it has room for when it spreads the
 * staves.
 */
export function withinPage(
  tk: VerovioToolkit,
  page: number,
  svg: string,
): string {
  const below = roomBelow.get(tk)?.[page - 1];
  const height =
    /class="definition-scale"[^>]*viewBox="0 0 [\d.]+ ([\d.]+)"/.exec(svg)?.[1];
  const margin = /class="page-margin" transform="translate\(\d+, (\d+)\)"/.exec(
    svg,
  )?.[1];
  if (below === undefined || !height || !margin) return svg;
  // The drawing's own units are ten to one page unit.
  const over =
    2 * Number(margin) + (lowestStaffLine(svg) + below) * 10 - Number(height);
  return over > 0
    ? svg.replaceAll(
        'class="system"',
        `class="system" transform="translate(0, ${-Math.round(over)})"`,
      )
    : svg;
}
