// The pieces a campaign is divided into: the distinct works within one physical
// source. A piece is defined by the regions of the page images it covers and
// can start from an uploaded MEI or MusicXML. Each piece becomes one MEI and
// one group of tasks.
//
// Pure data and helpers — no DOM, forge or network access.

import type { Preparation } from "./campaign-init.ts";
import { emptySourceMetadata, type SourceMetadata } from "./source-metadata.ts";
import { pieceIdLabel } from "./campaign-tables.ts";

/** A rectangle on one page image, in that image's own pixel coordinates. */
export interface PieceZone {
  /** Index of the page the region sits on, 0-based. */
  surface: number;
  ulx: number;
  uly: number;
  lrx: number;
  lry: number;
}

export interface Piece {
  /** Stable within a campaign; also the directory its MEI is written to. */
  id: string;
  /** Regions this piece covers. */
  zones: PieceZone[];
  /**
   * That the piece deliberately covers no regions of the source; such a piece
   * produces no tasks.
   */
  noRegions?: boolean;
  meta: SourceMetadata;
  /**
   * The uploaded file the piece starts from: the encoding aligned with its
   * corrected measures.
   */
  encodingName?: string;
  /** How the piece is prepared, where it differs from the choice for all pieces. */
  preparation?: Preparation;
}

/** How many distinct colours the editor cycles through for piece regions. */
export const PIECE_COLOURS = 8;

/**
 * The CSS custom property colouring a piece's regions, and on the pages of a
 * segmentation the measures of a segment by its index. Colours repeat once
 * there are more pieces than distinct hues, so the index is what identifies a
 * piece to the eye, not the colour alone.
 */
export function pieceColour(index: number): string {
  return `var(--zone-${(index % PIECE_COLOURS) + 1})`;
}

/** A number as two digits ("1" → "01"), for stable, sortable file and id names. */
export const pad2 = (n: number): string => String(n).padStart(2, "0");

/** An id not already taken by `pieces`, numbered from the count upwards. */
export function nextPieceId(pieces: Piece[]): string {
  const taken = new Set(pieces.map((piece) => piece.id));
  let n = pieces.length + 1;
  while (taken.has(`piece-${pad2(n)}`)) n++;
  return `piece-${pad2(n)}`;
}

export function createPiece(pieces: Piece[]): Piece {
  return {
    id: nextPieceId(pieces),
    zones: [],
    meta: emptySourceMetadata(),
  };
}

/**
 * `meta` with its empty fields filled from `from`, for the "copy from the
 * source" and "copy from piece" controls: the fields a piece can own — its
 * people, instrumentation, year of composition and note. The title and the
 * source-level fields (publication, physical description, type of score) are
 * not carried over: a piece's header takes those from the whole-source
 * metadata.
 */
export function fillMetadata(
  meta: SourceMetadata,
  from: SourceMetadata,
): SourceMetadata {
  const filled = { ...meta };
  for (const key of [
    "composer",
    "editor",
    "lyricist",
    "instrumentation",
    "compositionDate",
    "note",
  ] as const)
    if (!filled[key].trim()) filled[key] = from[key];
  if (!filled.contributors.some(({ name, role }) => name.trim() || role.trim()))
    filled.contributors = from.contributors.map((person) => ({ ...person }));
  return filled;
}

/**
 * The title a piece is created with: its own, or the source's for the only
 * piece of the campaign; "" without either.
 */
export function pieceTitle(
  pieces: Piece[],
  piece: Piece,
  source: Pick<SourceMetadata, "title">,
): string {
  const own = piece.meta.title.trim();
  const created = campaignPieces(pieces);
  return (
    own ||
    (created.length === 1 && created[0].id === piece.id
      ? source.title.trim()
      : "")
  );
}

/**
 * The title and composer a piece is created with, in its score and in the
 * configuration: its own, else the source's, the title only for a single
 * piece.
 */
export const pieceHeader = (
  pieces: Piece[],
  piece: Piece,
  source: Pick<SourceMetadata, "title" | "composer">,
): { title: string; composer: string } => ({
  title: pieceTitle(pieces, piece, source),
  composer: piece.meta.composer.trim() || source.composer.trim(),
});

/** What a piece is called on screen: its title, else "Piece 1" by its id. */
export const pieceName = (
  pieces: Piece[],
  piece: Piece,
  source: Pick<SourceMetadata, "title">,
): string => pieceTitle(pieces, piece, source) || pieceIdLabel(piece.id);

