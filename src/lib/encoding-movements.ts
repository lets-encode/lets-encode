// The music of an uploaded encoding per movement of a piece. The encoding
// alignment records where the encoding's measures go (`alignment.json`); the
// score definition task chooses, per movement, the staff of the encoding each
// staff of the score takes its music from (`movementStaves`), and the music is
// then merged into the measures of that movement (mergeMovements). The app and
// the coordinator merge with the same functions.
//
// Pure functions: MEI text and the alignment record in, MEI text and plain
// data out. No DOM, forge or network access.

import {
  applyFileEdits,
  fileEditsOf,
  passagesOf,
  placementOf,
  readMeasures,
  type FileSlot,
  type MeasureInfo,
} from "./encoding-align.ts";
import { withMeasureEdits } from "./encoding-measures.ts";
import {
  mergedScoreDef,
  mergeEncoding,
  type MergeResult,
} from "./encoding-merge.ts";
import { repeatedMeasures, type Passage } from "./encoding-passages.ts";
import {
  definitionStates,
  type DefinitionState,
} from "./encoding-structure.ts";
import {
  buildBlankScoreMei,
  DEFAULT_SCORE_DEF,
  sameTime,
  isPercussion,
  staffKeysig,
  withoutIds,
  type ScoreDefModel,
  type StaffModel,
} from "./mei-facsimile.ts";
import { addXmlIds } from "./mei-ids.ts";
import { tagsIn } from "./mei-xml.ts";
import { writtenKeysig } from "./transposition.ts";

/** Per staff of a score definition, the encoding's staff (1-based) its music
    comes from, null for an empty staff. */
export type StaffSources = (number | null)[];

/** An uploaded encoding with the changes the alignment recorded made to it,
    and where its measures go. */
export interface PlacedEncoding {
  /** The upload with an xml:id on every element, its measures divided, merged,
      removed and added as recorded. */
  upload: string;
  measures: MeasureInfo[];
  /** Per measure of the score, the file slot it holds or null. */
  matches: (FileSlot | null)[];
  passages: Passage[];
  /** Per file measure of a later time of a passage, the measure it repeats. */
  repeated: ReadonlyMap<number, number>;
  /** Per file measure, the score definition there. */
  states: DefinitionState[];
}

/**
 * The uploaded encoding `upload` as the alignment record `record` places it.
 * Throws when the record cannot be read, a measure cannot be divided or merged
 * as it says (the placement counts the measures after these changes), or it
 * names a measure the encoding does not have.
 */
export function placedEncoding(upload: string, record: string): PlacedEncoding {
  const edits = fileEditsOf(record);
  const file = applyFileEdits(
    withMeasureEdits(addXmlIds(upload, "u-"), edits.changed ?? []),
    edits,
  );
  const measures = readMeasures(file);
  const { passages } = passagesOf(record);
  const matches = placementOf(record);
  if (matches.some((slot) => slot && !measures[slot.measure]))
    throw new Error(
      "the alignment record places measures the encoding does not have",
    );
  return {
    upload: file,
    measures,
    matches,
    passages,
    repeated: repeatedMeasures(measures, passages),
    states: definitionStates(file, measures),
  };
}

/** The measures of a movement among the score's: from, up to but excluding to. */
export interface MovementRange {
  from: number;
  to: number;
}

/** What an uploaded encoding holds for a movement of the score. */
export interface EncodingMovement extends MovementRange {
  /** The definition in force at its first measure from the encoding, in the
      encoding's staves, without ids (withCommonKey). */
  def: ScoreDefModel;
  /**
   * The encoding's staves a staff of the movement can take its music from, by
   * number: those of `def`, and those written in the movement without being in
   * it (`defined` false).
   */
  staves: { n: number; staff: StaffModel; defined: boolean }[];
}

const KEYSIGS = ["0", ..."1234567"].flatMap((n) =>
  n === "0" ? [n] : [`${n}s`, `${n}f`],
);

/** A `def` whose score has no key, as where each staff states its own, with the
    key most of its staves are written in, read against their transpositions, as
    the score's; the others keep theirs as their own, a tablature staff none. */
