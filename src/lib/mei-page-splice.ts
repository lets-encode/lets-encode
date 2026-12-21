// Joining per-page encoding into the shared score. A facsimile campaign splits
// encoding into one task per page (locator `surface-N`); every volunteer edits
// a copy of the whole `sources/score.mei`, but a page task's accepted PR must
// contribute only that page's notation, leaving the other pages as they stand
// in the base file. Pure functions: MEI text in, MEI text out. No DOM,
// filesystem or network access.
//
// A page's extent is delimited by the `<pb/>` markers written at stage C
// (mei-facsimile.ts): the page's `<pb facs="#surface-N"/>` opens it and the
// next page's `<pb/>` (or the close of the score's last `<section>`, on the
// last page) closes it. The join keeps the base file verbatim outside that span and takes
// the fork's span content wholesale, so everything the volunteer wrote inside
// their page — measures, a mid-piece <scoreDef>, added or removed measures —
// lands in the base. The base's own `<pb/>` markers stay authoritative: which
// surface follows the page comes from the base's page order, both spans are
// delimited by the same facs-matched `<pb>` elements, and the result is
// checked afterwards (assertSpliceIntegrity) so a fork that smuggles in a
// page break or a duplicate measure is rejected rather than merged.
//
// A score divided into larger segments (mei-segments.ts) has one task per
// segment (locator `segment-<xml:id>`). Its accepted PR contributes the
// content of the segment's element in the same way (spliceSegment), and the
// segment's measures and page breaks must be the base's.

import { elementsNamed, tagsIn } from "./mei-xml.ts";
import { divisionContents, scoreSegments } from "./mei-segments.ts";
import {
  CHECKED_STAFF_FIELDS,
  parseScoreDef,
  replaceOpeningScoreDef,
  type ScoreDefModel,
  type StaffModel,
} from "./mei-facsimile.ts";

/**
 * A page splice failed on a precondition of the base score: the page's
 * `<pb>`, or the next page's, is missing from it, a measure of the page
 * stands outside the page's span in it, or the part of it outside the page
 * already breaks an integrity check (assertSpliceIntegrity).
 */
export class BaseScoreError extends Error {}

/**
 * The `<pb>` tags of `xml` from offset `from`, outside comments, with the
 * surface each names ("surface-N" from facs="#surface-N"), or null when it
 * names none or its attributes cannot be read.
 */
function* pageBreaks(
  xml: string,
  from = 0,
): Generator<{ start: number; end: number; surface: string | null }> {
  for (const tag of tagsIn(xml, from)) {
    if (tag.name !== "pb" || tag.kind === "end") continue;
    const facs = tag.attributes?.get("facs") ?? "";
    yield {
      start: tag.start,
      end: tag.end,
      surface: facs.startsWith("#") ? facs.slice(1) : null,
    };
  }
}

/** The first `<pb>` for `surfaceId` at or after `from`. */
function pbTagAt(
  xml: string,
  surfaceId: string,
  from = 0,
): { start: number; end: number } | null {
  for (const pb of pageBreaks(xml, from))
    if (pb.surface === surfaceId) return pb;
  return null;
}

/**
 * The page's span with its offsets: from `surfaceId`'s `<pb>` to
 * `nextSurfaceId`'s, or — for the last page (`nextSurfaceId` null) — to the
 * close of the score's last `<section>`. Ending at the next surface's own marker
 * rather than at just any `<pb>` keeps a stray page break inside the span,
 * where the integrity checks see it, instead of silently truncating there.
 * A missing `<pb>` throws `Fault`.
 */
function pageSpanAt(
  xml: string,
  surfaceId: string,
  nextSurfaceId: string | null,
  Fault: new (message: string) => Error = Error,
): { from: number; to: number } {
  const pb = pbTagAt(xml, surfaceId);
  if (!pb) throw new Fault(`No page break found for ${surfaceId}.`);
  const from = pb.end;
  if (nextSurfaceId === null) return { from, to: lastSectionClose(xml, from) };
  const next = pbTagAt(xml, nextSurfaceId, from);
  if (!next) throw new Fault(`No page break found for ${nextSurfaceId}.`);
  return { from, to: next.start };
}

