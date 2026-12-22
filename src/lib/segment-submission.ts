// The submissions of the setup tasks of a score divided into larger segments
// (mei-segments.ts): the segmentation (locator `segmentation`), the repeats
// and endings of a segment (`repeats-<xml:id>`) and the score definitions
// that start in a segment (`scoredef-<xml:id>`). Pure functions: MEI text in,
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
// A score that holds an uploaded encoding (holdsUpload) has notation before
// its setup tasks run. There the notation of the score's measures is put
// into the built score (withNotation), and no segment is refused.

import { readMeasures } from "./encoding-align.ts";
import { withoutStaffKeys } from "./encoding-structure.ts";
import { children, UPLOAD_APPLICATION, withAttr } from "./encoding-merge.ts";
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
import { BaseScoreError, spliceSegments } from "./mei-page-splice.ts";
import {
  divisionContents,
  scoreSegments,
  segmentName,
  segmentRanges,
  segmentTitle,
  type ScoreSegment,
  type SegmentRange,
} from "./mei-segments.ts";
import { applicationsIn } from "./mei-provenance.ts";
import { firstElementNamed, tagAttribute, tagsIn } from "./mei-xml.ts";
import {
  repeatsSegmentOfLocator,
  scoreDefSegmentOfLocator,
} from "./campaign-graph.ts";

/** The fields of a measure the segmentation sets. */
const SEGMENTATION_FIELDS = [
  "division",
  "mdivName",
  "sectionName",
  "defChange",
] as const;

/** The fields of a measure a repeats and endings task sets. */
const REPEAT_FIELDS = [
  "rptStart",
  "rptEnd",
  "rptBoth",
  "ending",
  "signs",
] as const;

type OwnedField =
  | (typeof SEGMENTATION_FIELDS)[number]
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