export function withCommonKey(def: ScoreDefModel): ScoreDefModel {
  if (def.keysig !== "0") return def;
  const unpitched = ({ clefShape }: StaffModel) =>
    clefShape === "perc" || clefShape === "TAB";
  const follows = (key: string, staff: StaffModel) =>
    staffKeysig(def.keysig, staff) ===
    writtenKeysig(key, {
      diat: staff.transDiat ?? 0,
      semi: staff.transSemi ?? 0,
    });
  const count = (key: string) =>
    def.staves.filter((staff) => !unpitched(staff) && follows(key, staff))
      .length;
  const keysig = KEYSIGS.reduce((best, key) =>
    count(key) > count(best) ? key : best,
  );
  return {
    ...def,
    keysig,
    staves: def.staves.map((staff) => {
      if (isPercussion(staff)) return staff;
      if (unpitched(staff))
        return keysig === "0" ? staff : { keysig: "0", ...staff };
      const { keysig: _, ...plain } = staff;
      return follows(keysig, staff)
        ? plain
        : { ...plain, keysig: staffKeysig(def.keysig, staff) };
    }),
  };
}

/** What `placed` holds for the measures of `range`. */
export function encodingMovement(
  placed: PlacedEncoding,
  { from, to }: MovementRange,
): EncodingMovement {
  const { matches, measures, states } = placed;
  const held = matches.slice(from, to).flatMap((s) => (s ? [s.measure] : []));
  const before = matches
    .slice(0, from)
    .flatMap((s) => (s ? [s.measure] : []))
    .at(-1);
  const def = withCommonKey(
    withoutIds(
      (states[held[0] ?? before ?? 0]?.def as ScoreDefModel | undefined) ??
        DEFAULT_SCORE_DEF,
    ),
  );
  const noted = new Set(
    held.flatMap((m) =>
      [...measures[m].events].flatMap(([n, count]) => (count > 0 ? [n] : [])),
    ),
  );
  const extra = [...noted]
    .filter((n) => n > def.staves.length)
    .sort((a, b) => a - b);
  const elsewhere = (n: number) =>
    states.find((state) => state.def.staves[n - 1])?.def.staves[n - 1];
  return {
    from,
    to,
    def,
    staves: [
      ...def.staves.map((staff, i) => ({ n: i + 1, staff, defined: true })),
      ...extra.map((n) => {
        const { id: _, ...staff } = elsewhere(n) ?? DEFAULT_SCORE_DEF.staves[0];
        return { n, staff, defined: false };
      }),
    ],
  };
}

/** Whether the encoding has the same staves in both movements: as many, with
    the same names. */
export const sameStaves = (a: EncodingMovement, b: EncodingMovement): boolean =>
  a.def.staves.length === b.def.staves.length &&
  a.def.staves.every((staff, i) => staff.label === b.def.staves[i].label);

/** The sources a score definition's staves name (StaffModel.source). */
export const sourcesOf = (def: ScoreDefModel): StaffSources =>
  def.staves.map((staff) => staff.source ?? null);

/** `def` with the sources of its staves taken from `sources`. */
export const withSources = (
  def: ScoreDefModel,
  sources: StaffSources,
): ScoreDefModel => ({
  ...def,
  staves: def.staves.map((staff, i) => ({
    ...staff,
    source: sources[i] ?? null,
  })),
});

/** `def` without the sources of its staves. */
export const withoutSources = (def: ScoreDefModel): ScoreDefModel => ({
  ...def,
  staves: def.staves.map(({ source: _, ...staff }) => staff),
});

/**
 * The definition a movement opens with, each staff with its source: the
 * encoding's staves in its order or, where it has the same staves in the
 * movement before, those chosen there (`before`, with that movement's
 * definition), an empty staff as it is there. The encoding's groups are kept
 * where their staves are (mergedScoreDef).
 */
export function proposedDefinition(
  movement: EncodingMovement,
  before: { movement: EncodingMovement; def: ScoreDefModel } | null = null,
): ScoreDefModel {
  const follows = before && sameStaves(movement, before.movement);
  const sources: StaffSources = follows
    ? sourcesOf(before.def).map((s) =>
        movement.staves.some(({ n }) => n === s) ? s : null,
      )
    : movement.def.staves.map((_, i) => i + 1);
  const file: ScoreDefModel = { ...movement.def, staves: [] };
  for (const { n, staff } of movement.staves) file.staves[n - 1] = staff;
  // An empty staff's own time signature goes with the score's it stood beside.
  const own = follows
    ? withoutSources(withoutIds(before.def)).staves.map((staff) =>
        sameTime(before.def, movement.def)
          ? staff
          : { ...staff, meter: undefined },
      )
    : [];
  const def = mergedScoreDef(
    { ...DEFAULT_SCORE_DEF, staves: own },
    file,
    staffMapOf(sources),
    sources.length,
  );
  return withSources(withoutIds(def), sources);
}

/** Per staff of the encoding, the staff (1-based) of the score that takes its
    music, or null. */