// The last page's span runs to the close of the score's last <section>: a
// movement that starts on the page, and a section nested in it, belong to the
// page, while the closing section/score markup after it stays outside.
function lastSectionClose(xml: string, from: number): number {
  let close = -1;
  for (const tag of tagsIn(xml, from))
    if (tag.name === "section" && tag.kind === "end") close = tag.start;
  return close < 0 ? xml.length : close;
}

/**
 * The measures of `mei` whose zone lies on surface `surfaceId` but which stand
 * outside `span`, by xml:id or, without one, by zone.
 */
function pageMeasuresOutside(
  mei: string,
  surfaceId: string,
  span: { from: number; to: number },
): string[] {
  const surface = [...elementsNamed(mei, "surface")].find(
    (el) => /\bxml:id="([^"]*)"/.exec(el.tag)?.[1] === surfaceId,
  );
  if (!surface) return [];
  const zones = new Set(
    [...surface.inner.matchAll(/<zone\b[^>]*?\bxml:id="([^"]*)"/g)].map(
      (m) => m[1],
    ),
  );
  const outside: string[] = [];
  for (const tag of tagsIn(mei)) {
    if (tag.name !== "measure" || tag.kind === "end") continue;
    const zone = (tag.attributes?.get("facs") ?? "").replace(/^#/, "");
    if (zones.has(zone) && (tag.start < span.from || tag.start >= span.to))
      outside.push(tag.attributes?.get("xml:id") ?? zone);
  }
  return outside;
}

/** Every `<pb>` facs target ("surface-N") in `xml`, in document order. */
function pbSurfaces(xml: string): string[] {
  return [...pageBreaks(xml)].flatMap((pb) =>
    pb.surface === null ? [] : [pb.surface],
  );
}

/** How many `<pb>` tags of `xml` name no surface. */
function unplacedPageBreaks(xml: string): number {
  return [...pageBreaks(xml)].filter((pb) => pb.surface === null).length;
}

/**
 * Assert the structural invariants a page splice must keep: the result carries
 * exactly the base's `<pb>` markers (one per surface, none smuggled in or
 * lost), and no measure xml:id appears twice document-wide. `forkPart` is the
 * range of the result taken from the fork. Throws a descriptive Error on the
 * first violation, a BaseScoreError when every tag involved lies outside
 * `forkPart`, i.e. the violation is in the base score already; the checks are
 * what turn a fork that would silently corrupt the score into a loud
 * rejection.
 */
function assertSpliceIntegrity(
  baseMei: string,
  splicedMei: string,
  locator: string,
  forkPart: { from: number; to: number },
): void {
  const fault = (...offsets: number[]) =>
    offsets.every((at) => at < forkPart.from || at >= forkPart.to)
      ? BaseScoreError
      : Error;
  const baseSurfaces = new Set(pbSurfaces(baseMei));
  const breaks = new Map<string, number[]>();
  for (const pb of pageBreaks(splicedMei)) {
    if (pb.surface === null) continue;
    breaks.set(pb.surface, [...(breaks.get(pb.surface) ?? []), pb.start]);
  }
  for (const [surface, starts] of breaks) {
    if (!baseSurfaces.has(surface)) {
      throw new Error(
        `Splicing ${locator} introduced a page break for ${surface} the base score does not have.`,
      );
    }
    if (starts.length > 1) {
      throw new (fault(...starts))(
        `${starts.length} page breaks for ${surface} after splicing ${locator}.`,
      );
    }
  }
  for (const surface of baseSurfaces) {
    if (!breaks.has(surface)) {
      throw new Error(
        `The page break for ${surface} is missing after splicing ${locator}.`,
      );
    }
  }

  if (unplacedPageBreaks(splicedMei) > unplacedPageBreaks(baseMei)) {
    throw new Error(
      `Splicing ${locator} introduced a page break that names no surface.`,
    );
  }

  const measureIds = new Map<string, number>();
  for (const tag of tagsIn(splicedMei)) {
    if (tag.name !== "measure" || tag.kind === "end") continue;
    if (tag.attributes === null) {
      throw new (fault(tag.start))(
        `A measure's attributes cannot be read after splicing ${locator}.`,
      );
    }
    const id = tag.attributes.get("xml:id");
    if (id === undefined) continue;
    const first = measureIds.get(id);
    if (first !== undefined) {
      throw new (fault(first, tag.start))(
        `Duplicate measure xml:id "${id}" after splicing ${locator}.`,
      );
    }
    measureIds.set(id, tag.start);
  }
}

