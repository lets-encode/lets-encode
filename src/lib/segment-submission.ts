// The submissions of the setup tasks of a score divided into larger segments
// (mei-segments.ts): the segmentation (locator `segmentation`), the repeats
// and endings (`repeats`) and the score definitions (`scoredef`) of all
// segments. Pure functions: MEI text in,
// MEI text out. No DOM, filesystem or network access.
//
// Before a segment is encoded, its part of the score is a function of the
// facsimile model (mei-facsimile.ts). A submission is therefore merged at the
// level of the model, never as text, so that tasks running side by side
// cannot overwrite each other's work:
//
//   1. The campaign's score (base) and the submitted score (fork) are parsed
//      to models. The two must have the same pages with the same measures in
//      the same order (their xml:ids); they are matched by their position.
//   2. Of the fork's model only the fields the task owns are put on the
//      base's model.
//   3. The score is built from the merged model, with stable xml:ids
//      (stableIds).
//   4. Of the built score only the part the task can change is taken; the
//      rest of the base stays as it is.
//
// A merge refuses with a plain Error when the submission cannot be used, and
// with a BaseScoreError when the campaign's score is at fault. It also
// refuses to replace a segment that holds anything but what the builder
// writes for it (segmentsWithNotation).
//
// The measures of a piece prepared by OMR have empty layers in place of
// rests until its transcription is drafted; a merge builds them the way the
// score has them (seedOf).
//
// The notation of an uploaded encoding comes into the score with its score
// definition, which merges it into the built score (mergeMovements). A repeats
// and endings task that follows puts the notation of the score's measures into
// the score it builds (withNotation), and no segment is refused there.

import { optimizes } from "./empty-staves.ts";
import {
  movementStavesOf,
  readMeasures,
  type MovementStaves,
} from "./encoding-align.ts";
import {
  checkScore,
  children,
  UPLOAD_APPLICATION,
  withAttr,
} from "./encoding-merge.ts";
import {
  encodingMovement,
  mergeMovements,
  placedEncoding,
  sourcesProblem,
  type PlacedEncoding,
} from "./encoding-movements.ts";
import { proposalOf } from "./encoding-proposal.ts";
import {
  buildFacsimileMei,
  DEF_CHANGE_PREFIX,
  labelOverrides,
  measureLabels,
  parseFacsimileMei,
  scoreDefinitions,
  signOf,
  type ParsedFacsimile,
  type ScoreDefModel,
  type ZoneModel,
} from "./mei-facsimile.ts";
import { tidyMei } from "./mei-format.ts";
import { BaseScoreError, spliceSegments } from "./mei-page-splice.ts";
import {
  divisionContents,
  scoreSegments,
  segmentRanges,
  segmentTitle,
  type ScoreSegment,
  type SegmentRange,
} from "./mei-segments.ts";
import { applicationsIn, recordApplications } from "./mei-provenance.ts";
import {
  emptyChange,
  emptyChangeProblem,
  proposedPlaces,
} from "./setup/segment-definitions.ts";
import { firstElementNamed, tagAttribute, tagsIn } from "./mei-xml.ts";

/** The fields of a measure the segmentation sets. */
const SEGMENTATION_FIELDS = ["division", "mdivName", "sectionName"] as const;

/** The field of a measure a score definition task sets. */
const DEFINITION_FIELDS = ["defChange"] as const;

/** The fields of a measure a repeats and endings task sets. */
const REPEAT_FIELDS = [
  "rptStart",
  "rptEnd",
  "rptBoth",
  "barline",
  "ending",
  "signs",
] as const;

type OwnedField =
  | (typeof SEGMENTATION_FIELDS)[number]
  | (typeof DEFINITION_FIELDS)[number]
  | (typeof REPEAT_FIELDS)[number];

/** `to` with the `fields` of `from`; a field `from` lacks is removed. */
function take(
  to: ZoneModel,
  from: ZoneModel,
  fields: readonly OwnedField[],
): void {
  for (const field of fields) {
    if (from[field] === undefined) delete to[field];
    else Object.assign(to, { [field]: structuredClone(from[field]) });
  }
}

/** The measures of a model in score order. */
const zonesOf = (model: ParsedFacsimile): ZoneModel[] =>
  model.pages.flatMap((page) => page.zones);

/** What the automatic numbering (measureLabels) numbers each measure of `model` from. */
const numberingOf = (model: ParsedFacsimile) =>
  zonesOf(model).map((zone) => ({
    pickup: zone.pickup ?? false,
    movementStart: zone.division === "mdiv",
  }));