/** The segment `id` of `segments`; throws a BaseScoreError without one. */
function segmentNamed(segments: SegmentRange[], id: string): SegmentRange {
  const segment = segments.find((s) => s.id === id);
  if (!segment)
    throw new BaseScoreError(`The score has no ${segmentName(id)}.`);
  return segment;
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

/** Whether the systems of the score `mei` leave out staves (@optimize). */
const optimizes = (mei: string): boolean =>
  /<scoreDef\b[^>]*\soptimize="true"/.test(mei);

const build = (model: ParsedFacsimile, seed: Seed = {}): string =>
  stableIds(buildFacsimileMei(model, { withBreaks: true, ...seed }));

/** Whether the score `mei` holds an uploaded encoding, as its header records it. */
export const holdsUpload = (mei: string): boolean =>
  applicationsIn(mei).some(({ name }) => name === UPLOAD_APPLICATION);

/** The measures (by ordinal) a score definition task sets a movement's definition or a change at. */
interface DefinedAt {
  redefined: ReadonlySet<number>;
  rekeyed: ReadonlySet<number>;
}

/**
 * The built score `built` with the notation of the campaign's score `base`,
 * measure by measure in order: the measure's staves and control events in
 * place of the built rests, its barlines other than repeats where the built
 * measure has none, and the definitions of clefs, transpositions and staves
 * before it (`<scoreDef>` and `<staffDef>` elements that neither open a
 * movement nor mark a change of key or meter). The number, the pickup, the
 * repeats, the box and the signs are the built score's. A score definition
 * set at a measure takes the place of the definitions before it: at the
 * measures of `redefined` (by ordinal), where a movement's is set, they are
 * left out, and at those of `rekeyed`, where a change of key or meter is
 * set, the keys of single staves are taken out of them.
 */
function withNotation(
  built: string,
  base: string,
  { redefined, rekeyed }: DefinedAt,
): string {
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
    const kept = redefined.has(i)
      ? []
      : source.leading.filter((definition) => {
          const id = tagAttribute(definition, "xml:id") ?? "";
          return !openings.has(id) && !id.startsWith(DEF_CHANGE_PREFIX);
        });
    const leading = rekeyed.has(i) ? kept.map(withoutStaffKeys) : kept;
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
  const built = build(model, seed);
  const contentOf = (xml: string, id: string) => {
    const found = divisionContents(xml, id);
    return found.length === 1
      ? comparable(xml.slice(found[0].from, found[0].to))
      : null;
  };
  return segments
    .filter((segment) => {
      const base = contentOf(mei, segment.content);
      return base === null || base !== contentOf(built, segment.content);
    })
    .map((segment) => segment.id);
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
  (
    baseMei: string,
    seed: Seed,
    defined: DefinedAt = { redefined: new Set(), rekeyed: new Set() },
  ) =>
  (model: ParsedFacsimile): string =>
    holdsUpload(baseMei)
      ? withNotation(build(model, seed), baseMei, defined)
      : build(model, seed);

/**
 * The score a segmentation makes: the campaign's score built again with the
 * divisions, names and marks of a change of key or meter (`division`,
 * `mdivName`, `sectionName`, `defChange`) of the submitted score's measures,
 * matched by position, and everything else from the campaign's score, its
 * header included. The measure numbers are counted again (measureLabels)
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
 * The score a repeats and endings task of segment `segmentId` makes: the
 * campaign's score with that segment's content built again with the repeat
 * barlines, endings and signs (`rptStart`, `rptEnd`, `rptBoth`, `ending`,
 * `signs`) of the submitted score's measures of the segment, matched by
 * position; everything else stays the campaign's. Throws as parseFork does,
 * when the segment holds notation, and as spliceSegments does (fromBuilt).
 */
export function mergeRepeats(
  baseMei: string,
  forkMei: string,
  segmentId: string,
): string {
  const base = parseBase(baseMei);
  const fork = parseFork(forkMei, base);
  const segment = segmentNamed(segmentsOf(baseMei, base), segmentId);
  const seed = seedOf(baseMei, base, [segment], "the repeats and endings task");
  const merged = structuredClone(base);
  const zones = zonesOf(merged);
  const forkZones = zonesOf(fork);
  for (let i = segment.from; i < segment.to; i++)
    take(zones[i], forkZones[i], REPEAT_FIELDS);
  return fromBuilt(
    base,
    merged,
    (built) => spliceSegments(baseMei, built, [segmentId]),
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
  return structuredClone(
    at === undefined ? model.scoreDef : model.movementDefs![at],
  );
}

/**
 * The score a score definition task of segment `segmentId` makes. Of the
 * submitted score only the definitions that start in the segment are taken,
 * by the position of their measure: the movement's opening definition when
 * the segment is the first of its movement (the score's `scoreDef` for the
 * first movement, `movementDefs` otherwise), and the values of each change
 * of key or meter in the segment (`defChanges`), which take the place of the
 * keys of single staves an uploaded encoding has there. From the score built with
 * them, the campaign's score takes, when the segment starts a movement, the
 * movement's opening `<scoreDef>` and the content of every segment of that
 * movement, whose staves follow the definition, and the same of each
 * following movement without a definition of its own in the campaign's
 * score, which has a copy of it, up to the first movement with its own;
 * otherwise the content of this segment and of the segments after it in
 * the movement up to, not including, the next one in which a change with a
 * meter starts, as the signs of their measures stand at beats of the meter
 * in force. Throws when no definition starts in the segment
 * (BaseScoreError), as parseFork does, when one of those segments holds
 * notation, and as spliceSegments does (fromBuilt).
 */
export function mergeScoreDefinition(
  baseMei: string,
  forkMei: string,
  segmentId: string,
): string {
  const base = parseBase(baseMei);
  const fork = parseFork(forkMei, base);
  const segments = segmentsOf(baseMei, base);
  const segment = segmentNamed(segments, segmentId);
  if (segment.definitions.length === 0)
    throw new BaseScoreError(
      `No score definition starts in ${segmentTitle(segment)}.`,
    );
  const movement = segments.filter((s) => s.mdiv === segment.mdiv);
  const opens = movement[0].id === segmentId;
  const after = movement.slice(movement.indexOf(segment) + 1);
  // The signs of a measure stand at beats of the meter in force, so the
  // segments up to the next change of meter follow this one's definitions.
  // Their encoding tasks wait for this task, directly or through the score
  // definition tasks of the changes of key between.
  const zonesOfBase = zonesOf(base);
  const setsMeter = (s: SegmentRange) =>
    zonesOfBase.slice(s.from, s.to).some((zone, i) => {
      const change = zone.defChange ? base.defChanges?.[s.from + i] : undefined;
      return Boolean(
        change?.meterSym || change?.meterCount || change?.meterUnit,
      );
    });
  const next = after.findIndex(setsMeter);
  // The movements after this one without a definition of their own have a
  // copy of this one's, up to the first with its own. Their encoding tasks
  // wait for their own score definition tasks, which come after this one.
  const copies: string[] = [];
  if (opens) {
    const mdivs = [...new Set(segments.map((s) => s.mdiv))];
    for (const mdiv of mdivs.slice(mdivs.indexOf(segment.mdiv) + 1)) {
      const first = segments.find((s) => s.mdiv === mdiv)!;
      if (base.movementDefs?.[first.from]) break;
      copies.push(mdiv);
    }
  }
  const range = opens
    ? segments.filter((s) => s.mdiv === segment.mdiv || copies.includes(s.mdiv))
    : [segment, ...(next < 0 ? after : after.slice(0, next))];
  const seed = seedOf(baseMei, base, range, "the score definition task");

  const merged = structuredClone(base);
  if (opens) {
    const definition = definitionAt(fork, segment.from);
    const staves = definitionAt(base, segment.from).staves.length;
    if (holdsUpload(baseMei) && definition.staves.length !== staves)
      throw new Error(
        `${segmentTitle(segment)} holds notation for ${staves} staves, the submission defines ${definition.staves.length}.`,
      );
    if (seed.emptyMeasures && definition.staves.length !== staves)
      throw new Error(
        `The piece's staves come from the naming of its staves, which gives ${staves}; the submission defines ${definition.staves.length}.`,
      );
    if (segment.from === 0) merged.scoreDef = definition;
    else
      merged.movementDefs = {
        ...merged.movementDefs,
        [segment.from]: definition,
      };
  }
  const zones = zonesOf(merged);
  const changes = { ...merged.defChanges };
  const rekeyed = new Set<number>();
  for (let i = segment.from; i < segment.to; i++) {
    if (!zones[i].defChange || (opens && i === segment.from)) continue;
    rekeyed.add(i);
    const values = fork.defChanges?.[i];
    if (values) changes[i] = structuredClone(values);
    else delete changes[i];
  }
  merged.defChanges = changes;
  return fromBuilt(
    base,
    merged,
    (built) =>
      spliceSegments(
        baseMei,
        built,
        range.map((s) => s.id),
        opens ? [segment.mdiv, ...copies] : [],
      ),
    writerFor(baseMei, seed, {
      redefined: new Set(opens ? [segment.from] : []),
      rekeyed,
    }),
  );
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
 * kind.
 */
export function mergeSetupSubmission(
  locator: string,
  baseMei: string,
  forkMei: string,
): string | null {
  if (locator === "segmentation") return mergeSegmentation(baseMei, forkMei);
  if (locator === "staff-layout") return baseMei;
  if (locator === "staff-naming") return mergeStaffNaming(baseMei, forkMei);
  const repeats = repeatsSegmentOfLocator(locator);
  if (repeats !== null) return mergeRepeats(baseMei, forkMei, repeats);
  const definition = scoreDefSegmentOfLocator(locator);
  if (definition !== null)
    return mergeScoreDefinition(baseMei, forkMei, definition);
  return null;
}