/**
 * The offsets of `locator`'s page (`surface-N`) in `mei`: from just after its
 * `<pb>` to the next page's, or to the close of the enclosing element on the
 * last page. Null if the page has no `<pb>`.
 */
export function pageSpan(
  mei: string,
  locator: string,
): { from: number; to: number } | null {
  const surfaces = pbSurfaces(mei);
  const at = surfaces.indexOf(locator);
  if (at === -1) return null;
  return pageSpanAt(mei, locator, surfaces[at + 1] ?? null);
}

/**
 * The xml:id of the element to select when opening `locator`'s page
 * (`surface-N`): its first note, or its first measure if it has no note with an
 * xml:id. Null if the page has no `<pb>` or neither element.
 */
export function firstElementOfPage(
  mei: string,
  locator: string,
): string | null {
  const span = pageSpan(mei, locator);
  if (!span) return null;
  const { from, to } = span;
  const tags = [...tagsIn(mei.slice(from, to))];
  for (const name of ["note", "measure"]) {
    const id = tags
      .find(
        (tag) =>
          tag.name === name &&
          tag.kind !== "end" &&
          tag.attributes?.has("xml:id"),
      )
      ?.attributes?.get("xml:id");
    if (id !== undefined) return id;
  }
  return null;
}

/**
 * Splice the fork's encoding of one page into the base score. `locator` is the
 * page's `surface-N` id; the base's span for that page is replaced by the
 * fork's span content wholesale, and everything outside it is preserved from
 * the base, so per-page tasks cannot touch each other's pages. Throws if either side is missing the page break or
 * the result fails the integrity checks (assertSpliceIntegrity); a failure on
 * the base score is a BaseScoreError.
 */
export function splicePage(
  baseMei: string,
  forkMei: string,
  locator: string,
): string {
  // Which surface follows the page is the base's to say.
  const surfaces = pbSurfaces(baseMei);
  const at = surfaces.indexOf(locator);
  const nextSurface = at === -1 ? null : (surfaces[at + 1] ?? null);
  const base = pageSpanAt(baseMei, locator, nextSurface, BaseScoreError);
  const fork = pageSpanAt(forkMei, locator, nextSurface);
  // A measure drawn on the page outside its span would keep the base's
  // content, or lose the fork's.
  for (const [side, mei, span, Fault] of [
    ["base score", baseMei, base, BaseScoreError],
    ["submitted score", forkMei, fork, Error],
  ] as const) {
    const missed = pageMeasuresOutside(mei, locator, span);
    if (missed.length)
      throw new Fault(
        `Measure ${missed[0]} of ${locator} lies outside the page in the ${side}.`,
      );
  }
  const spliced =
    baseMei.slice(0, base.from) +
    forkMei.slice(fork.from, fork.to) +
    baseMei.slice(base.to);
  assertSpliceIntegrity(baseMei, spliced, locator, {
    from: base.from,
    to: base.from + fork.to - fork.from,
  });
  return spliced;
}

/**
 * The offsets of the notation of the larger segment `segmentId`
 * (mei-segments.ts) in `mei`: the content of the element ScoreSegment.content
 * names. Null when the score's segments cannot be read or it has no such
 * segment.
 */