function staffMapOf(sources: StaffSources): (number | null)[] {
  const count = Math.max(0, ...sources.map((s) => s ?? 0));
  return Array.from({ length: count }, (_, s) => {
    const t = sources.indexOf(s + 1);
    return t < 0 ? null : t + 1;
  });
}

/**
 * Why `sources` cannot be the sources of a movement whose definition has
 * `staffCount` staves; null when they can: one for each staff, each a staff the
 * encoding has in the movement or none, and none of them twice.
 */
export function sourcesProblem(
  sources: StaffSources | undefined,
  staffCount: number,
  movement: EncodingMovement,
): string | null {
  if (!sources)
    return "the submission does not say which staves of the encoding it uses";
  if (sources.length !== staffCount)
    return `the submission names the staves of the encoding for ${sources.length} staves, its score definition has ${staffCount}`;
  const used = sources.filter((s) => s !== null);
  const unknown = used.find((s) => !movement.staves.some(({ n }) => n === s));
  if (unknown !== undefined)
    return `the encoding has no staff ${unknown} there`;
  const twice = used.find((s, i) => used.indexOf(s) !== i);
  return twice === undefined
    ? null
    : `staff ${twice} of the encoding is used twice`;
}

/**
 * The score `score` with the notation of `placed` in the measures of `range`,
 * whose staves take their music from `sources`; its definitions and everything
 * outside the range stay. The changes of key and meter and the signs of the
 * encoding are left out, as the score's own tasks set them, and so are the
 * keys of single staves, which its changes hold.
 */
export function mergeMovement(
  score: string,
  placed: PlacedEncoding,
  range: MovementRange,
  sources: StaffSources,
): MergeResult {
  return mergeEncoding(
    score,
    placed.upload,
    { matches: placed.matches, unplaced: [], ambiguous: [], conflicts: [] },
    staffMapOf(sources),
    sources.length,
    {
      repeated: placed.repeated,
      within: range,
      defined: { redefined: new Set([range.from]) },
    },
  );
}

/** The score `score` with the notation of each of `movements` merged
    (mergeMovement). */
export const mergeMovements = (
  score: string,
  placed: PlacedEncoding,
  movements: (MovementRange & { sources: StaffSources })[],
): string =>
  movements.reduce(
    (mei, { sources, ...range }) =>
      mergeMovement(mei, placed, range, sources).mei,
    score,
  );

/** A staff of a score definition by the encoding's staff its music comes from;
    one without music by itself. */
export type StaffKey = number | StaffModel;
export const staffKeyOf = (staff: StaffModel): StaffKey =>
  staff.source ?? staff;

/** The staves that stood above and below a staff when it was removed, each
    from the nearest one on. */
export interface StaffNeighbours {
  above: StaffKey[];
  below: StaffKey[];
}

/**
 * The place (0-based) at which staff `n` of the encoding is taken back into
 * `staves`: between the staves nearest to it when it was removed (`stood`) that
 * are still there and, as far as these leave it open, below the last staff that
 * stands before it in the encoding.
 */
export function takenBackPlace(
  n: number,
  staves: StaffModel[],
  stood?: StaffNeighbours,
): number {
  const keys = staves.map(staffKeyOf);
  let inEncoding = 0;
  keys.forEach((key, i) => {
    if (typeof key === "number" && key < n) inEncoding = i + 1;
  });
  const nearest = (from: StaffKey[] = []) => {
    const key = from.find((k) => keys.includes(k));
    return key === undefined ? null : keys.indexOf(key);
  };
  const above = nearest(stood?.above);
  const below = nearest(stood?.below);
  const first = above === null ? 0 : above + 1;
  const last = below ?? keys.length;
  return first > last
    ? inEncoding
    : Math.min(Math.max(inEncoding, first), last);
}

/** The staves (0-based) whose sources stand in another order than in the
    encoding: those outside the longest run of staves that keeps it. */
export function movedStaves(sources: StaffSources): Set<number> {
  // Per staff, the longest such run that ends with it.
  const runs: number[][] = [];
  sources.forEach((source, i) => {
    let best: number[] = [];
    if (source !== null)
      for (let k = 0; k < i; k++)
        if (
          sources[k] !== null &&
          sources[k]! < source &&
          runs[k].length > best.length
        )
          best = runs[k];
    runs.push(source === null ? [] : [...best, i]);
  });
  const kept = new Set(
    runs.reduce((a, b) => (b.length > a.length ? b : a), []),
  );
  return new Set(
    sources.flatMap((source, i) => (source === null || kept.has(i) ? [] : [i])),
  );
}