/** The pages a piece covers, ascending and without repeats. */
export function pagesCovered(piece: Piece): number[] {
  return [...new Set(piece.zones.map((zone) => zone.surface))].sort(
    (a, b) => a - b,
  );
}

/**
 * The pages the measure detector is asked about: those inside a region of a
 * piece that `detects`, ascending. A page in no such region needs no
 * measures: a title page, a preface or a page of text belongs to no piece and
 * needs no mark from anyone, so only its size is read.
 */
export function pagesToDetect(
  pieces: Piece[],
  detects: (piece: Piece) => boolean,
): number[] {
  return [
    ...new Set(pieces.filter(detects).flatMap((piece) => pagesCovered(piece))),
  ].sort((a, b) => a - b);
}

/**
 * Ascending numbers without repeats, written as ranges: [1, 2, 3, 7, 8] becomes
 * "1–3, 7–8". A run of one number stays a single number.
 */
export function formatRanges(numbers: number[]): string {
  const runs: Array<[number, number]> = [];
  for (const n of numbers) {
    const last = runs.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else runs.push([n, n]);
  }
  return runs
    .map(([from, to]) => (from === to ? `${from}` : `${from}–${to}`))
    .join(", ");
}

/** Whether two regions share any area of the same page. */
export function zonesOverlap(a: PieceZone, b: PieceZone): boolean {
  return (
    a.surface === b.surface &&
    a.ulx < b.lrx &&
    b.ulx < a.lrx &&
    a.uly < b.lry &&
    b.uly < a.lry
  );
}

/**
 * The first piece other than `index` holding a region that overlaps `zone`, or
 * -1 when none does. Regions of different pieces must not overlap: a measure
 * inside two of them could belong to either.
 */
export function overlappingPiece(
  pieces: Piece[],
  index: number,
  zone: PieceZone,
): number {
  return pieces.findIndex(
    (piece, p) =>
      p !== index && piece.zones.some((other) => zonesOverlap(other, zone)),
  );
}

/**
 * Which piece a measure box belongs to: the first piece with a region on that
 * page containing the box's centre. Returns -1 when no region covers it, so the
 * caller can drop boxes that fall outside every piece.
 *
 * Centre containment (rather than full overlap) keeps a measure whose detected
 * box bleeds slightly past a hand-drawn region.
 */
export function pieceForBox(
  pieces: Piece[],
  surface: number,
  box: { ulx: number; uly: number; lrx: number; lry: number },
): number {
  const cx = (box.ulx + box.lrx) / 2;
  const cy = (box.uly + box.lry) / 2;
  return pieces.findIndex((piece) =>
    piece.zones.some(
      (zone) =>
        zone.surface === surface &&
        cx >= zone.ulx &&
        cx <= zone.lrx &&
        cy >= zone.uly &&
        cy <= zone.lry,
    ),
  );
}

/**
 * Cover the given pages with one whole-page region each for the piece at
 * `index`, replacing the regions it already had there.
 *
 * A page another piece has a region on is left alone: a whole-page region
 * would overlap it. The other pages are still covered, so one shared page does
 * not block the rest. Returns which pages were blocked, and by which pieces,
 * for reporting (blockedNote).
 */
export function coverPages(
  pieces: Piece[],
  index: number,
  surfaces: number[],
  sizes: Array<{ width: number; height: number }>,
): { blocked: number[]; blockers: Piece[] } {
  const piece = pieces[index];
  if (!piece) return { blocked: [], blockers: [] };
  const blocked: number[] = [];
  const blockers = new Set<Piece>();
  for (const surface of surfaces) {
    pieces.forEach((other, p) => {
      if (p === index || !other.zones.some((zone) => zone.surface === surface))
        return;
      if (!blocked.includes(surface)) blocked.push(surface);
      blockers.add(other);
    });
  }
  const free = surfaces.filter(
    (surface) => !blocked.includes(surface) && sizes[surface],
  );
  piece.zones = [
    ...piece.zones.filter((zone) => !free.includes(zone.surface)),
    ...free.map((surface) => ({
      surface,
      ulx: 0,
      uly: 0,
      lrx: sizes[surface].width,
      lry: sizes[surface].height,
    })),
  ];
  return { blocked, blockers: [...blockers] };
}

/**
 * Which pages coverPages left alone and what to do about it, for the piece
 * called `name`; null when it covered every page.
 */