export function segmentSpan(
  mei: string,
  segmentId: string,
): { from: number; to: number } | null {
  const read = scoreSegments(mei);
  if (!read.ok) return null;
  const content = read.segments.find((s) => s.id === segmentId)?.content;
  if (content === undefined) return null;
  const found = divisionContents(mei, content);
  return found.length === 1 ? { from: found[0].from, to: found[0].to } : null;
}

/** A measure or a page break of a segment, as the checks compare them. */
interface SegmentMark {
  kind: "measure" | "pb";
  /** A measure's xml:id; "" for a page break or a measure without one. */
  id: string;
  /** The `@facs` as written; "" without one. */
  facs: string;
}

/**
 * The measures and page breaks in `span` of `mei`, in order. A measure whose
 * attributes cannot be read throws `Fault`.
 */
function segmentMarks(
  mei: string,
  span: { from: number; to: number },
  segmentId: string,
  Fault: new (message: string) => Error,
): SegmentMark[] {
  const marks: SegmentMark[] = [];
  for (const tag of tagsIn(mei.slice(span.from, span.to))) {
    if (tag.kind === "end" || (tag.name !== "measure" && tag.name !== "pb"))
      continue;
    if (tag.name === "measure" && tag.attributes === null)
      throw new Fault(
        `A measure's attributes cannot be read in segment ${segmentId}.`,
      );
    marks.push({
      kind: tag.name,
      id: tag.name === "measure" ? (tag.attributes?.get("xml:id") ?? "") : "",
      facs: tag.attributes?.get("facs") ?? "",
    });
  }
  return marks;
}

/**
 * Splice the fork's encoding of one larger segment into the base score.
 * `segmentId` is the segment's xml:id (mei-segments.ts); the base's content
 * of the element that holds the segment's notation (ScoreSegment.content) is
 * replaced by the fork's content of the element with the same xml:id, and
 * everything outside it is kept from the base: a change the fork makes
 * outside its segment does not reach the result, and the element's own tag
 * stays the base's.
 *
 * Throws when the fork lacks that element or has it under another name;
 * when the segment's measures are not the base's (same xml:ids in the same
 * order with the same `@facs`); when the result fails the page break and
 * measure id checks (assertSpliceIntegrity); when a page break of the
 * segment stands at another measure; or when the result divides into other
 * segments than the base. A fault of the base score is a BaseScoreError: it
 * fails the page break and measure id checks itself, its segments cannot be
 * read, it has no segment `segmentId`, the element that holds the segment's
 * notation stands in it twice, or a measure of the segment has no xml:id.
 */