/** How many of the encoding's groups in the movement `def` does not hold over
    the staves that take their music from theirs. */
export function lostGroups(
  movement: EncodingMovement,
  def: ScoreDefModel,
): number {
  const sources = sourcesOf(def);
  return movement.def.groups.filter((group) => {
    const staves = Array.from(
      { length: group.end - group.start + 1 },
      (_, k) => sources.indexOf(group.start + k) + 1,
    );
    const [start, end] = [Math.min(...staves), Math.max(...staves)];
    return !(
      start > 0 &&
      end - start === group.end - group.start &&
      def.groups.some((g) => g.start === start && g.end === end)
    );
  }).length;
}

type Clef = Pick<
  StaffModel,
  "clefShape" | "clefLine" | "clefDis" | "clefDisPlace"
>;
const clefOf = (staff: StaffModel): Clef => ({
  clefShape: staff.clefShape,
  clefLine: staff.clefLine,
  clefDis: staff.clefDis,
  clefDisPlace: staff.clefDisPlace,
});

/**
 * The clefs in force at the start of file measure `at` that are not those the
 * movement opens with, by the encoding's staff: changed in a definition since
 * then, or by a clef inside a measure.
 */
function changedClefs(
  { upload, measures, states }: PlacedEncoding,
  from: number,
  at: number,
): Map<number, Clef> {
  const clefs = new Map<number, Clef>();
  for (let m = from; m <= at; m++) {
    if (m > from)
      states[m].def.staves.forEach((staff, i) => {
        const before = states[m - 1].def.staves[i];
        const clef = clefOf(staff);
        if (before && JSON.stringify(clefOf(before)) !== JSON.stringify(clef))
          clefs.set(i + 1, clef);
      });
    if (m === at) break;
    let n = 0;
    const text = upload.slice(measures[m].start, measures[m].end);
    if (!text.includes("<clef")) continue;
    for (const tag of tagsIn(text)) {
      if (tag.kind === "end") continue;
      const attribute = (name: string) => tag.attributes?.get(name) ?? "";
      if (tag.name === "staff") n = Number(attribute("n"));
      else if (tag.name === "clef" && attribute("shape"))
        clefs.set(n, {
          clefShape: attribute("shape"),
          clefLine: Number(attribute("line")) || 2,
          clefDis: attribute("dis"),
          clefDisPlace: attribute("dis.place"),
        });
    }
  }
  return clefs;
}

/** `def` with the clefs that are in force at measure `at` of `movement` on the
    staves that take their music from the encoding. A staff keeps its key where
    the clef changes to or from percussion: the one it opens with decides. */
export function withClefsAt(
  placed: PlacedEncoding,
  movement: EncodingMovement,
  at: number,
  def: ScoreDefModel,
): ScoreDefModel {
  const slot = placed.matches[at];
  const first = placed.matches
    .slice(movement.from, at + 1)
    .find((s) => s !== null);
  if (!slot || !first) return def;
  const clefs = changedClefs(placed, first.measure, slot.measure);
  return {
    ...def,
    staves: def.staves.map((staff) => {
      const now = {
        ...staff,
        ...(staff.source ? clefs.get(staff.source) : {}),
      };
      return isPercussion(now) === isPercussion(staff)
        ? now
        : { ...now, keysig: staffKeysig(def.keysig, staff) };
    }),
  };
}

/**
 * Measure `at` (its index in the score) of `movement` alone, as a score to
 * render: with the notation the staves of `def` take from the encoding, under
 * the key and meter of `def` and the clefs in force there. A measure without a
 * file measure, and a staff without a source, is empty.
 */
export function measurePreview(
  placed: PlacedEncoding,
  movement: EncodingMovement,
  at: number,
  def: ScoreDefModel,
  headXml: string,
): string {
  const sources = sourcesOf(def);
  const slot = placed.matches[at];
  const blank = buildBlankScoreMei(
    headXml,
    withoutSources(withClefsAt(placed, movement, at, def)),
  );
  const measure = slot && placed.measures[slot.measure];
  const text = measure ? placed.upload.slice(measure.start, measure.end) : "";
  return mergeEncoding(
    blank,
    `<mei><music><body><mdiv><score><section>${text}</section></score></mdiv></body></music></mei>`,
    {
      matches: [slot && { measure: 0, part: slot.part }],
      unplaced: [],
      ambiguous: [],
      conflicts: [],
    },
    staffMapOf(sources),
    sources.length,
  ).mei;
}
