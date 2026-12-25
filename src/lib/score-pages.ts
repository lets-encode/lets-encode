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
// The least space between two staves, in half spaces of a staff: Verovio's own,
// and that of a row of a few measures (loadRow).
const SPACING = 12;
const ROW_SPACING = 8;

// For a score with breaks before its movements (withBreaksBeforeMovements),
// what each page's content needs below its lowest staff line, by toolkit.
const roomBelow = new WeakMap<VerovioToolkit, number[]>();

/**
 * Load a score for page-by-page rendering. Pages have the given proportions
 * (height over width; A4 by default), so a rendered page has the shape of the
 * facsimile page it stands next to. One page size serves the whole score:
 * A4-sized, or grown as a whole (in Verovio's units, so the notation and the
 * margins keep their proportion to each other) until the densest page's content
 * fits, so no page runs over. With automatic breaks only a system taller than a
 * page needs that. The staves of a page that is not full are spread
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
  tk.setOptions({
    condense: emptyStaves ? "none" : CONDENSE,
    spacingStaff: SPACING,
  });
  const height = Math.round(PAGE_WIDTH * aspect);
  const breaks = encodedBreaks ? "encoded" : "auto";
  const margin = encodedBreaks ? ENCODED_PAGE_MARGIN : PAGE_MARGIN;
  const margins = 2 * margin;
  const room = height - margins;
  // The pages trimmed to their content, to measure the height each one's needs:
  // the trimmed page's viewBox is that height at the output scale. Null when
  // Verovio cannot parse the MEI.
  const measure = (): { needs: number[]; below: number[] } | null => {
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
    if (!tk.loadData(mei)) return null;
    const needs: number[] = [];
    const below: number[] = [];
    for (let p = 1; p <= tk.getPageCount(); p++) {
      const svg = tk.renderToSVG(p);
      const need = (viewBoxHeight(svg) * 100) / SCALE - margins;
      needs.push(need);
      if (moved) below.push(need - lowestStaffLine(svg));
    }
    return { needs, below };
  };
  const load = (grown: number, justificationMaxVertical: number): boolean => {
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
  };
  const growth = (needs: number[]) =>
    Math.max(1, ...needs.map((need) => need / room));

  if (encodedBreaks) {
    const measured = measure();
    if (!measured) return false;
    const grown = growth(measured.needs);
    if (moved) roomBelow.set(tk, measured.below);
    return load(grown, spread(measured.needs, room * grown));
  }
  // A page's content takes up to half the page more than its own height.
  if (!load(1, 0.5)) return false;
  // A movement's first system has all of its staves: a score is measured only
  // where the first page, or the one on which a later movement with more staves
  // begins, has no room for them.
  const pages = [
    1,
    ...largerMovements(mei).map((m) => tk.getPageWithElement(m)),
  ];
  if (pages.every((p) => !p || lowestContent(tk.renderToSVG(p)) <= room))
    return true;
  const grown = growth(measure()?.needs ?? []);
  return load(grown, 0.5);
}

// The first measure (xml:id) of each movement with more staves than those before.
function largerMovements(mei: string): string[] {
  let most = 0;
  return mei
    .split(/<mdiv\b/)
    .slice(1)
    .flatMap((movement) => {
      const [head] = movement.split(/<measure\b/, 1);
      const staves = head.match(/<staffDef\b/g)?.length ?? 0;
      const larger = most > 0 && staves > most;
      most = Math.max(most, staves);
      const id = /<measure\b[^>]*\sxml:id="([^"]+)"/.exec(movement)?.[1];
      return larger && id ? [id] : [];
    });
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
 * Load a row of a few measures for a single trimmed render: the page is cut to
 * the content's height and width, without the title. The measures stand in one
 * line, however long, and the staves closer together than in a score, so they
 * are drawn larger at the same height.
 */
export function loadRow(tk: VerovioToolkit, mei: string): boolean {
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
    breaks: "none",
    spacingStaff: ROW_SPACING,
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

// The y of a drawing's lowest line, sign or text, in page units from the top
// margin.
function lowestContent(svg: string): number {
  let lowest = 0;
  for (const [, sign, text, line] of svg.matchAll(
    /<use [^>]*translate\(-?\d+, (-?\d+)\)|<text [^>]*\by="(-?\d+)"|<path d="M-?\d+ (-?\d+)/g,
  ))
    lowest = Math.max(lowest, Number(sign ?? text ?? line) / 10);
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