export function spliceSegment(
  baseMei: string,
  forkMei: string,
  segmentId: string,
): string {
  // With nothing taken from a fork, every violation is the base's.
  assertSpliceIntegrity(baseMei, baseMei, `segment ${segmentId}`, {
    from: 0,
    to: 0,
  });
  const before = scoreSegments(baseMei);
  if (!before.ok) throw new BaseScoreError(before.message);
  const segment = before.segments.find((s) => s.id === segmentId);
  if (!segment)
    throw new BaseScoreError(`The score has no segment ${segmentId}.`);
  const contentOf = (
    mei: string,
    side: string,
    Fault: new (message: string) => Error,
  ) => {
    const found = divisionContents(mei, segment.content);
    if (found.length !== 1)
      throw new Fault(
        found.length
          ? `The ${side} holds ${found.length} elements with the xml:id "${segment.content}".`
          : `No element with the xml:id "${segment.content}" found for segment ${segmentId} in the ${side}.`,
      );
    return found[0];
  };
  const base = contentOf(baseMei, "score", BaseScoreError);
  const fork = contentOf(forkMei, "submitted score", Error);
  if (fork.name !== base.name)
    throw new Error(
      `The element with the xml:id "${segment.content}" is a <${base.name}> in the score and a <${fork.name}> in the submission.`,
    );

  const baseMarks = segmentMarks(baseMei, base, segmentId, BaseScoreError);
  const forkMarks = segmentMarks(forkMei, fork, segmentId, Error);
  const measuresOf = (marks: SegmentMark[]) =>
    marks.filter((mark) => mark.kind === "measure");
  const baseMeasures = measuresOf(baseMarks);
  const forkMeasures = measuresOf(forkMarks);
  // Measures are compared by xml:id.
  if (baseMeasures.some((m) => !m.id))
    throw new BaseScoreError(
      `A measure of segment ${segmentId} has no xml:id in the score.`,
    );
  const named = (id: string) => id || "without an xml:id";
  const dropped = baseMeasures.find(
    (m) => !forkMeasures.some((f) => f.id === m.id),
  );
  if (dropped)
    throw new Error(
      `Measure ${named(dropped.id)} of segment ${segmentId} is missing from the submission.`,
    );
  const added = forkMeasures.find(
    (f) => !baseMeasures.some((m) => m.id === f.id),
  );
  if (added)
    throw new Error(
      `The submission adds a measure ${named(added.id)} to segment ${segmentId}.`,
    );
  if (forkMeasures.length !== baseMeasures.length)
    throw new Error(
      `Segment ${segmentId} holds ${baseMeasures.length} measures in the score and ${forkMeasures.length} in the submission.`,
    );
  const moved = baseMeasures.find((m, i) => forkMeasures[i].id !== m.id);
  if (moved)
    throw new Error(
      `The measures of segment ${segmentId} stand in another order in the submission, from measure ${named(moved.id)} on.`,
    );
  const relinked = baseMeasures.find((m, i) => forkMeasures[i].facs !== m.facs);
  if (relinked)
    throw new Error(
      `Measure ${named(relinked.id)} of segment ${segmentId} names another zone in the submission.`,
    );

  const spliced =
    baseMei.slice(0, base.from) +
    forkMei.slice(fork.from, fork.to) +
    baseMei.slice(base.to);
  assertSpliceIntegrity(baseMei, spliced, `segment ${segmentId}`, {
    from: base.from,
    to: base.from + fork.to - fork.from,
  });
  if (JSON.stringify(forkMarks) !== JSON.stringify(baseMarks))
    throw new Error(
      `A page break of segment ${segmentId} stands at another measure in the submission.`,
    );
  const after = scoreSegments(spliced);
  if (!after.ok)
    throw new Error(
      `The submission changes the sections of segment ${segmentId}: ${after.message}`,
    );
  if (JSON.stringify(after.segments) !== JSON.stringify(before.segments))
    throw new Error(
      `The submission changes the division of the score into segments.`,
    );
  return spliced;
}

/**
 * A staff without the fields a check of the opening score definition may
 * change: CHECKED_STAFF_FIELDS and its layers' transpositions.
 */
function unchecked(staff: StaffModel): Partial<StaffModel> {
  const rest: Partial<StaffModel> = { ...staff };
  for (const field of CHECKED_STAFF_FIELDS) delete rest[field];
  if (staff.layers)
    rest.layers = staff.layers.map(
      ({ transDiat: _d, transSemi: _s, ...layer }) => layer,
    );
  return rest;
}

/** A staff's layer transpositions, comparable as text. */
const layerTranspositions = (staff: StaffModel): string =>
  (staff.layers ?? [])
    .map((l) => `${l.transDiat ?? 0},${l.transSemi ?? 0}`)
    .join(" ");

/**
 * Why the fork's opening score definition may not replace the base's, or
 * null when it may: the two differ at most in the staves' clefs, own key
 * signatures and transpositions (CHECKED_STAFF_FIELDS), their layers'
 * transpositions, the key and the meter. Staves, their ids, names and
 * layers, and the groups stay.
 */