export function blockedNote(
  { blocked, blockers }: ReturnType<typeof coverPages>,
  nameOf: (piece: Piece) => string,
  name: string,
): string | null {
  if (!blocked.length) return null;
  const one = blocked.length === 1;
  return (
    `Page${one ? "" : "s"} ${formatRanges(blocked.map((s) => s + 1))} ${one ? "has" : "have"} ` +
    `regions of ${blockers.map(nameOf).join(", ")}. Remove them first to give ` +
    `${one ? "the page" : "those pages"} to ${name}.`
  );
}

/** A detected page: the committed image, its size, and the boxes found on it. */
export interface DetectedPage {
  /** The MEI graphic target, relative to the piece's score file. */
  image: string;
  width: number;
  height: number;
  boxes: Array<{ ulx: number; uly: number; lrx: number; lry: number }>;
}

/** One piece's share of the source: the pages it covers and the measures on them. */
export type PiecePages = Array<
  DetectedPage & { measures: DetectedPage["boxes"] }
>;

/**
 * Split detected pages between the pieces: each piece keeps the pages it covers
 * and, on them, only the boxes its own regions contain. Boxes covered by no
 * piece are dropped.
 *
 * A piece keeps every page it covers, even one where nothing was detected, so
 * its surface numbering stays continuous and stable.
 */
/**
 * The pieces a campaign is created with: every piece but one marked as
 * covering no regions on purpose.
 */
export function campaignPieces(pieces: Piece[]): Piece[] {
  return pieces.filter((piece) => !(piece.noRegions && !piece.zones.length));
}

export function partitionPages(
  pieces: Piece[],
  detected: DetectedPage[],
): PiecePages[] {
  // Which piece each box belongs to, resolved once per box.
  const owners = detected.map((page, surface) =>
    page.boxes.map((box) => pieceForBox(pieces, surface, box)),
  );
  return pieces.map((piece, p) => {
    const covered = pagesCovered(piece);
    return covered
      .filter((surface) => detected[surface])
      .map((surface) => {
        const page = detected[surface];
        const measures = page.boxes.filter(
          (_box, b) => owners[surface][b] === p,
        );
        return { ...page, boxes: measures, measures };
      });
  });
}

/**
 * The pieces with their regions moved to where their pages now are. `before`
 * and `after` name the page at each page index, by the id of the candidate it
 * was prepared from; a region on a page no longer chosen is removed.
 */
export function followPages(
  pieces: Piece[],
  before: string[],
  after: string[],
): Piece[] {
  return pieces.map((piece) => ({
    ...piece,
    zones: piece.zones.flatMap((zone) => {
      const surface = after.indexOf(before[zone.surface] ?? "");
      return surface < 0 ? [] : [{ ...zone, surface }];
    }),
  }));
}

/**
 * The pieces a fresh campaign starts with: a single piece for the pages. One
 * uploaded encoding is taken to be that piece's: the piece starts from it. An
 * organiser with one work per source then has nothing to add.
 */
export function initialPieces(encodingNames: string[]): Piece[] {
  const piece = createPiece([]);
  if (encodingNames.length === 1) piece.encodingName = encodingNames[0];
  return [piece];
}

/**
 * Let the piece at `index` start from the uploaded encoding `name`, or from
 * none.
 */
export function startFromEncoding(
  pieces: Piece[],
  index: number,
  name: string | undefined,
): void {
  const piece = pieces[index];
  if (piece) piece.encodingName = name;
}

/** A name as lower-case words of letters and digits, without a file extension. */
const nameWords = (name: string): string[] =>
  name
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 2);

/**
 * The uploaded encoding the piece at `index` most likely starts from, among
 * the encodings no piece starts from; undefined when the piece has one or
 * none is left. The file whose name shares the most words with the piece's
 * title is taken when one file leads; otherwise the pieces without an
 * encoding and the unused files, sorted by name with numbers in numeric
 * order, are paired in order.
 */
export function suggestEncoding(
  pieces: Piece[],
  index: number,
  encodingNames: string[],
): string | undefined {
  const piece = pieces[index];
  if (!piece || piece.encodingName) return undefined;
  const unused = encodingNames
    .filter((name) => !pieces.some((p) => p.encodingName === name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const title = new Set(nameWords(piece.meta.title));
  const scores = unused.map(
    (name) => nameWords(name).filter((word) => title.has(word)).length,
  );
  const best = Math.max(0, ...scores);
  if (best > 0 && scores.filter((score) => score === best).length === 1)
    return unused[scores.indexOf(best)];
  const position = pieces.slice(0, index).filter((p) => !p.encodingName).length;
  return unused[position];
}