/** The xml:ids of the measure zones of `mei`'s facsimile, and the zones its measures name, each in document order. */
function zoneOrder(mei: string): { zones: string[]; measures: string[] } {
  const zones: string[] = [];
  const measures: string[] = [];
  const body = firstElementNamed(mei, "body");
  for (const tag of tagsIn(mei)) {
    if (tag.kind === "end") continue;
    const inBody = body !== null && tag.start > body.start;
    if (
      tag.name === "zone" &&
      !inBody &&
      tag.attributes?.get("type") === "measure"
    )
      zones.push(tag.attributes.get("xml:id") ?? "");
    else if (tag.name === "measure" && inBody)
      measures.push((tag.attributes?.get("facs") ?? "").replace(/^#/, ""));
  }
  return { zones, measures };
}

/**
 * The campaign's score as a model. Throws a BaseScoreError when it cannot be
 * read, has no measures, or its measures do not follow its measure zones one
 * for one in order (the model numbers measures by their zones).
 */
function parseBase(mei: string): ParsedFacsimile {
  let model: ParsedFacsimile;
  try {
    model = parseFacsimileMei(mei);
  } catch (e) {
    throw new BaseScoreError((e as Error).message);
  }
  if (!model.hasMeasures)
    throw new BaseScoreError("The score has no measures yet.");
  const { zones, measures } = zoneOrder(mei);
  if (
    zones.length !== zonesOf(model).length ||
    measures.length !== zones.length ||
    measures.some((zone, i) => zone !== zones[i])
  )
    throw new BaseScoreError(
      "The measures of the score do not follow its measure boxes in order.",
    );
  return model;
}

/**
 * The submitted score as a model. Throws when it cannot be read, or when it
 * does not have the pages of `base` with the same measures on each: as many,
 * and no two at a position with different xml:ids.
 */
function parseFork(mei: string, base: ParsedFacsimile): ParsedFacsimile {
  let model: ParsedFacsimile;
  try {
    model = parseFacsimileMei(mei);
  } catch (e) {
    throw new Error(
      `The submitted score cannot be read: ${(e as Error).message}`,
    );
  }
  if (model.pages.length !== base.pages.length)
    throw new Error(
      `The score has ${base.pages.length} pages, the submission ${model.pages.length}.`,
    );
  base.pages.forEach((page, i) => {
    const count = model.pages[i].zones.length;
    if (count !== page.zones.length)
      throw new Error(
        `Page ${i + 1} holds ${page.zones.length} measures in the score and ${count} in the submission.`,
      );
    const other = page.zones.find((zone, k) => {
      const { id } = model.pages[i].zones[k];
      return zone.id && id && zone.id !== id;
    });
    if (other)
      throw new Error(
        `Measure ${other.label} on page ${i + 1} of the score is another measure in the submission.`,
      );
  });
  return model;
}

/** The segments of the campaign's score with their measures; throws a BaseScoreError when they cannot be read. */
function segmentsOf(mei: string, model: ParsedFacsimile): SegmentRange[] {
  const read = segmentRanges(mei, zonesOf(model).length);
  if (!read.ok) throw new BaseScoreError(read.message);
  return read.segments;
}

// The elements whose xml:id the builder leaves to addXmlIds (mei-ids.ts),
// which numbers them across the whole document, and the elements whose
// xml:id names the place of the elements they hold.
const NUMBERED = new Set([
  "staff",
  "layer",
  "mRest",
  "staffGrp",
  "staffDef",
  "label",
  "labelAbbr",
  "layerDef",
  "instrDef",
  "ending",
]);
const ANCHORS = new Set(["measure", "scoreDef", "section", "mdiv"]);

/**
 * `mei` with each xml:id in its `<body>` that numbers its element (on an
 * element named as in NUMBERED), across the document (`staff-12`) or within
 * any enclosing element (`scoreDef-1-staffDef-1`), replaced by one numbered
 * by its position within the nearest enclosing measure, score definition,
 * section or movement with an xml:id (`measure-3-staff-2`). The ids of a
 * built part then depend on that part's elements alone, not on the ids the
 * model carries, so a part taken from a built score does not repeat an id
 * of the parts around it or of its own, and the same part built from two
 * models that differ elsewhere is the same text.
 */
export function stableIds(mei: string): string {
  const body = firstElementNamed(mei, "body");
  if (!body) return mei;
  const open: { name: string; id: string }[] = [];
  const counts = new Map<string, number>();
  let out = "";
  let last = 0;
  for (const tag of tagsIn(mei, body.start)) {
    if (tag.start >= body.end) break;
    if (tag.kind === "end") {
      open.pop();
      continue;
    }
    let id = tag.attributes?.get("xml:id") ?? "";
    if (
      NUMBERED.has(tag.name) &&
      new RegExp(`^(?:.*-)?${tag.name}-\\d+$`).test(id)
    ) {
      const anchor = [...open]
        .reverse()
        .find((o) => ANCHORS.has(o.name) && o.id)?.id;
      if (anchor) {
        const key = `${anchor} ${tag.name}`;
        const n = (counts.get(key) ?? 0) + 1;
        counts.set(key, n);
        id = `${anchor}-${tag.name}-${n}`;
        out +=
          mei.slice(last, tag.start) +
          mei
            .slice(tag.start, tag.end)
            .replace(/\bxml:id="[^"]*"/, `xml:id="${id}"`);
        last = tag.end;
      }
    }
    if (tag.kind === "start") open.push({ name: tag.name, id });
  }
  return out + mei.slice(last);
}

/** The score built from `model`, as every merge builds it. */
/** What the builder writes into the measures and score definitions besides the model. */
type Seed = Pick<
  NonNullable<Parameters<typeof buildFacsimileMei>[1]>,
  "emptyMeasures" | "optimize"
>;

const build = (model: ParsedFacsimile, seed: Seed = {}): string =>
  stableIds(buildFacsimileMei(model, { withBreaks: true, ...seed }));

/** Whether the score `mei` holds an uploaded encoding, as its header records it. */
export const holdsUpload = (mei: string): boolean =>
  applicationsIn(mei).some(({ name }) => name === UPLOAD_APPLICATION);

/**
 * The built score `built` with the notation of the campaign's score `base`,
 * measure by measure in order: the measure's staves and control events in
 * place of the built rests, its barlines other than repeats where the built
 * measure has none, and the definitions of clefs, transpositions and staves
 * before it (`<scoreDef>` and `<staffDef>` elements that neither open a
 * movement nor mark a change of key or meter). The number, the pickup, the
 * repeats, the box and the signs are the built score's.
 */
function withNotation(built: string, base: string): string {
  const from = readMeasures(base);
  const to = readMeasures(built);
  if (from.length !== to.length)
    throw new BaseScoreError(
      `The score holds ${from.length} measures, the score built from its boxes ${to.length}.`,
    );
  const openings = new Set(
    scoreDefinitions(base).flatMap((d) => (d.kind === "movement" ? d.id : [])),
  );
  const childrenOf = (mei: string, at: { start: number; end: number }) =>
    children(mei.slice(at.start, at.end).replace(/^<[^>]*>|<\/measure>$/g, ""));
  let out = "";
  let last = 0;
  to.forEach((measure, i) => {
    const source = from[i];
    const leading = source.leading.filter((definition) => {
      const id = tagAttribute(definition, "xml:id") ?? "";
      return !openings.has(id) && !id.startsWith(DEF_CHANGE_PREFIX);
    });
    const sourceTag = /^<[^>]*>/.exec(base.slice(source.start))![0];
    let open = /^<[^>]*>/.exec(built.slice(measure.start))![0];
    for (const side of ["left", "right"]) {
      const barline = tagAttribute(sourceTag, side);
      if (barline && !barline.startsWith("rpt") && !tagAttribute(open, side))
        open = withAttr(open, side, barline);
    }
    const notation = childrenOf(base, source).filter((c) => !signOf(c.text));
    const signs = childrenOf(built, measure).filter((c) => signOf(c.text));
    out +=
      built.slice(last, measure.start) +
      leading.join("") +
      open +
      [...notation, ...signs].map((child) => child.text).join("") +
      "</measure>";
    last = measure.end;
  });
  return out + built.slice(last);
}

/** Text compared without its xml:ids and the whitespace between tags. */
const comparable = (xml: string): string =>
  xml
    .replace(/\s+xml:id="[^"]*"/g, "")
    .replace(/>\s+</g, "><")
    .trim();

/**
 * The xml:ids of those of `segments` whose content in the campaign's score
 * `mei` is not what the builder writes for it from the score's own model
 * `model` and `seed`, compared without xml:ids and the whitespace between
 * tags: the segments that hold notation or anything else entered into the
 * score.
 */
export function segmentsWithNotation(
  mei: string,
  model: ParsedFacsimile,
  segments: ScoreSegment[],
  seed: Seed = {},
): string[] {
  return differing(mei, build(model, seed), segments).map(({ id }) => id);
}

/** Those of `segments` whose content differs between the scores `a` and `b`
    (comparable), or that `a` does not hold once. */
function differing<S extends ScoreSegment>(
  a: string,
  b: string,
  segments: S[],
): S[] {
  const contentOf = (xml: string, id: string) => {
    const found = divisionContents(xml, id);
    return found.length === 1
      ? comparable(xml.slice(found[0].from, found[0].to))
      : null;
  };
  return segments.filter(({ content }) => {
    const own = contentOf(a, content);
    return own === null || own !== contentOf(b, content);
  });
}

/**
 * `mei` prepared for comparing the notation merged from an uploaded encoding:
 * each xml:id inside a measure, and each reference to it, is replaced by the
 * place of its element, as the ids given to clashing ones depend on the rest
 * of the score, and the barlines other than repeats are left out, as setting
 * and taking back a repeat loses the encoding's.
 */
function withPlacedIds(mei: string): string {
  const text = tidyMei(mei);
  const places = new Map<string, string>();
  let measure = 0;
  let element = 0;
  for (const tag of tagsIn(text)) {
    if (tag.kind === "end") continue;
    if (tag.name === "measure") {
      measure++;
      element = 0;
    }
    element++;
    const id = tag.attributes?.get("xml:id");
    if (measure && id) places.set(id, `at-${measure}-${element}`);
  }
  return text
    .replace(/(\s[\w.:-]+=")([^"]*#[^"]*)(")/g, (_, open, value, close) =>
      [
        open,
        value.replace(
          /#([^\s#]+)/g,
          (ref: string, id: string) => `#${places.get(id) ?? ref.slice(1)}`,
        ),
        close,
      ].join(""),
    )
    .replace(/<measure\b[^>]*>/g, (tag) =>
      tag.replace(/\s(?:left|right)="(?!rpt)[^"]*"/g, ""),
    );
}

/**
 * How the measures of `segments` are seeded in the campaign's score: with
 * rests, or with empty layers. Throws when one of them holds notation
 * (segmentsWithNotation), unless the score holds an uploaded encoding, whose
 * notation is kept.
 */
function seedOf(
  mei: string,
  model: ParsedFacsimile,
  segments: ScoreSegment[],
  task: string,
): Seed {
  if (holdsUpload(mei)) return {};
  const optimize = optimizes(mei);
  const rests = segmentsWithNotation(mei, model, segments, { optimize });
  if (!rests.length) return { optimize };
  const seed = { emptyMeasures: true, optimize };
  const empty = segmentsWithNotation(mei, model, segments, seed);
  if (!empty.length) return seed;
  const noted = empty.find((id) => rests.includes(id)) ?? empty[0];
  const segment = segments.find((s) => s.id === noted)!;
  throw new Error(
    `${segmentTitle(segment)} already holds notation, so ${task} can no longer change it.`,
  );
}

/**
 * `use` applied to the score built from `merged`, the campaign's model
 * `base` with the submitted fields. When it throws an Error that is no
 * BaseScoreError, `use` is applied to the score built from `base` alone: a
 * failure there too is the campaign's score's (a BaseScoreError with that
 * failure's message), otherwise the submission's. `write` builds the score
 * from a model.
 */
export function fromBuilt(
  base: ParsedFacsimile,
  merged: ParsedFacsimile,
  use: (built: string) => string,
  write: (model: ParsedFacsimile) => string = (model) => build(model),
): string {
  try {
    return use(write(merged));
  } catch (e) {
    if (e instanceof BaseScoreError) throw e;
    try {
      use(write(base));
    } catch (own) {
      throw new BaseScoreError(
        `The score does not match the score built again from its own measures: ${(own as Error).message}`,
      );
    }
    throw new Error(
      `The submission cannot be written into the score: ${(e as Error).message}`,
    );
  }
}

/**
 * How a merge onto the campaign's score `baseMei` builds the score: from the
 * model and `seed` (seedOf), with the score's notation where it holds an
 * uploaded encoding (withNotation).
 */
const writerFor =
  (baseMei: string, seed: Seed) =>
  (model: ParsedFacsimile): string =>
    holdsUpload(baseMei)
      ? withNotation(build(model, seed), baseMei)
      : build(model, seed);

/**
 * The score a segmentation makes: the campaign's score built again with the
 * divisions and names (`division`, `mdivName`, `sectionName`) of the submitted
 * score's measures, matched by position, and everything else from the
 * campaign's score, its header included. The measure numbers are counted again (measureLabels)
 * with the movements of the submission; a number that differs from the one
 * the counting gives with the score's own movements (labelOverrides) stays.
 * A movement's score definition, or a change's values, at a measure that no
 * longer starts one is dropped. Throws when the submission's pages or their
 * numbers of measures differ from the score's, when a segment of the score
 * holds notation, and as fromBuilt does when the built score cannot be
 * divided into segments.
 */
export function mergeSegmentation(baseMei: string, forkMei: string): string {
  const base = parseBase(baseMei);
  const fork = parseFork(forkMei, base);
  const seed = seedOf(
    baseMei,
    base,
    segmentsOf(baseMei, base),
    "the segmentation",
  );
  const merged = structuredClone(base);
  const forkZones = zonesOf(fork);
  zonesOf(merged).forEach((zone, i) =>
    take(zone, forkZones[i], SEGMENTATION_FIELDS),
  );
  // The numbers restart at each movement; a number entered by hand stays.
  const overrides = labelOverrides(
    numberingOf(base),
    zonesOf(base).map((zone) => zone.label),
  );
  const labels = measureLabels(
    numberingOf(merged).map((m, i) => ({ ...m, override: overrides[i] })),
  );
  zonesOf(merged).forEach((zone, i) => (zone.label = labels[i]));
  return fromBuilt(
    base,
    merged,
    (built) => {
      const read = scoreSegments(built);
      if (!read.ok) throw new Error(read.message);
      return built;
    },
    writerFor(baseMei, seed),
  );
}

/**
 * The score a repeats and endings task makes: the campaign's score with the
 * content of its segments built again with the barlines, endings and
 * signs (`rptStart`, `rptEnd`, `rptBoth`, `barline`, `ending`, `signs`) of
 * the submitted score's measures, matched by position; everything else stays
 * the campaign's. Where the score holds an uploaded encoding, a measure the
 * submission gives no barline keeps the encoding's (withNotation). Throws as
 * parseFork does, when a segment holds notation, and as spliceSegments does
 * (fromBuilt).
 */
export function mergeRepeats(baseMei: string, forkMei: string): string {
  const base = parseBase(baseMei);
  const fork = parseFork(forkMei, base);
  const segments = segmentsOf(baseMei, base);
  const seed = seedOf(baseMei, base, segments, "the repeats and endings task");
  const merged = structuredClone(base);
  const forkZones = zonesOf(fork);
  zonesOf(merged).forEach((zone, i) => take(zone, forkZones[i], REPEAT_FIELDS));
  return fromBuilt(
    base,
    merged,
    (built) =>
      spliceSegments(
        baseMei,
        built,
        segments.map((s) => s.id),
      ),
    writerFor(baseMei, seed),
  );
}

/**
 * The score definition in force at the movement that starts at measure
 * `ordinal` of `model`: its own (movementDefs), else that of the movement
 * before it, the opening one (scoreDef) for the first.
 */
function definitionAt(model: ParsedFacsimile, ordinal: number): ScoreDefModel {
  const at = Object.keys(model.movementDefs ?? {})
    .map(Number)
    .filter((k) => k <= ordinal)
    .sort((a, b) => b - a)[0];
  return at === undefined ? model.scoreDef : model.movementDefs![at];
}

/** An uploaded encoding a score definition task merges. */
export interface UploadedEncoding {
  /** The uploaded file, as committed. */
  upload: string;
  /** The campaign's alignment record (`alignment.json`). */
  record: string;
  /** Per movement, the staves of the encoding the submission chooses. */
  staves: MovementStaves;
}

/** The movements of a score: their measures and the xml:id of the first. */
type Movement = SegmentRange & { firstId: string };

/** The uploaded encoding of a piece with its placement in the measures of
    `model`; throws a BaseScoreError when they do not fit each other. */
function placedIn(
  { upload, record }: UploadedEncoding,
  model: ParsedFacsimile,
): PlacedEncoding {
  let placed: PlacedEncoding;
  try {
    placed = placedEncoding(upload, record);
  } catch (e) {
    throw new BaseScoreError(
      `The uploaded encoding cannot be merged: ${(e as Error).message}.`,
    );
  }
  const measures = zonesOf(model).length;
  if (placed.matches.length !== measures)
    throw new BaseScoreError(
      `The encoding alignment places ${placed.matches.length} measures, the score has ${measures}.`,
    );
  return placed;
}

/**
 * How a score definition task's merge writes the notation of an uploaded
 * encoding: `base` for the campaign's own score, `merged` for the submitted
 * definitions. Throws when the staves chosen for a movement do not fit its
 * definition or the encoding, and when a segment of the campaign's score holds
 * neither what the builder writes nor what the merge makes with the staves
 * recorded before.
 */
function encodingWriters(
  baseMei: string,
  base: ParsedFacsimile,
  fork: ParsedFacsimile,
  movements: Movement[],
  segments: SegmentRange[],
  encoding: UploadedEncoding,
): Record<"base" | "merged", (model: ParsedFacsimile) => string> {
  const placed = placedIn(encoding, base);
  const problemOf = (
    movement: Movement,
    sources: (number | null)[] | undefined,
    model: ParsedFacsimile,
  ) =>
    sourcesProblem(
      sources,
      definitionAt(model, movement.from).staves.length,
      encodingMovement(placed, movement),
    );
  for (const movement of movements) {
    const problem = problemOf(
      movement,
      encoding.staves[movement.firstId],
      fork,
    );
    if (problem) throw new Error(`${segmentTitle(movement)}: ${problem}.`);
  }
  // The keys of single staves come from the score where it sets a change, and
  // where the encoding has one that the score may leave out.
  const proposed = proposedPlaces(proposalOf(placed), []);
  const writer =
    (staves: MovementStaves) =>
    (model: ParsedFacsimile): string =>
      mergeMovements(
        build(model),
        placed,
        movements.map(({ from, to, firstId }) => ({
          from,
          to,
          sources: staves[firstId],
        })),
        new Set([
          ...proposed,
          ...zonesOf(model).flatMap((zone, i) => (zone.defChange ? [i] : [])),
        ]),
      );
  const recorded = movementStavesOf(encoding.record);
  const noted = differing(baseMei, build(base), segments);
  const before =
    noted.length &&
    movements.every((m) => !problemOf(m, recorded[m.firstId], base))
      ? writer(recorded)
      : null;
  const edited = before
    ? differing(withPlacedIds(baseMei), withPlacedIds(before(base)), noted)
    : noted;
  if (edited.length)
    throw new Error(
      `${segmentTitle(edited[0])} holds notation that does not come from the uploaded encoding, so the score definition task can no longer change it.`,
    );
  return { base: before ?? build, merged: writer(encoding.staves) };
}

/**
 * The score a score definition task makes. Of the submitted score only the
 * definitions are taken, by the position of their measure: the opening one
 * (`scoreDef`), that of each later movement with one of its own
 * (`movementDefs`; the others have a copy of the one before), and the changes
 * of key or meter with their places (`defChange`) and values (`defChanges`),
 * in place of the score's own. From the score built with them, the campaign's
 * score takes the opening `<scoreDef>` of every movement and the content of
 * every segment, whose staves follow the definitions and whose signs stand at
 * beats of the meter in force.
 *
 * With `encoding` the notation of the piece's uploaded encoding is merged into
 * the built score, movement by movement, from the staves the submission
 * chooses; where the score holds it already, it is merged anew. Throws as
 * parseFork does, when a segment holds other notation (encodingWriters), when
 * the merged score names a staff or an element it does not have, when a change
 * changes nothing (emptyChange), when the staves of a movement prepared by OMR
 * are given and the submission defines another number, and as spliceSegments
 * does (fromBuilt).
 */
export function mergeScoreDefinition(
  baseMei: string,
  forkMei: string,
  encoding: UploadedEncoding | null = null,
): string {
  const base = parseBase(baseMei);
  const fork = parseFork(forkMei, base);
  const segments = segmentsOf(baseMei, base);
  if (!encoding && holdsUpload(baseMei))
    throw new BaseScoreError(
      "The score holds the notation of an uploaded encoding, whose files are missing.",
    );
  const seed = encoding
    ? {}
    : seedOf(baseMei, base, segments, "the score definition task");
  // The first segment of each movement, with the measures of the movement.
  const openings = segments.filter(
    (s, i) => i === 0 || s.mdiv !== segments[i - 1].mdiv,
  );
  const baseZones = zonesOf(base);
  const movements: Movement[] = openings.map((s, i) => ({
    ...s,
    to: openings[i + 1]?.from ?? baseZones.length,
    firstId: baseZones[s.from].id ?? "",
  }));
  if (seed.emptyMeasures)
    for (const opening of openings) {
      const staves = definitionAt(base, opening.from).staves.length;
      const defined = definitionAt(fork, opening.from).staves.length;
      if (defined !== staves)
        throw new Error(
          `The piece's staves come from the naming of its staves, which gives ${staves}; the submission defines ${defined}.`,
        );
    }

  const merged = structuredClone(base);
  const starts = new Set(openings.map((s) => s.from));
  const valuesAt = <T>(
    values: Record<number, T> | undefined,
    wanted: (ordinal: number) => boolean,
  ) =>
    structuredClone(
      Object.fromEntries(
        Object.entries(values ?? {}).filter(([i]) => wanted(Number(i))),
      ),
    ) as Record<number, T>;
  merged.scoreDef = structuredClone(fork.scoreDef);
  merged.movementDefs = valuesAt(
    fork.movementDefs,
    (i) => i > 0 && starts.has(i),
  );
  const forkZones = zonesOf(fork);
  zonesOf(merged).forEach((zone, i) => {
    take(zone, forkZones[i], DEFINITION_FIELDS);
    if (starts.has(i)) delete zone.defChange;
  });
  merged.defChanges = valuesAt(
    fork.defChanges,
    (i) => zonesOf(merged)[i]?.defChange ?? false,
  );
  const empty = emptyChange(merged);
  if (empty !== null) throw new Error(emptyChangeProblem(empty));
  const writers =
    encoding &&
    encodingWriters(baseMei, base, fork, movements, segments, encoding);
  const mei = fromBuilt(
    base,
    merged,
    (built) =>
      spliceSegments(
        baseMei,
        built,
        segments.map((s) => s.id),
        openings.map((s) => s.mdiv),
        true,
      ),
    writers
      ? (model) => writers[model === base ? "base" : "merged"](model)
      : (model) => build(model, seed),
  );
  if (!encoding) return mei;
  const [problem] = checkScore(mei, (measure) => {
    const { from } = movements.filter((m) => m.from <= measure).at(-1)!;
    return definitionAt(merged, from).staves.length;
  });
  if (problem)
    throw new Error(`The merged score has a fault: ${problem.text}.`);
  return recordApplications(mei, [{ name: UPLOAD_APPLICATION }]);
}

/**
 * `baseMei` with the score definition of `forkMei`, which the staff naming of
 * a piece prepared by OMR gives the piece: its staves with their names,
 * groups, clefs, key and meter, in every movement. The divisions, repeats and
 * boxes stay the base's. Throws like mergeSegmentation, and when a segment
 * holds notation.
 */
export function mergeStaffNaming(baseMei: string, forkMei: string): string {
  const base = parseBase(baseMei);
  const fork = parseFork(forkMei, base);
  const seed = seedOf(
    baseMei,
    base,
    segmentsOf(baseMei, base),
    "the staff naming",
  );
  const merged = structuredClone(base);
  merged.scoreDef = structuredClone(fork.scoreDef);
  delete merged.movementDefs;
  return fromBuilt(
    base,
    merged,
    (built) => built,
    writerFor(baseMei, { ...seed, optimize: optimizes(forkMei) }),
  );
}

/**
 * The score a submission of the setup task at `locator` makes
 * (mergeSegmentation, mergeStaffNaming, mergeRepeats, mergeScoreDefinition;
 * a staff layout leaves the score as it is); null for a locator of another
 * kind. `encoding` is the piece's uploaded encoding for a score definition;
 * null for a piece without one.
 */
export function mergeSetupSubmission(
  locator: string,
  baseMei: string,
  forkMei: string,
  encoding: UploadedEncoding | null = null,
): string | null {
  if (locator === "segmentation") return mergeSegmentation(baseMei, forkMei);
  if (locator === "staff-layout") return baseMei;
  if (locator === "staff-naming") return mergeStaffNaming(baseMei, forkMei);
  if (locator === "repeats") return mergeRepeats(baseMei, forkMei);
  if (locator === "scoredef")
    return mergeScoreDefinition(baseMei, forkMei, encoding);
  return null;
}