export function openingScoreDefChange(
  base: ScoreDefModel,
  fork: ScoreDefModel,
): string | null {
  if (fork.staves.length !== base.staves.length)
    return `the score has ${base.staves.length} staves, the submission ${fork.staves.length}`;
  const changed = base.staves.findIndex(
    (staff, i) =>
      JSON.stringify(unchecked(staff)) !==
      JSON.stringify(unchecked(fork.staves[i])),
  );
  if (changed >= 0)
    return `staff ${changed + 1} changes more than its clef, key signature or transposition`;
  if (JSON.stringify(base.groups) !== JSON.stringify(fork.groups))
    return "the staff groups change";
  return null;
}

/**
 * The base score with the fork's opening score definition, which may change
 * only what openingScoreDefChange allows; a movement's copy of it follows
 * (replaceOpeningScoreDef). Unchanged, the base is returned as it is. Throws
 * with the reason for any other change.
 */
export function spliceOpeningScoreDef(
  baseMei: string,
  forkMei: string,
): string {
  const base = parseScoreDef(baseMei);
  const fork = parseScoreDef(forkMei);
  const reason = openingScoreDefChange(base, fork);
  if (reason)
    throw new Error(
      `The score definition may change only in clefs, key signatures, meter and transpositions: ${reason}.`,
    );
  const same =
    base.keysig === fork.keysig &&
    base.meterCount === fork.meterCount &&
    base.meterUnit === fork.meterUnit &&
    base.meterSym === fork.meterSym &&
    base.staves.every(
      (staff, i) =>
        CHECKED_STAFF_FIELDS.every(
          (field) => staff[field] === fork.staves[i][field],
        ) && layerTranspositions(staff) === layerTranspositions(fork.staves[i]),
    );
  if (same) return baseMei;
  const replaced = replaceOpeningScoreDef(baseMei, {
    ...base,
    keysig: fork.keysig,
    meterCount: fork.meterCount,
    meterUnit: fork.meterUnit,
    meterSym: fork.meterSym,
    staves: base.staves.map((staff, i) => {
      const checked: Record<string, unknown> = { ...staff };
      for (const field of CHECKED_STAFF_FIELDS) {
        const value = fork.staves[i][field];
        if (value === undefined) delete checked[field];
        else checked[field] = value;
      }
      if (staff.layers)
        checked.layers = staff.layers.map(
          ({ transDiat: _d, transSemi: _s, ...layer }, k) => {
            const from = fork.staves[i].layers?.[k];
            return from?.transDiat || from?.transSemi
              ? {
                  ...layer,
                  transDiat: from.transDiat ?? 0,
                  transSemi: from.transSemi ?? 0,
                }
              : layer;
          },
        );
      return checked as unknown as StaffModel;
    }),
  });
  return withOpeningIds(replaced, baseMei);
}

/**
 * `mei` with the xml:ids of `from`'s opening `<scoreDef>` on the elements of
 * its own opening `<scoreDef>` that have none, paired in document order. The
 * model keeps only the staves' and groups' ids; the score definition, its
 * root group, labels, instrument and layer definitions get theirs here.
 * Unchanged where the two blocks do not hold the same elements in the same
 * order.
 */
function withOpeningIds(mei: string, from: string): string {
  const opening = (xml: string) => {
    const block = elementsNamed(xml, "scoreDef", true).next().value;
    if (!block) return null;
    const tags = [...tagsIn(xml.slice(block.start, block.end))].filter(
      (tag) => tag.kind !== "end",
    );
    return { start: block.start, end: block.end, tags };
  };
  const target = opening(mei);
  const source = opening(from);
  if (
    !target ||
    !source ||
    target.tags.length !== source.tags.length ||
    target.tags.some((tag, i) => tag.name !== source.tags[i].name)
  )
    return mei;
  let block = mei.slice(target.start, target.end);
  for (let i = target.tags.length - 1; i >= 0; i--) {
    const tag = target.tags[i];
    const id = source.tags[i].attributes?.get("xml:id");
    if (!id || tag.attributes?.has("xml:id")) continue;
    const at = tag.start + 1 + tag.name.length;
    block = `${block.slice(0, at)} xml:id="${id}"${block.slice(at)}`;
  }
  return mei.slice(0, target.start) + block + mei.slice(target.end);
}
