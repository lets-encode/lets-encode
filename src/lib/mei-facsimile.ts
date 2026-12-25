// The facsimile MEI model behind the pre-tasks. Pure functions: page geometry
// and MEI text in, MEI text and models out. No DOM, filesystem or network
// access (measure detection lives in measure-detection.ts, image handling in
// prepare-images.ts).
//
// A facsimile campaign's score.mei passes through stages, all emitted by
// buildFacsimileMei from one model:
//   A. facsimile-only  — <surface>/<graphic> per page, one labelled
//      <zone type="measure" n="…"> per measure box, one empty <mdiv>.
//      Committed at init; the measure-correction pre-task rewrites the zones.
//   B. + measures      — one <measure n="label" facs="#zone"> (holding an
//      <mRest/>) per zone.
//   C. + breaks        — a <pb/> before each page's first measure, an <sb/>
//      before each other measure flagged as a system start, one <mdiv> per
//      movement and, in a movement divided into sections, one <section> per
//      section (a zone's `division` starts either). A page break implies a
//      system break, so a page's first measure emits only the <pb/>. A <pb/>
//      @n is its page number; an <sb/> @n counts system breaks in document
//      order. Written by the measure-correction pre-task's submission.
// parseFacsimileMei reads any stage back into the model; the <meiHead> block
// is carried verbatim across rebuilds, and the <scoreDef> — staves, clefs, key
// signature, meter and instrument labels, written by the score definition task
// and defaulting to DEFAULT_SCORE_DEF — is parsed and re-emitted alongside it.
// Each <mdiv> opens with the score definition of its movement, and a change of
// key or meter inside a movement is a <scoreDef xml:id="scoredef-change-N">
// before its measure (FacsimileModel.movementDefs and defChanges).

import { addXmlIds } from "./mei-ids.ts";
import { MEI_SCHEMA_URL } from "./mei-schema.ts";
import {
  elementsNamed,
  firstElementNamed,
  type ElementAt,
  startTags,
  tagsIn,
  xmlEscape,
  tagAttribute,
  textOf,
  xmlUnescape,
} from "./mei-xml.ts";
import { pageSystems } from "./omr-layout.ts";
import { writtenKeysig } from "./transposition.ts";

/** The XML declaration, schema association and <mei> start tag of a generated score. */
const MEI_OPENING =
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<?xml-model href="${MEI_SCHEMA_URL}" type="application/xml" schematypens="http://relaxng.org/ns/structure/1.0"?>\n` +
  `<mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.1">\n`;

/** A detected measure box, in the page image's pixel space. */
export interface MeasureBox {
  ulx: number;
  uly: number;
  lrx: number;
  lry: number;
}

/** A staff box of an OMR-prepared page. */
export interface StaffBox extends MeasureBox {
  /**
   * The xml:id of the score staff (staffDef) the box shows, where the layout
   * task named the instruments; absent otherwise.
   */
  staff?: string;
  /**
   * `staff` was proposed from the box's place in its system alone: the name
   * printed in front of it was not read, and nobody confirmed it.
   */
  byPlace?: boolean;
}

/** One measure zone: its box, its measure label (@n), and its break flags. */
export interface ZoneModel {
  /**
   * The xml:ids of the measure (`measure-N`) and of its zone (`zone-P-K`),
   * kept through parse and rebuild; absent on a new measure, and for an id
   * of another form, which get unused ones (lastingIds). Their numbers are
   * not positions.
   */
  id?: string;
  zoneId?: string;
  box: MeasureBox;
  /** The measure number/label written as @n — "12", but also "10a"/"10b" for voltas. */
  label: string;
  /**
   * Whether the measure starts a new page — emitted as <pb facs="#surface-N"/>
   * at stage C (each page's first measure). A page break implies a system
   * break, so a measure with pb emits no separate <sb/>.
   */
  pb: boolean;
  /** Whether the measure starts a new system (emitted as <sb/> at stage C, unless pb already implies it). */
  sb: boolean;
  /**
   * The division the measure starts: "mdiv" opens a new movement (<mdiv>),
   * "section" a new section (<section>) within the movement at stage C. The
   * score's first measure always opens the first movement; its division is
   * ignored. Absent means none.
   */
  division?: Division;
  /** The name of the movement the measure starts (<mdiv> @label). Absent or '' is none. */
  mdivName?: string;
  /**
   * On a movement start: a section starts there too, in a movement without
   * another one. Its <section> then carries @n="1" and the name; it stays the
   * whole movement and divides nothing. In a movement divided into sections
   * the first one is implied and this is not read. Absent means false.
   */
  firstSection?: boolean;
  /**
   * The name of the section the measure starts (<section> @label); on a
   * movement start, that of the movement's first section, written only when
   * the movement is divided into sections or has `firstSection`. Absent or ''
   * is none.
   */
  sectionName?: string;
  /**
   * The score definition (key, meter or staves) changes at the measure: a
   * <scoreDef xml:id="scoredef-change-N"> before it at stage C, holding the
   * values of FacsimileModel.defChanges, empty without; with a key, it holds
   * a <staffDef n keysig> in a <staffGrp> for each staff of the movement
   * written in another key (staffKeysig). A movement start
   * implies it and does not carry it. Absent means false.
   */
  defChange?: boolean;
  /**
   * Whether the measure is a pickup (an incomplete measure that is not
   * counted), emitted as @metcon="false" on its <measure> at stage C.
   * Absent means false.
   */
  pickup?: boolean;
  /** A repeat barline at the measure's start (@left="rptstart"). Absent means false. */
  rptStart?: boolean;
  /** A repeat barline at the measure's end (@right="rptend"). Absent means false. */
  rptEnd?: boolean;
  /**
   * A double repeat barline at the measure's end (@right="rptboth"): the end
   * of one repeat and the start of the next. Takes the place of rptEnd.
   * Absent means false.
   */
  rptBoth?: boolean;
  /**
   * The barline at the measure's end where it is no repeat (@right): "dbl" a
   * double, "end" a final barline, "single" a plain one, set where an uploaded
   * encoding has another and the score does not take it over. rptEnd and
   * rptBoth take its place. Absent means that nothing is said of it.
   */
  barline?: Barline;
  /**
   * The ending (volta) the measure belongs to: "1", "2", "3". Consecutive
   * measures of one section with the same ending form one <ending>. Absent
   * means none.
   */
  ending?: string;
  /** The navigation signs the measure carries (MEASURE_SIGNS order). */
  signs?: MeasureSign[];
}

/** A barline that is no repeat, as @right names it. */
export type Barline = "dbl" | "end" | "single";

/** The level of a division: a movement (<mdiv>) or a section (<section>). */
export type Division = "mdiv" | "section";

/**
 * A navigation sign on a measure: segno, coda, D.C., D.S. and Fine are a
 * <repeatMark> with that @func; To Coda is a <dir>.
 */
export type MeasureSign =
  | "segno"
  | "coda"
  | "daCapo"
  | "dalSegno"
  | "fine"
  | "toCoda";
/** The signs in the order they are written. */
export const MEASURE_SIGNS: MeasureSign[] = [
  "segno",
  "coda",
  "daCapo",
  "dalSegno",
  "fine",
  "toCoda",
];
/** The text a sign carries; segno and coda are symbols only. */
export const SIGN_TEXT: Record<MeasureSign, string> = {
  segno: "",
  coda: "",
  daCapo: "D.C.",
  dalSegno: "D.S.",
  fine: "Fine",
  toCoda: "To Coda",
};
/**
 * The sign an element is: a `<repeatMark>` with one of the signs' @func, or
 * a `<dir>` with the text of To Coda; undefined for any other.
 */
export function signOf(element: string): MeasureSign | undefined {
  if (element.startsWith("<dir"))
    return element.replace(/<[^>]*>/g, "").trim() === SIGN_TEXT.toCoda
      ? "toCoda"
      : undefined;
  if (!element.startsWith("<repeatMark")) return undefined;
  const func = tagAttribute(element, "func");
  return MEASURE_SIGNS.find((s) => s === func);
}
/** Segno and coda stand at the measure's start, the others at its end. */
const SIGN_AT_START = new Set<MeasureSign>(["segno", "coda"]);

/** The beats of a measure in `time`; those of a sum ("3+2") added up. */
function meterBeats(time: TimeSignature): number {
  if (time.meterSym === "common") return 4;
  if (time.meterSym === "cut") return 2;
  const beats = time.meterCount
    .split("+")
    .reduce((sum, part) => sum + Number(part), 0);
  return Math.max(1, beats || 4);
}

/** The length of a measure in `time`, in whole notes. */
export const measureLength = (time: TimeSignature): number =>
  meterBeats(time) / timeUnit(time);

/** The note value of a beat in `time`: 4 for a quarter. */
export const timeUnit = (time: TimeSignature): number =>
  time.meterSym ? meterBeats(time) : Number(time.meterUnit) || 4;

/** A measure's xml:id is this prefix and a number. */
const MEASURE_ID_PREFIX = "measure-";

/** The number of an `id` that is `prefix` and a number; null for any other. */
const idNumber = (id: string, prefix: string): number | null =>
  id.startsWith(prefix) && /^\d+$/.test(id.slice(prefix.length))
    ? Number(id.slice(prefix.length))
    : null;

/**
 * An xml:id of `prefix` and a number for each of `own`: the id it has where
 * it is of that form and stands at no element before it, else a new one. New
 * ids count on from the highest number among those kept and `taken`; with
 * none of either they are the positions from 1.
 */
function lastingIds(
  own: (string | undefined)[],
  prefix: string,
  taken: Iterable<string>,
): string[] {
  const kept = new Set<string>();
  const ids = own.map((id) => {
    if (!id || kept.has(id) || idNumber(id, prefix) === null) return null;
    kept.add(id);
    return id;
  });
  let last = 0;
  for (const id of [...kept, ...taken])
    last = Math.max(last, idNumber(id, prefix) ?? 0);
  return ids.map((id) => id ?? `${prefix}${++last}`);
}

/** The xml:ids of the measures and measure zones of `mei` (buildFacsimileMei, `taken`). */
export const measureIdsIn = (mei: string): string[] =>
  ["measure", "zone"].flatMap((name) =>
    [...startTags(mei, name)].flatMap(({ tag }) => {
      const id = tagAttribute(tag, "xml:id");
      return id ? [id] : [];
    }),
  );

/** The xml:ids signsXml gives the signs it writes. */
export const BUILT_SIGN_ID = /^(?:repeatMark|dir)-\d+-\d+$/;

/**
 * A measure's signs as control events on its first staff, above it: @tstamp
 * 0 is the left barline, the meter's beats + 1 the right barline. Each has
 * an xml:id of the form BUILT_SIGN_ID matches, with the number of the
 * measure's xml:id `measureId`.
 */
function signsXml(
  signs: MeasureSign[] | undefined,
  measureId: string,
  beats: number,
): string {
  return MEASURE_SIGNS.filter((sign) => signs?.includes(sign))
    .map((sign, k) => {
      const at = SIGN_AT_START.has(sign) ? 0 : beats + 1;
      const id = `${sign === "toCoda" ? "dir" : "repeatMark"}-${measureId.slice(MEASURE_ID_PREFIX.length)}-${k + 1}`;
      const where = `staff="1" tstamp="${at}" place="above"`;
      const text = SIGN_TEXT[sign];
      if (sign === "toCoda")
        return `                  <dir xml:id="${id}" ${where}>${text}</dir>\n`;
      return text
        ? `                  <repeatMark xml:id="${id}" func="${sign}" ${where}>${text}</repeatMark>\n`
        : `                  <repeatMark xml:id="${id}" func="${sign}" ${where}/>\n`;
    })
    .join("");
}

/** One page of the facsimile model. */
export interface PageModel {
  /** Written verbatim as the graphic @target; resolved relative to the score, e.g. `img/01.jpg`. */
  image: string;
  width: number;
  height: number;
  zones: ZoneModel[];
  /**
   * Staff boxes of a piece prepared by OMR, whose staff layout corrects them
   * and whose transcription crops them. Not written to the score: they are
   * kept in `layout-corrected.json` (see omr-layout.ts).
   */
  staves?: StaffBox[];
  /**
   * Grand-staff boxes (staves one performer plays together) of a piece
   * prepared by OMR, whose staff layout corrects them. Kept like `staves`.
   */
  grandstaves?: MeasureBox[];
}

/** A time signature, with the value conventions of ScoreDefModel. */
export type TimeSignature = Pick<
  ScoreDefModel,
  "meterCount" | "meterUnit" | "meterSym"
>;

/** One staff of the score definition. */
export interface StaffModel {
  /**
   * The staffDef's xml:id, kept through parse and rebuild; absent gets a
   * generated one. Written on the first movement's score definition only.
   * A merge of a setup task (segment-submission.ts) numbers ids of
   * the generated form again by position (stableIds).
   */
  id?: string;
  /** MEI clef.shape: 'G', 'F', 'C', 'perc' (percussion) or 'TAB' (tablature). */
  clefShape: string;
  /** MEI clef.line: the staff line the clef sits on, counted from the bottom. */
  clefLine: number;
  /** MEI clef.dis: octave displacement ('8', '15'); '' emits none. */
  clefDis: string;
  /** MEI clef.dis.place: 'below' or 'above'; written with clefDis. */
  clefDisPlace: string;
  /** MEI staffDef @lines: how many lines the staff has. */
  lines: number;
  /**
   * MEI staffDef @notationtype, for tablature staves: 'tab.guitar' (modern),
   * 'tab.lute.french', 'tab.lute.italian' or 'tab.lute.german'. '' emits
   * none (common notation).
   */
  notationType: string;
  /** Instrument label, written as a <label> child; '' emits none. */
  label: string;
  /** Short label for the systems after the first, written as a <labelAbbr> child; absent or '' emits none. */
  labelAbbr?: string;
  /**
   * The players the staff carries, one <layerDef> each: its layer number and
   * name, the name as a <label> child where `printed` (drawn in front of the
   * staff), else as @label. Absent or empty emits none.
   */
  layers?: LayerModel[];
  /** MEI staffDef @visible: false where the system does not print the staff; absent is shown. */
  visible?: boolean;
  /** The staff is one instrument of its own, written as an <instrDef> child. */
  instrument?: boolean;
  /**
   * MEI staffDef @trans.diat and @trans.semi: the interval from written to
   * sounding pitch of a transposing instrument (a clarinet in B♭: -1, -2).
   * Absent or both 0 is no transposition.
   */
  transDiat?: number;
  transSemi?: number;
  /**
   * The staff's own key signature (MEI @keysig) where it differs from the
   * one its transposition gives (`staffKeysig`); absent follows it. A
   * percussion staff follows no key: absent is none.
   */
  keysig?: string;
  /** The staff's own time signature; absent, or the score's, follows the score's. */
  meter?: TimeSignature;
  /**
   * The staff (1-based) of the piece's uploaded encoding the staff's music
   * comes from, null for an empty one. The score does not record it: the
   * builder does not write it, and a parsed staff has none.
   */
  source?: number | null;
}

/** A player of a staff: its layer number (MEI layerDef @n) and name. */
export interface LayerModel {
  n: number;
  label: string;
  printed: boolean;
  /** The player is an instrument of its own, written as an <instrDef> child of the layerDef. */
  instrument?: boolean;
  /** The layer's own transposition (MEI layerDef @trans.diat, @trans.semi); absent or both 0 is none. */
  transDiat?: number;
  transSemi?: number;
}

/** Whether a staff opens with a percussion clef; it has no key signature but one
    of its own. */
export const isPercussion = (staff: StaffModel): boolean =>
  staff.clefShape === "perc";

/** Whether a staff follows the score's key: it has none of its own and is no
    percussion staff. A key a change sets for one that does not holds until it is
    set again; for one that does, until the score's next key. */
export const followsKey = (staff: StaffModel): boolean =>
  staff.keysig === undefined && !isPercussion(staff);

/** The key signature a staff is written in: its own, else for a percussion
    staff none, for any other the score's moved by its transposition. */
export function staffKeysig(scoreKeysig: string, staff: StaffModel): string {
  return (
    staff.keysig ??
    (isPercussion(staff)
      ? "0"
      : writtenKeysig(scoreKeysig, {
          diat: staff.transDiat ?? 0,
          semi: staff.transSemi ?? 0,
        }))
  );
}

/** `staves` with the keys of single staves a change set (DefChangeModel.staffKeys). */
export const withStaffKeys = (
  staves: StaffModel[],
  staffKeys: Record<number, string> = {},
): StaffModel[] =>
  staves.map((staff, i) => {
    const keysig = staffKeys[i + 1];
    return keysig === undefined ? staff : { ...staff, keysig };
  });

/** The time signature of `from` alone. */
export const timeOf = ({
  meterCount,
  meterUnit,
  meterSym,
}: TimeSignature): TimeSignature => ({ meterCount, meterUnit, meterSym });

/** Whether two time signatures are printed the same. */
export const sameTime = (a: TimeSignature, b: TimeSignature): boolean =>
  a.meterSym === b.meterSym &&
  (a.meterSym !== "" ||
    (a.meterCount === b.meterCount && a.meterUnit === b.meterUnit));

/** The time signatures in force: the score's, and those of the staves, by
    staff number from 1, that have another; absent for none. */
export type TimesInForce = TimeSignature & Pick<DefChangeModel, "staffMeters">;

/** `score` with those of `staffMeters` that are not the same. */
function timesInForce(
  score: TimeSignature,
  staffMeters: Record<number, TimeSignature>,
): TimesInForce {
  const own = Object.entries(staffMeters).filter(
    ([, time]) => !sameTime(time, score),
  );
  return {
    ...timeOf(score),
    ...(own.length ? { staffMeters: Object.fromEntries(own) } : {}),
  };
}

/** The time signature all of `times` are; null where they differ. */
export const oneTime = (times: TimeSignature[]): TimeSignature | null =>
  times.length && times.every((time) => sameTime(time, times[0]))
    ? timeOf(times[0])
    : null;

/** The time signatures `def` states: the score's, and those of single staves. */
export const statedTimes = (def: ScoreDefModel): TimesInForce =>
  timesInForce(
    def,
    Object.fromEntries(
      def.staves.flatMap(({ meter }, i) => (meter ? [[i + 1, meter]] : [])),
    ),
  );

/** The time signatures a movement opens with: those stated, one that all staves
    have being the score's. */
export const openingTimes = (def: ScoreDefModel): TimesInForce =>
  oneTime(def.staves.map(({ meter }) => meter ?? def)) ?? statedTimes(def);

/** Whether `change` states a time signature for the score. */
export const statesTime = (change: DefChangeModel): boolean =>
  !!change.meterSym ||
  change.meterCount !== undefined ||
  change.meterUnit !== undefined;

/** The time signatures in force after `change`: where it states one for the
    score, every staff without its own there has it; else each keeps the one it
    had. */
export function changedTimes(
  before: TimesInForce,
  change: DefChangeModel,
): TimesInForce {
  const beats = change.meterSym === "cut" ? "2" : "4";
  const score = change.meterSym
    ? { meterCount: beats, meterUnit: beats, meterSym: change.meterSym }
    : statesTime(change)
      ? {
          meterCount: change.meterCount ?? before.meterCount,
          meterUnit: change.meterUnit ?? before.meterUnit,
          meterSym: "",
        }
      : null;
  return timesInForce(score ?? before, {
    ...(score ? {} : before.staffMeters),
    ...change.staffMeters,
  });
}

/** The time signature each of `count` staves has among `times`, by number. */
const timesByStaff = (
  { staffMeters, ...score }: TimesInForce,
  count: number,
): Record<number, TimeSignature> =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      i + 1,
      timeOf(staffMeters?.[i + 1] ?? score),
    ]),
  );

/** Those of `after` that are not the same in `before`. */
const newTimes = (
  before: Record<number, TimeSignature>,
  after: Record<number, TimeSignature>,
): Record<number, TimeSignature> =>
  Object.fromEntries(
    Object.entries(after).filter(([n, time]) => !sameTime(time, before[+n])),
  );

/**
 * `change` with the score's time signature told from those of single ones of the
 * movement's `count` staves. It is the one all staves have after the change.
 * Where a staff keeps its time signature, it is the one that all staves with the
 * score's `before` have, else the one of before; the time signatures are then
 * written for the staves they change alone, which tells no other.
 */
export function withScoreTime(
  before: TimesInForce,
  change: DefChangeModel,
  count: number,
): DefChangeModel {
  if (!Object.keys(change.staffMeters ?? {}).length) return change;
  const had = timesByStaff(before, count);
  const has = timesByStaff(changedTimes(before, change), count);
  const changed = newTimes(had, has);
  const all = oneTime(Object.values(has));
  if (!all && statesTime(change) && Object.keys(changed).length === count)
    return change;
  const followers = Object.keys(has).filter((n) => !before.staffMeters?.[+n]);
  const score = all ?? oneTime(followers.map((n) => has[+n])) ?? before;
  const stated = !sameTime(score, before);
  if (!stated && !statesTime(change)) return change;
  const {
    staffMeters: _,
    meterCount: _count,
    meterUnit: _unit,
    meterSym: _sym,
    ...others
  } = change;
  const own = stated
    ? Object.entries(has).filter(([, time]) => !sameTime(time, score))
    : Object.entries(changed);
  const { meterCount, meterUnit, meterSym } = score;
  return {
    ...others,
    ...(!stated ? {} : meterSym ? { meterSym } : { meterCount, meterUnit }),
    ...(own.length ? { staffMeters: Object.fromEntries(own) } : {}),
  };
}

/** `staves` with the time signatures `times` as their own, and no others. */
export const withStaffTimes = (
  staves: StaffModel[],
  { staffMeters = {} }: TimesInForce,
): StaffModel[] =>
  staves.map(({ meter: _, ...staff }, i) =>
    staffMeters[i + 1] ? { ...staff, meter: staffMeters[i + 1] } : staff,
  );

/** A run of staves joined by one symbol: a brace (a piano; a pair of horns)
 * or a bracket (a section, like the strings). Staff numbers are 1-based and
 * inclusive. A group within another's staves nests inside it (staff-groups.ts). */
export interface StaffGroupModel {
  /** The staffGrp's xml:id, kept like StaffModel.id. */
  id?: string;
  start: number;
  end: number;
  /** MEI staffGrp @symbol: 'brace' or 'bracket'. */
  symbol: string;
  /** Group label, written as a <label> child; '' emits none. */
  label: string;
  /** Short group label, written as a <labelAbbr> child; absent or '' emits none. */
  labelAbbr?: string;
  /** MEI staffGrp @bar.thru: the barlines run through the group's staves. */
  barThru: boolean;
  /**
   * The staves are one instrument (a piano, a harp: one part over several
   * staves), written as an <instrDef> in the <staffGrp>; false for staves of
   * separate instruments (Horn 1, 2). The score definition editor sets it on
   * braces only; an instrument of several players on several staves is a
   * bracket of one instrument.
   */
  oneInstrument: boolean;
}

/** The initial score definition: staves with clefs, key signature and meter. */
export interface ScoreDefModel {
  staves: StaffModel[];
  /** Non-overlapping staff groups, each wrapping its staves in a <staffGrp>. */
  groups: StaffGroupModel[];
  /** MEI @keysig: '0' (no accidentals), '1s'…'7s' or '1f'…'7f'. */
  keysig: string;
  /** MEI @meter.count. Unused when meterSym is set. */
  meterCount: string;
  /** MEI @meter.unit. Unused when meterSym is set. */
  meterUnit: string;
  /** MEI @meter.sym: 'common' (C) or 'cut' (¢); '' writes the numeric meter. */
  meterSym: string;
}

/**
 * A change of key signature or meter inside a movement, with the value
 * conventions of ScoreDefModel; an absent field does not change. The key
 * '0' is written, as it cancels the key before it.
 */
export interface DefChangeModel {
  keysig?: string;
  meterCount?: string;
  meterUnit?: string;
  /** 'common' or 'cut'; when set, meterCount and meterUnit are not written. */
  meterSym?: string;
  /**
   * The key signature single staves are written in from here, by staff number
   * from 1, where it is not the one the change's key gives them (staffKeysig);
   * it holds until the next change of key. That of a staff that does not follow
   * the score's (followsKey) holds beyond that: a change of the score's key states
   * it again (settledChange).
   */
  staffKeys?: Record<number, string>;
  /**
   * The time signature single staves have from here, by staff number from 1,
   * where it is not the one they have without it (changedTimes).
   */
  staffMeters?: Record<number, TimeSignature>;
}

/** The xml:id prefix of the `<scoreDef>` that marks a change (ZoneModel.defChange). */
export const DEF_CHANGE_PREFIX = "scoredef-change-";

/** The score definition a piece carries until its setup task replaces it. */
export const DEFAULT_SCORE_DEF: ScoreDefModel = {
  staves: [
    {
      clefShape: "G",
      clefLine: 2,
      clefDis: "",
      clefDisPlace: "",
      lines: 5,
      notationType: "",
      label: "",
    },
  ],
  groups: [],
  keysig: "0",
  meterCount: "4",
  meterUnit: "4",
  meterSym: "",
};

/** A copy of DEFAULT_SCORE_DEF, safe for a caller to edit. */
const defaultScoreDef = (): ScoreDefModel => ({
  ...DEFAULT_SCORE_DEF,
  staves: DEFAULT_SCORE_DEF.staves.map((staff) => ({ ...staff })),
  groups: [],
});

/** The whole facsimile model — everything buildFacsimileMei needs. */
export interface FacsimileModel {
  /** The `<meiHead>…</meiHead>` block, carried verbatim. */
  headXml: string;
  /** The score definition; absent falls back to DEFAULT_SCORE_DEF. */
  scoreDef?: ScoreDefModel;
  /**
   * The score definitions of the movements after the first, keyed by the
   * ordinal of the movement's first measure (0-based, over the zones of all
   * pages in order). A movement without one has a copy of the definition of
   * the movement before it. An entry at a measure that starts no movement is
   * not written.
   */
  movementDefs?: Record<number, ScoreDefModel>;
  /**
   * The values of the changes of key and meter, keyed like movementDefs by
   * the ordinal of a measure with `defChange` that starts no movement. An
   * entry at another measure is not written.
   */
  defChanges?: Record<number, DefChangeModel>;
  pages: PageModel[];
}

/** One page as measure detection produces it (boxes only, no labels yet). */
export interface FacsimilePage {
  image: string;
  width: number;
  height: number;
  measures: MeasureBox[];
}

/**
 * Group measure boxes into systems (rows), top-to-bottom, each row ordered
 * left-to-right. Boxes are grouped greedily: a box joins the current row if its
 * vertical centre falls above the row's running bottom edge, else it starts a
 * new row. Unit-agnostic — works on normalized or pixel boxes.
 */
export function readingOrderRows(boxes: MeasureBox[]): MeasureBox[][] {
  const byTop = [...boxes].sort((a, b) => a.uly - b.uly);
  const rows: MeasureBox[][] = [];
  let rowBottom = -Infinity;
  for (const box of byTop) {
    const centre = (box.uly + box.lry) / 2;
    if (!rows.length || centre >= rowBottom) {
      rows.push([box]);
      rowBottom = box.lry;
    } else {
      rows[rows.length - 1].push(box);
      rowBottom = Math.max(rowBottom, box.lry);
    }
  }
  return rows.map((row) => [...row].sort((a, b) => a.ulx - b.ulx));
}

/** Sort measure boxes into reading order (readingOrderRows, flattened). */
export function sortReadingOrder(boxes: MeasureBox[]): MeasureBox[] {
  return readingOrderRows(boxes).flat();
}

/**
 * The label following `prevLabel` in the automatic numbering: its leading
 * integer plus one ("10" → "11", "10a" → "11", none/invalid → "1").
 */
export function nextLabel(prevLabel: string | undefined): string {
  const n = parseInt(prevLabel ?? "", 10);
  return String((Number.isNaN(n) ? 0 : n) + 1);
}

/**
 * The labels of a score's measures in reading order. A movement start counts
 * from 1, or is 0 when it is a pickup. A pickup inside a movement completes
 * the measure before it: the two are numbered as halves (12a, 12b), the
 * first only while its label is automatic. Other measures count on from the
 * previous label (nextLabel). A measure with an `override` takes that label.
 */
export function measureLabels(
  measures: {
    override: string | null;
    pickup: boolean;
    movementStart: boolean;
  }[],
): string[] {
  const labels: string[] = [];
  measures.forEach((m, i) => {
    const prev = labels[i - 1];
    let auto: string;
    if (m.movementStart || i === 0) auto = m.pickup ? "0" : "1";
    else if (m.pickup) {
      const base = parseInt(prev, 10) || 0;
      const before = measures[i - 1];
      if (before.override === null && !before.pickup)
        labels[i - 1] = `${base}a`;
      auto = `${base}b`;
    } else auto = nextLabel(prev);
    labels.push(m.override ?? auto);
  });
  return labels;
}

/**
 * The overrides behind `labels`, the labels of `measures`: a label that
 * differs from the one measureLabels gives its measure, with the overrides
 * before it and the measure after it (a pickup changes the label of the
 * measure before it), is an override; null where the label is automatic.
 */
export function labelOverrides(
  measures: { pickup: boolean; movementStart: boolean }[],
  labels: string[],
): (string | null)[] {
  const read = measures.map((m) => ({ ...m, override: null as string | null }));
  read.forEach((m, i) => {
    if (labels[i] !== measureLabels(read.slice(0, i + 2))[i])
      m.override = labels[i];
  });
  return read.map((m) => m.override);
}

/**
 * The initial model for freshly detected pages: labels numbered continuously
 * across pages in the given order, system flags from the row grouping. The
 * header is left empty — the caller supplies its own headXml (buildPieceHead).
 */
export function initialFacsimileModel(pages: FacsimilePage[]): FacsimileModel {
  let label: string | undefined;
  return {
    headXml: "",
    pages: pages.map((page) => {
      const rows = readingOrderRows(page.measures);
      let firstOfPage = true;
      return {
        image: page.image,
        width: page.width,
        height: page.height,
        zones: rows.flatMap((row) =>
          row.map((box, i) => {
            label = nextLabel(label);
            // The page's first measure carries the page break; other row
            // starts carry a system break. pb and sb stay independent, so a
            // page's first measure does not also default to sb.
            const zone = {
              box,
              label,
              pb: firstOfPage,
              sb: i === 0 && !firstOfPage,
            };
            firstOfPage = false;
            return zone;
          }),
        ),
      };
    }),
  };
}

/** A meter's attributes, each with a space before it. */
export const meterAttributes = (time: TimeSignature): string =>
  time.meterSym
    ? ` meter.sym="${xmlEscape(time.meterSym)}"`
    : ` meter.count="${xmlEscape(time.meterCount)}" meter.unit="${xmlEscape(time.meterUnit)}"`;

// The <scoreDef> block at its fixed indentation inside <score>: the key
// signature on the scoreDef, one staffDef per staff carrying its clef, its
// own key signature where it differs from the scoreDef's, its transposition,
// its meter and an optional <label>. The scoreDef carries the score's meter
// where a staff has another. keysig '0' means no accidentals and emits no
// attribute. Grouped staves nest in their own <staffGrp>, an inner group
// inside the outer one, with bar.thru where the barlines run through and an
// <instrDef> where a brace's staves are one instrument.
// `optimize` marks a score whose systems leave out staves (@optimize): a
// renderer hides a staff that holds only rests. `ids` holds the ids written
// so far: the staves' and groups' model ids not in it are written as xml:id
// and added to it, as a document has each id once; null writes none.
// `ownId` is the <scoreDef>'s own xml:id; absent writes none.
function buildScoreDefXml(
  scoreDef: ScoreDefModel,
  optimize = false,
  ids: Set<string> | null = null,
  ownId?: string,
): string {
  const idOf = (id: string | undefined) => {
    if (!ids || !id || ids.has(id)) return "";
    ids.add(id);
    return ` xml:id="${xmlEscape(id)}"`;
  };
  const keysig =
    scoreDef.keysig === "0" ? "" : ` keysig="${xmlEscape(scoreDef.keysig)}"`;
  const times = openingTimes(scoreDef);
  const staffDefXml = (
    staff: StaffModel,
    n: number,
    indent: string,
  ): string => {
    const dis = staff.clefDis
      ? ` clef.dis="${xmlEscape(staff.clefDis)}" clef.dis.place="${xmlEscape(staff.clefDisPlace)}"`
      : "";
    const notation = staff.notationType
      ? ` notationtype="${xmlEscape(staff.notationType)}"`
      : "";
    const trans =
      staff.transDiat || staff.transSemi
        ? ` trans.diat="${staff.transDiat ?? 0}" trans.semi="${staff.transSemi ?? 0}"`
        : "";
    const ownKey = staffKeysig(scoreDef.keysig, staff);
    // A percussion staff without @keysig has no key: its own is always written.
    const key =
      ownKey === scoreDef.keysig && !(isPercussion(staff) && ownKey !== "0")
        ? ""
        : ` keysig="${xmlEscape(ownKey)}"`;
    // A lute tablature staff carries no clef; the TAB lettering belongs to
    // the modern (guitar) kind only.
    const clef = staff.notationType.startsWith("tab.lute.")
      ? ""
      : ` clef.shape="${xmlEscape(staff.clefShape)}" clef.line="${staff.clefLine}"${dis}`;
    const visible = staff.visible === false ? ' visible="false"' : "";
    const open =
      `${indent}<staffDef${idOf(staff.id)} n="${n}" lines="${staff.lines}"${notation}${clef}${key}${trans}${visible}` +
      meterAttributes(times.staffMeters?.[n] ?? times);
    const children = [
      ...(staff.label
        ? [`${indent}   <label>${xmlEscape(staff.label)}</label>`]
        : []),
      ...(staff.labelAbbr
        ? [`${indent}   <labelAbbr>${xmlEscape(staff.labelAbbr)}</labelAbbr>`]
        : []),
      ...(staff.instrument ? [`${indent}   <instrDef/>`] : []),
      ...(staff.layers ?? []).map((layer) => {
        const layerTrans =
          layer.transDiat || layer.transSemi
            ? ` trans.diat="${layer.transDiat ?? 0}" trans.semi="${layer.transSemi ?? 0}"`
            : "";
        const inner =
          (layer.printed ? `<label>${xmlEscape(layer.label)}</label>` : "") +
          (layer.instrument ? "<instrDef/>" : "");
        const label = layer.printed ? "" : ` label="${xmlEscape(layer.label)}"`;
        const open = `${indent}   <layerDef n="${layer.n}"${label}${layerTrans}`;
        return inner ? `${open}>${inner}</layerDef>` : `${open}/>`;
      }),
    ];
    if (!children.length) return `${open}/>`;
    return `${open}>\n${children.join("\n")}\n${indent}</staffDef>`;
  };
  // Outer groups first, so each group is found before the groups inside it.
  const groups = [...scoreDef.groups].sort(
    (a, b) => a.start - b.start || b.end - a.end,
  );
  const count = scoreDef.staves.length;
  const written = new Set<StaffGroupModel>();
  const rows: string[] = [];
  const emit = (from: number, to: number, indent: string) => {
    let n = from;
    while (n <= to) {
      const group = groups.find(
        (g) => !written.has(g) && g.start === n && Math.min(g.end, count) <= to,
      );
      if (!group) {
        rows.push(staffDefXml(scoreDef.staves[n - 1], n, indent));
        n++;
        continue;
      }
      written.add(group);
      const end = Math.min(group.end, count);
      const thru = group.barThru ? ' bar.thru="true"' : "";
      rows.push(
        `${indent}<staffGrp${idOf(group.id)} symbol="${xmlEscape(group.symbol)}"${thru}>`,
      );
      if (group.label)
        rows.push(`${indent}   <label>${xmlEscape(group.label)}</label>`);
      if (group.labelAbbr)
        rows.push(
          `${indent}   <labelAbbr>${xmlEscape(group.labelAbbr)}</labelAbbr>`,
        );
      if (group.oneInstrument) rows.push(`${indent}   <instrDef/>`);
      emit(n, end, `${indent}   `);
      rows.push(`${indent}</staffGrp>`);
      n = end + 1;
    }
  };
  emit(1, count, "                     ");
  return (
    `               <scoreDef${ownId ? ` xml:id="${xmlEscape(ownId)}"` : ""}${keysig}${times.staffMeters ? meterAttributes(times) : ""}${optimize ? ' optimize="true"' : ""}>\n` +
    `                  <staffGrp>\n` +
    rows.join("\n") +
    `\n                  </staffGrp>\n` +
    `               </scoreDef>`
  );
}

// A seed measure's body: one staff per staffDef, each holding a resting
// layer — or, for `empty`, a layer with nothing in it, which renders as bare
// staff lines and leaves the measure's content to come.
function seedStaves(staffCount: number, empty = false): string {
  return Array.from(
    { length: Math.max(1, staffCount) },
    (_, i) =>
      `                  <staff n="${i + 1}">\n` +
      (empty
        ? `                     <layer n="1"/>\n`
        : `                     <layer n="1">\n` +
          `                        <mRest/>\n` +
          `                     </layer>\n`) +
      `                  </staff>\n`,
  ).join("");
}

/**
 * The margin written around each measure zone of a piece prepared by OMR, as
 * a fraction of the page's shorter side. The corrected boxes themselves stay
 * tight in `layout-corrected.json`.
 */
export const MEASURE_ZONE_MARGIN = 0.015;

/** The box grown by `margin` pixels on every side, clamped to the page. */
function grownBox(
  box: MeasureBox,
  margin: number,
  page: { width: number; height: number },
): MeasureBox {
  return {
    ulx: Math.max(0, box.ulx - margin),
    uly: Math.max(0, box.uly - margin),
    lrx: Math.min(page.width, box.lrx + margin),
    lry: Math.min(page.height, box.lry + margin),
  };
}

/**
 * Emit the model as MEI. Stage A (`{}`) contains facsimile zones only; stage C
 * (`{ withBreaks: true }`) adds measures, page/system breaks and movements.
 * `emptyMeasures` gives each measure its staves with empty layers instead of
 * rests: the piece's notation arrives later, from transcription, and nothing
 * is seeded in its place. `padZones` writes each measure zone grown by
 * MEASURE_ZONE_MARGIN; the model's boxes are the tight ones. `optimize`
 * writes @optimize on the score definitions, as staff boxes that leave out
 * staves do. `taken` are xml:ids a new measure or zone does not get, those of
 * the score the model is a change of (measureIdsIn): a measure removed there
 * and one added here stay two measures.
 * Every element carries a deterministic xml:id (surface-1, zone-1-2,
 * measure-3, staff-4, …) so rebuilds are stable and diffable; a measure and
 * its zone keep theirs (ZoneModel.id, lastingIds).
 */
export function buildFacsimileMei(
  model: FacsimileModel,
  opts: {
    withBreaks?: boolean;
    emptyMeasures?: boolean;
    padZones?: boolean;
    optimize?: boolean;
    taken?: Iterable<string>;
  } = {},
): string {
  const withBreaks = Boolean(opts.withBreaks);
  const withMeasures = withBreaks;
  const scoreDef = model.scoreDef ?? DEFAULT_SCORE_DEF;
  // Some system shows fewer staff boxes than the opening definition has
  // staves.
  const omits =
    Boolean(opts.optimize) ||
    model.pages.some(
      (page) =>
        page.staves?.length &&
        pageSystems(page).systems.some(
          (system) =>
            system.length > 0 && system.length < scoreDef.staves.length,
        ),
    );
  const surfaces: string[] = [];
  // The movements with their sections, each section with its name and lines,
  // each movement with its score definition, whether that is its own (not a
  // copy of the one before) and its seed measure body.
  type SectionPart = { name: string; lines: string[] };
  type Movement = {
    name: string;
    /** Its only section was set (ZoneModel.firstSection). */
    firstSection: boolean;
    sections: SectionPart[];
    def: ScoreDefModel;
    own: boolean;
    body: string;
  };
  const movement = (def: ScoreDefModel, own: boolean): Movement => ({
    name: "",
    firstSection: false,
    sections: [{ name: "", lines: [] }],
    def,
    own,
    body: seedStaves(def.staves.length, opts.emptyMeasures),
  });
  const movements: Movement[] = [movement(scoreDef, true)];
  const current = () => movements[movements.length - 1].sections.at(-1)!;
  const taken = [...(opts.taken ?? [])];
  const measureIds = lastingIds(
    model.pages.flatMap((page) => page.zones.map((zone) => zone.id)),
    MEASURE_ID_PREFIX,
    taken,
  );
  let measureNo = 0;
  let defChangeNo = 0;
  // System breaks are numbered within their movement; a page break's @n records
  // its page number (the surface ordinal), per the MEI guidelines for <pb>.
  let sbNo = 0;
  // The meters in force at the measure being written.
  let times = openingTimes(scoreDef);
  // The keys changes gave the movement's staves that do not follow the score's,
  // by number.
  let held = new Map<number, string>();
  // The ending the measures being written belong to, and the endings so far.
  let openEnding: string | null = null;
  let endingNo = 0;
  const closeEnding = () => {
    if (openEnding === null) return;
    current().lines.push(`               </ending>`);
    openEnding = null;
  };

  model.pages.forEach((page, pi) => {
    const p = pi + 1;
    const surfaceId = `surface-${p}`;
    const zones: string[] = [];
    const margin = opts.padZones
      ? Math.round(Math.min(page.width, page.height) * MEASURE_ZONE_MARGIN)
      : 0;
    const zoneIds = lastingIds(
      page.zones.map((zone) => zone.zoneId),
      `zone-${p}-`,
      taken,
    );

    page.zones.forEach((zone, zi) => {
      const measureId = measureIds[measureNo++];
      const zoneId = zoneIds[zi];
      const m = margin ? grownBox(zone.box, margin, page) : zone.box;
      zones.push(
        `            <zone xml:id="${zoneId}" type="measure" n="${xmlEscape(zone.label)}" ` +
          `ulx="${Math.round(m.ulx)}" uly="${Math.round(m.uly)}" ` +
          `lrx="${Math.round(m.lrx)}" lry="${Math.round(m.lry)}"/>`,
      );
      if (!withMeasures) return;
      // The measure's division; the first movement is implicit.
      const division = measureNo > 1 ? zone.division : "mdiv";
      // An ending closes before another ending, a measure of none, or a new
      // movement or section; a break at the boundary stands outside both
      // endings.
      const ending = zone.ending || null;
      if (ending !== openEnding || (division && measureNo > 1)) closeEnding();
      if (division === "mdiv") {
        // The first movement exists from the start: it also holds the page
        // breaks of pages without measure zones before the first measure.
        if (measureNo > 1) {
          // A definition that equals the one before but for its ids is a copy.
          const before = movements[movements.length - 1].def;
          const own = model.movementDefs?.[measureNo - 1];
          movements.push(
            own && sameScoreDef(own, before)
              ? movement(before, false)
              : movement(own ?? before, !!own),
          );
        }
        movements[movements.length - 1].name = zone.mdivName ?? "";
        movements[movements.length - 1].firstSection = !!zone.firstSection;
        times = openingTimes(movements[movements.length - 1].def);
        held = new Map();
        sbNo = 0;
        current().name = zone.sectionName ?? "";
      } else if (division === "section") {
        movements[movements.length - 1].sections.push({
          name: zone.sectionName ?? "",
          lines: [],
        });
      }
      const parts = current().lines;
      // A page break ties the flow to the page surface and, per the MEI
      // guidelines, implies a system break — so a measure that starts a page
      // emits only the <pb/>, never a redundant <sb/>. A page break's @n is
      // its page number; a system break's @n counts those of its movement.
      if (zone.pb) {
        parts.push(
          `               <pb xml:id="pb-${p}" n="${p}" facs="#${surfaceId}"/>`,
        );
      } else if (zone.sb) {
        parts.push(
          `               <sb xml:id="${zoneId.replace("zone", "sb")}" n="${++sbNo}"/>`,
        );
      }
      if (zone.defChange && division !== "mdiv") {
        const change = model.defChanges?.[measureNo - 1] ?? {};
        const { staves } = movements[movements.length - 1].def;
        const had = times;
        times = changedTimes(times, change);
        // A renderer draws a time signature of the score on every staff. Where one
        // keeps its own, the new ones are stated for the others alone
        // (withScoreTime).
        const changed = newTimes(
          timesByStaff(had, staves.length),
          timesByStaff(times, staves.length),
        );
        const single =
          statesTime(change) && Object.keys(changed).length < staves.length;
        const timed = statesTime(change) && !single;
        const open = `               <scoreDef xml:id="${DEF_CHANGE_PREFIX}${++defChangeNo}"${defChangeAttributes(change, timed)}`;
        // A staff written in another key than the score's (a transposing
        // instrument, a staff with a key of its own) restates its key at a
        // change of key; a renderer otherwise draws the score's key on it. A
        // key the change sets for a staff is always written. So is a meter; at
        // a change of the score's, that of every staff with another.
        const staffDefs = staves.flatMap((staff, i) => {
          const own = change.staffKeys?.[i + 1];
          if (own && !followsKey(staff)) held.set(i + 1, own);
          const key =
            own ??
            (change.keysig
              ? (held.get(i + 1) ?? staffKeysig(change.keysig, staff))
              : undefined);
          const time = single
            ? changed[i + 1]
            : (timed ? times : change).staffMeters?.[i + 1];
          // Verovio draws the score's new key on a staff whose own is '0',
          // unless that is marked as not shown.
          const unkeyed = key === "0" && (change.keysig ?? "0") !== "0";
          const attributes =
            (key === undefined ||
            (!own &&
              key === change.keysig &&
              !(isPercussion(staff) && key !== "0"))
              ? ""
              : ` keysig="${xmlEscape(key)}"${unkeyed ? ' keysig.visible="false"' : ""}`) +
            (time ? meterAttributes(time) : "");
          return attributes
            ? [`                     <staffDef n="${i + 1}"${attributes}/>`]
            : [];
        });
        parts.push(
          staffDefs.length
            ? `${open}>\n                  <staffGrp>\n${staffDefs.join("\n")}\n                  </staffGrp>\n               </scoreDef>`
            : `${open}/>`,
        );
      }
      if (ending !== null && openEnding === null) {
        parts.push(
          `               <ending xml:id="ending-${++endingNo}" n="${xmlEscape(ending)}" label="${xmlEscape(ending)}.">`,
        );
        openEnding = ending;
      }
      parts.push(
        `               <measure xml:id="${measureId}" n="${xmlEscape(zone.label)}"${zone.pickup ? ' metcon="false"' : ""}${zone.rptStart ? ' left="rptstart"' : ""}${zone.rptBoth ? ' right="rptboth"' : zone.rptEnd ? ' right="rptend"' : ""} facs="#${zoneId}"${!zone.rptBoth && !zone.rptEnd && zone.barline ? ` right="${zone.barline}"` : ""}>\n` +
          movements[movements.length - 1].body +
          signsXml(
            zone.signs,
            measureId,
            // The signs stand on the first staff.
            meterBeats(times.staffMeters?.[1] ?? times),
          ) +
          `               </measure>`,
      );
    });
    // A page without measure zones (an OMR-prepared piece: its measures come
    // from transcription later) still opens with its page break, so
    // every page has one.
    if (withMeasures && !page.zones.length) {
      current().lines.push(
        `               <pb xml:id="pb-${p}" n="${p}" facs="#${surfaceId}"/>`,
      );
    }
    if (pi === model.pages.length - 1) closeEnding();
    surfaces.push(
      `         <surface xml:id="${surfaceId}" n="${p}" ulx="0" uly="0" ` +
        `lrx="${page.width}" lry="${page.height}">\n` +
        `            <graphic xml:id="graphic-${p}" target="${xmlEscape(page.image)}" ` +
        `width="${page.width}" height="${page.height}"/>\n` +
        (zones.length ? zones.join("\n") + "\n" : "") +
        `         </surface>`,
    );
  });

  // A movement without sections holds one <section> without @n and label, one
  // with a single section that section, without an xml:id of a segment; in a
  // movement with sections every measure lies in one of them.
  const label = (name: string) => (name ? ` label="${xmlEscape(name)}"` : "");
  // The staff and group ids written so far: a movement's own definition
  // carries those of its ids not written before it, a copy none.
  const ids = new Set<string>();
  const mdivs = movements.map((movement, i) => {
    const { name, firstSection, sections, def, own } = movement;
    const single = firstSection ? ` n="1"${label(sections[0].name)}` : "";
    const sectionsXml = sections.map(
      (section, j) =>
        (sections.length === 1
          ? `               <section${single}>\n`
          : `               <section xml:id="section-${i + 1}-${j + 1}" n="${j + 1}"${label(section.name)}>\n`) +
        (section.lines.length ? section.lines.join("\n") + "\n" : "") +
        `               </section>\n`,
    );
    return (
      `         <mdiv xml:id="mdiv-${i + 1}" n="${i + 1}"${label(name)}>\n` +
      `            <score>\n` +
      buildScoreDefXml(def, omits, own ? ids : null, `scoreDef-${i + 1}`) +
      `\n` +
      sectionsXml.join("") +
      `            </score>\n` +
      `         </mdiv>`
    );
  });

  return addXmlIds(
    MEI_OPENING +
      model.headXml +
      `\n   <music>\n` +
      `      <facsimile>\n` +
      surfaces.join("\n") +
      `\n      </facsimile>\n` +
      `      <body>\n` +
      mdivs.join("\n") +
      `\n      </body>\n` +
      `   </music>\n` +
      `</mei>`,
  );
}

/** The key and meter attributes of a change's `<scoreDef>`, each with a space
    before it; the meter only where it is `timed`. */
function defChangeAttributes(change: DefChangeModel, timed: boolean): string {
  const attribute = (name: string, value: string | undefined) =>
    value ? ` ${name}="${xmlEscape(value)}"` : "";
  return (
    attribute("keysig", change.keysig) +
    (!timed
      ? ""
      : change.meterSym
        ? attribute("meter.sym", change.meterSym)
        : attribute("meter.count", change.meterCount) +
          attribute("meter.unit", change.meterUnit))
  );
}

/**
 * Emit a blank score: no facsimile and one seed measure. Every element carries
 * a deterministic xml:id so rebuilds are stable and diffable.
 */
export function buildBlankScoreMei(
  headXml: string,
  scoreDef: ScoreDefModel = DEFAULT_SCORE_DEF,
): string {
  return addXmlIds(
    MEI_OPENING +
      headXml +
      `\n   <music>\n` +
      `      <body>\n` +
      `         <mdiv xml:id="mdiv-1" n="1">\n` +
      `            <score>\n` +
      buildScoreDefXml(scoreDef, false, new Set()) +
      `\n               <section>\n` +
      `               <measure xml:id="measure-1" n="1">\n` +
      seedStaves(scoreDef.staves.length) +
      `               </measure>` +
      `\n               </section>\n` +
      `            </score>\n` +
      `         </mdiv>\n` +
      `      </body>\n` +
      `   </music>\n` +
      `</mei>`,
  );
}

// The start tag of an empty `<scoreDef>` with no attribute but its xml:id.
const EMPTY_SCORE_DEF = /^<scoreDef(?:\s+xml:id="[^"]*")?\s*\/?>$/;
/**
 * Whether a `<scoreDef>` element marks a change: its xml:id has
 * DEF_CHANGE_PREFIX, or it is empty with no attribute but its xml:id.
 */
const isChangeMarker = (el: ElementAt): boolean =>
  (tagAttribute(el.tag, "xml:id") ?? "").startsWith(DEF_CHANGE_PREFIX) ||
  (el.inner.trim() === "" && EMPTY_SCORE_DEF.test(el.tag));

/**
 * Swap every `<scoreDef>` block of an MEI document for one built from the
 * model, leaving the measures and the empty blocks that mark a change of the
 * score definition as they are, and keeping the document's @optimize. The
 * first block carries the model's ids. Used for a piece whose measures hold
 * notation a rebuild would discard.
 */
export function replaceScoreDef(mei: string, scoreDef: ScoreDefModel): string {
  const scoreDefs = [...elementsNamed(mei, "scoreDef", true)].filter(
    (el) => !isChangeMarker(el),
  );
  const optimize = scoreDefs.some((el) => /\boptimize="true"/.test(el.tag));
  let out = "";
  let last = 0;
  for (const [i, el] of scoreDefs.entries()) {
    out +=
      mei.slice(last, el.start) +
      buildScoreDefXml(scoreDef, optimize, i === 0 ? new Set() : null).trim();
    last = el.end;
  }
  return out + mei.slice(last);
}

/** A score definition without the xml:ids of its staves and groups. */
export const withoutIds = (def: ScoreDefModel): ScoreDefModel => ({
  ...def,
  staves: def.staves.map(({ id: _, ...staff }) => staff),
  groups: def.groups.map(({ id: _, ...group }) => group),
});

/** Whether two score definitions are written the same but for their ids. */
export const sameScoreDef = (a: ScoreDefModel, b: ScoreDefModel): boolean =>
  buildScoreDefXml(a) === buildScoreDefXml(b);

/** The start tag of the first `name` element in `xml`; "" if there is none. */
export function firstTag(xml: string, name: string): string {
  return firstElementNamed(xml, name, true)?.tag ?? "";
}

/** A staffDef's content without its <layerDef> elements. */
export function withoutLayerDefs(inner: string): string {
  return [...elementsNamed(inner, "layerDef", true)].reduceRight(
    (text, el) => text.slice(0, el.start) + text.slice(el.end),
    inner,
  );
}

/**
 * Parse the first `<scoreDef>` of an MEI document back into the model. Clef,
 * key signature, meter and group symbol are read from attributes or, where
 * those are absent, from `<clef>`, `<keySig>`, `<meterSig>` and `<grpSym>`
 * children. The key signature is read from the scoreDef, else from a
 * `<keySig>` of the first staffDef without a transposition; the meter (symbol,
 * or count and unit) is the one all staves have, else the scoreDef's where it
 * carries one, else the one most staffDefs carry. A staff with
 * another meter keeps it as its own (StaffModel.meter). A document without a
 * scoreDef, or one whose scoreDef has no staffDef, yields the default.
 */
export function parseScoreDef(text: string): ScoreDefModel {
  const scoreDefAt = firstElementNamed(text, "scoreDef", true);
  if (!scoreDefAt) return defaultScoreDef();
  const block = text.slice(scoreDefAt.start, scoreDefAt.end);
  const open = scoreDefAt.tag;
  // The scoreDef's own content: everything before its <staffGrp>.
  const grpAt = block.search(/<staffGrp\b/);
  const scoreOwn = grpAt < 0 ? block : block.slice(0, grpAt);
  const staffDefs = [...elementsNamed(block, "staffDef", true)];
  const untransposed =
    staffDefs.find(
      (el) =>
        !Number(tagAttribute(el.tag, "trans.diat") ?? 0) &&
        !Number(tagAttribute(el.tag, "trans.semi") ?? 0),
    ) ?? staffDefs[0];
  const scoreKeysig =
    tagAttribute(open, "keysig") ??
    tagAttribute(firstTag(scoreOwn, "keySig"), "sig") ??
    tagAttribute(
      firstTag(withoutLayerDefs(untransposed?.inner ?? ""), "keySig"),
      "sig",
    ) ??
    "0";
  const staves: StaffModel[] = [];
  for (const staffDefAt of staffDefs) {
    const tag = staffDefAt.tag;
    // The staff's own label and short label; its layers' labels sit inside
    // their <layerDef> elements.
    const layerDefs = [...elementsNamed(staffDefAt.inner, "layerDef", true)];
    const own = withoutLayerDefs(staffDefAt.inner);
    const label = firstElementNamed(own, "label")?.inner;
    const labelAbbr = firstElementNamed(own, "labelAbbr")?.inner;
    const layers = layerDefs.map((el, i): LayerModel => {
      const child = firstElementNamed(el.inner, "label")?.inner;
      const diat = Number(tagAttribute(el.tag, "trans.diat") ?? 0);
      const semi = Number(tagAttribute(el.tag, "trans.semi") ?? 0);
      return {
        n: Number(tagAttribute(el.tag, "n") ?? i + 1),
        label:
          child !== undefined
            ? textOf(child)
            : (tagAttribute(el.tag, "label") ?? ""),
        printed: child !== undefined,
        ...(/<instrDef\b/.test(el.inner) ? { instrument: true } : {}),
        ...(diat || semi ? { transDiat: diat, transSemi: semi } : {}),
      };
    });
    const instrument = /<instrDef\b/.test(own);
    // A tablature staffDef may carry no clef attributes; its shape is the
    // TAB convention, so the model stays complete.
    const notationType = tagAttribute(tag, "notationtype") ?? "";
    const tab = notationType.startsWith("tab");
    const id = tagAttribute(tag, "xml:id");
    const clef = firstTag(own, "clef");
    const staff: StaffModel = {
      ...(id ? { id } : {}),
      clefShape:
        tagAttribute(tag, "clef.shape") ??
        tagAttribute(clef, "shape") ??
        (tab ? "TAB" : "G"),
      clefLine: Number(
        tagAttribute(tag, "clef.line") ??
          tagAttribute(clef, "line") ??
          (tab ? 3 : 2),
      ),
      clefDis: tagAttribute(tag, "clef.dis") ?? tagAttribute(clef, "dis") ?? "",
      clefDisPlace:
        tagAttribute(tag, "clef.dis.place") ??
        tagAttribute(clef, "dis.place") ??
        "",
      lines: Number(tagAttribute(tag, "lines") ?? 5),
      notationType,
      label: label ? textOf(label) : "",
      ...(labelAbbr ? { labelAbbr: textOf(labelAbbr) } : {}),
      ...(layers.length ? { layers } : {}),
      ...(tagAttribute(tag, "visible") === "false" ? { visible: false } : {}),
      ...(instrument ? { instrument } : {}),
    };
    const diat = Number(tagAttribute(tag, "trans.diat") ?? 0);
    const semi = Number(tagAttribute(tag, "trans.semi") ?? 0);
    if (diat || semi) {
      staff.transDiat = diat;
      staff.transSemi = semi;
    }
    // A staffDef without a key signature has the scoreDef's, one with a
    // percussion clef none; the model keeps a key only where it differs from
    // the one the transposition gives.
    const ownKey =
      tagAttribute(tag, "keysig") ??
      tagAttribute(firstTag(own, "keySig"), "sig") ??
      (isPercussion(staff) ? "0" : scoreKeysig);
    if (ownKey !== staffKeysig(scoreKeysig, staff)) staff.keysig = ownKey;
    staves.push(staff);
  }
  if (!staves.length) return defaultScoreDef();
  // Nested <staffGrp> elements (below the root one) are the staff groups,
  // each spanning the staffDefs it wraps, outer groups before inner ones.
  const groups: StaffGroupModel[] = [];
  let staffNo = 0;
  const pending: Omit<StaffGroupModel, "end">[] = [];
  let depth = 0;
  const tokenRe = /<staffGrp\b[^>]*>|<\/staffGrp>|<staffDef\b/g;
  let token: RegExpExecArray | null;
  while ((token = tokenRe.exec(block))) {
    if (token[0] === "<staffDef") {
      staffNo++;
    } else if (token[0].startsWith("</")) {
      if (depth >= 2) {
        const group = pending.pop()!;
        if (staffNo >= group.start) groups.push({ ...group, end: staffNo });
      }
      depth--;
    } else {
      depth++;
      if (depth >= 2) {
        // A <grpSym> directly after the open tag gives the group's symbol, a
        // label after it names the group (a staff's own label sits inside
        // its staffDef instead), a <labelAbbr> after that gives its short
        // name, and an <instrDef> after those makes the staves one
        // instrument.
        const head =
          /^\s*(<grpSym\b[^>]*?(?:\/>|>[\s\S]*?<\/grpSym>))?\s*(?:<label\b[^>]*>([\s\S]*?)<\/label>)?\s*(?:<labelAbbr\b[^>]*>([\s\S]*?)<\/labelAbbr>)?\s*(<instrDef\b)?/.exec(
            block.slice(tokenRe.lastIndex),
          )!;
        const id = tagAttribute(token[0], "xml:id");
        pending.push({
          ...(id ? { id } : {}),
          start: staffNo + 1,
          symbol:
            tagAttribute(token[0], "symbol") ??
            tagAttribute(head[1] ?? "", "symbol") ??
            "bracket",
          label: head[2] ? textOf(head[2]) : "",
          ...(head[3] ? { labelAbbr: textOf(head[3]) } : {}),
          barThru: tagAttribute(token[0], "bar.thru") === "true",
          oneInstrument: !!head[4],
        });
      }
    }
  }
  groups.sort((a, b) => a.start - b.start || b.end - a.end);
  const read = staffDefs.map((el) =>
    meterRead(el.tag, withoutLayerDefs(el.inner)),
  );
  const stated = meterRead(open, scoreOwn);
  const given = read.map((own) => own ?? stated).filter((t) => t !== null);
  const time = oneTime(given) ??
    stated ??
    mostTime(given) ?? { meterCount: "4", meterUnit: "4", meterSym: "" };
  read.forEach((own, i) => {
    if (own && !sameTime(own, time)) staves[i].meter = own;
  });
  return { staves, groups, keysig: scoreKeysig, ...time };
}

/** The meter a `<scoreDef>` or `<staffDef>` carries: its attributes, else its
    `<meterSig>` in `own`; null for none. Common and cut time imply their numeric
    meter, 4/4 and 2/2, so the model stays complete; beside another symbol the
    numbers count. A beat count or unit left out is that of `before`, the meter
    in force, else 4; another symbol alone changes nothing there. */
export function meterRead(
  tag: string,
  own: string,
  before?: TimeSignature,
): TimeSignature | null {
  const sig = firstTag(own, "meterSig");
  const read = (name: string) =>
    tagAttribute(tag, `meter.${name}`) ?? tagAttribute(sig, name) ?? "";
  const [meterSym, count, unit] = [read("sym"), read("count"), read("unit")];
  if (!meterSym && !count && !unit) return null;
  const beats = meterSym === "cut" ? "2" : "4";
  const known = meterSym === "common" || meterSym === "cut";
  if (known || !(count || unit))
    return known || !before
      ? { meterCount: beats, meterUnit: beats, meterSym }
      : null;
  return {
    meterCount: count || before?.meterCount || "4",
    meterUnit: unit || before?.meterUnit || "4",
    meterSym: "",
  };
}

/** The time signature most of `times` are, of several `before` or else the
    first; null for none. */
export function mostTime(
  times: TimeSignature[],
  before?: TimeSignature,
): TimeSignature | null {
  const count = (time: TimeSignature) =>
    times.filter((t) => sameTime(t, time)).length;
  let best = before && count(before) ? before : (times[0] ?? null);
  for (const time of times) if (count(time) > count(best!)) best = time;
  return best && timeOf(best);
}

/** What stage the parsed file was at, alongside the model. */
export interface ParsedFacsimile extends FacsimileModel {
  /** Always present on a parse; the default when the document carries none. */
  scoreDef: ScoreDefModel;
  hasMeasures: boolean;
  hasBreaks: boolean;
}

/**
 * Parse a facsimile score (any stage, as emitted by buildFacsimileMei) back
 * into the model. Labels fall back to continuous
 * numbering when zones carry no @n; system flags come from the section's
 * <sb/>/<pb/> tokens where present, else from the row grouping.
 */
export function parseFacsimileMei(text: string): ParsedFacsimile {
  const headAt = firstElementNamed(text, "meiHead");
  if (!headAt) throw new Error("Not a facsimile score: no <meiHead> found.");
  // The header with the indentation in front of its start tag.
  let headStart = headAt.start;
  while (headStart > 0 && /[ \t]/.test(text[headStart - 1])) headStart--;
  const headXml = text.slice(headStart, headAt.end);

  // Which zones the body marks as system/page starts and as movement or
  // section starts, and which measures it marks as pickups (stage C), keyed
  // by zone id via each measure's facs link. A second or later <mdiv> flags
  // its first measure; the first <mdiv> is implicit. A second or later
  // <section> directly in an <mdiv>'s score flags its first measure; in an
  // <mdiv> with one such <section> an @n on it flags the movement's first
  // measure (firstSection). The score definitions that
  // start at a measure come from scoreDefinitions.
  const body = firstElementNamed(text, "body")?.inner ?? "";
  const pbZones = new Set<string>();
  const sbZones = new Set<string>();
  const divisionOf = new Map<string, Division>();
  const mdivNameOf = new Map<string, string>();
  const sectionNameOf = new Map<string, string>();
  const firstSections = new Set<string>();
  const movementDefOf = new Map<string, ScoreDefModel>();
  const defChangeOf = new Map<string, DefChangeModel>();
  for (const start of scoreDefinitions(text)) {
    if (!start.zone) continue;
    if (start.kind === "change") defChangeOf.set(start.zone, start.change);
    else if (start.measure > 0) movementDefOf.set(start.zone, start.scoreDef);
  }
  const pickupZones = new Set<string>();
  const rptStartZones = new Set<string>();
  const rptEndZones = new Set<string>();
  const rptBothZones = new Set<string>();
  const barlineOf = new Map<string, Barline>();
  const measureIdOf = new Map<string, string>();
  const endingOf = new Map<string, string>();
  const signsOf = new Map<string, MeasureSign[]>();
  // The ending being read, and the measure the control events after it belong to.
  let ending: string | null = null;
  let lastZone: string | null = null;
  let hasMeasures = false;
  let hasBreaks = false;
  let pendingPb = false;
  let pendingSb = false;
  let pendingMdiv = false;
  let seenMdiv = false;
  let pendingSection = false;
  let pendingMdivName = "";
  let pendingSectionName = "";
  // The current <mdiv>'s first <section> has an @n; the zone it starts at.
  let pendingFirst = false;
  let firstZone: string | null = null;
  // The depth of <section> elements, and the sections opened directly in the
  // current <mdiv>'s score.
  let sectionDepth = 0;
  let sectionsInMdiv = 0;
  // The body's tokens, as the pattern
  // /<(mdiv|section|pb|sb|measure|ending)\b[^>]*>|<\/(ending|section)>|<repeatMark\b[^>]*>|<dir\b[^>]*>[^<]*<\/dir>/g
  // matches them, found in linear time: a start tag ends at the next ">", and
  // a <dir> is a token, with its text, when only text stands before </dir>.
  const tokens: string[] = [];
  const opener =
    /<(?:mdiv|section|pb|sb|measure|ending|repeatMark|dir)\b|<\/(?:ending|section)>/g;
  for (let m = opener.exec(body); m; m = opener.exec(body)) {
    if (m[0] === "</ending>" || m[0] === "</section>") {
      tokens.push(m[0]);
      continue;
    }
    const tagEnd = body.indexOf(">", m.index);
    if (tagEnd < 0) break;
    opener.lastIndex = tagEnd + 1;
    if (m[0] !== "<dir") {
      tokens.push(body.slice(m.index, tagEnd + 1));
      continue;
    }
    const textEnd = body.indexOf("<", tagEnd + 1);
    if (textEnd >= 0 && body.startsWith("</dir>", textEnd)) {
      opener.lastIndex = textEnd + "</dir>".length;
      tokens.push(body.slice(m.index, opener.lastIndex));
    }
  }
  for (const token of tokens) {
    if (token.startsWith("<ending")) {
      ending = tagAttribute(token, "n") ?? null;
    } else if (token === "</ending>") {
      ending = null;
    } else if (token.startsWith("<repeatMark") || token.startsWith("<dir")) {
      const sign = signOf(token);
      if (sign && lastZone) {
        const list = signsOf.get(lastZone) ?? [];
        if (!list.includes(sign)) list.push(sign);
        signsOf.set(lastZone, list);
      }
    } else if (token.startsWith("<mdiv")) {
      if (seenMdiv) pendingMdiv = true;
      seenMdiv = true;
      // A system break behind the last measure of a movement is not the next's.
      pendingSb = false;
      pendingSection = false;
      pendingMdivName = tagAttribute(token, "label") ?? "";
      pendingSectionName = "";
      pendingFirst = false;
      firstZone = null;
      sectionsInMdiv = 0;
    } else if (token === "</section>") {
      sectionDepth = Math.max(0, sectionDepth - 1);
    } else if (token.startsWith("<section")) {
      if (token.endsWith("/>")) continue;
      if (sectionDepth++ > 0) continue;
      if (++sectionsInMdiv > 1) {
        pendingSection = true;
        if (firstZone) firstSections.delete(firstZone);
      } else pendingFirst = tagAttribute(token, "n") !== null;
      pendingSectionName = tagAttribute(token, "label") ?? "";
    } else if (token.startsWith("<pb")) {
      pendingPb = true;
      hasBreaks = true;
    } else if (token.startsWith("<sb")) {
      pendingSb = true;
    } else {
      hasMeasures = true;
      const facs = tagAttribute(token, "facs");
      if (facs?.startsWith("#")) {
        const id = facs.slice(1);
        const measureId = tagAttribute(token, "xml:id");
        if (measureId && idNumber(measureId, MEASURE_ID_PREFIX) !== null)
          measureIdOf.set(id, measureId);
        if (pendingPb) pbZones.add(id);
        if (pendingSb) sbZones.add(id);
        if (pendingMdiv) divisionOf.set(id, "mdiv");
        else if (pendingSection) divisionOf.set(id, "section");
        if (pendingMdivName) mdivNameOf.set(id, pendingMdivName);
        if (pendingSectionName) sectionNameOf.set(id, pendingSectionName);
        if (pendingFirst && sectionsInMdiv === 1) {
          firstSections.add(id);
          firstZone = id;
        }
        if (tagAttribute(token, "metcon") === "false")
          pickupZones.add(facs.slice(1));
        if (tagAttribute(token, "left") === "rptstart")
          rptStartZones.add(facs.slice(1));
        const right = tagAttribute(token, "right");
        if (right === "rptend") rptEndZones.add(facs.slice(1));
        if (right === "rptboth") rptBothZones.add(facs.slice(1));
        if (right === "dbl" || right === "end" || right === "single")
          barlineOf.set(facs.slice(1), right);
        if (ending !== null) endingOf.set(facs.slice(1), ending);
        lastZone = facs.slice(1);
      } else {
        lastZone = null;
      }
      pendingPb = false;
      pendingSb = false;
      pendingMdiv = false;
      pendingSection = false;
      pendingMdivName = "";
      pendingSectionName = "";
      pendingFirst = false;
    }
  }

  const pages: PageModel[] = [];
  let label: string | undefined;
  const scoreDef = parseScoreDef(text);
  const movementDefs: Record<number, ScoreDefModel> = {};
  const defChanges: Record<number, DefChangeModel> = {};
  // The definition of the movement being read and the ordinal of the zone.
  let inForce = scoreDef;
  let ordinal = -1;
  // A self-closing <surface/> is a complete (zone-less, graphic-less) element,
  // so the first alternative keeps it from swallowing text up to the next
  // </surface>.
  for (const surfaceAt of elementsNamed(text, "surface", true)) {
    const body = surfaceAt.inner;
    const graphic = [...startTags(body, "graphic")][0]?.tag;
    if (!graphic) continue;
    const zones: ZoneModel[] = [];
    const boxesOnly: MeasureBox[] = [];
    for (const { tag } of startTags(body, "zone")) {
      if (tagAttribute(tag, "type") !== "measure") continue;
      const box = {
        ulx: Number(tagAttribute(tag, "ulx") ?? 0),
        uly: Number(tagAttribute(tag, "uly") ?? 0),
        lrx: Number(tagAttribute(tag, "lrx") ?? 0),
        lry: Number(tagAttribute(tag, "lry") ?? 0),
      };
      label = tagAttribute(tag, "n") ?? nextLabel(label);
      const id = tagAttribute(tag, "xml:id") ?? "";
      ordinal++;
      // A movement's definition is its own where it differs from the one
      // before but for its ids.
      const own = divisionOf.get(id) === "mdiv" && movementDefOf.get(id);
      if (own && !sameScoreDef(own, inForce)) {
        movementDefs[ordinal] = own;
        inForce = own;
      }
      const change = defChangeOf.get(id);
      if (change && Object.keys(change).length) defChanges[ordinal] = change;
      zones.push({
        ...(measureIdOf.has(id) ? { id: measureIdOf.get(id) } : {}),
        ...(id ? { zoneId: id } : {}),
        box,
        label,
        pb: pbZones.has(id),
        sb: sbZones.has(id),
        ...(divisionOf.has(id) ? { division: divisionOf.get(id) } : {}),
        ...(mdivNameOf.has(id) ? { mdivName: mdivNameOf.get(id) } : {}),
        ...(firstSections.has(id) ? { firstSection: true } : {}),
        ...(sectionNameOf.has(id)
          ? { sectionName: sectionNameOf.get(id) }
          : {}),
        ...(defChangeOf.has(id) ? { defChange: true } : {}),
        pickup: pickupZones.has(id),
        ...(rptStartZones.has(id) ? { rptStart: true } : {}),
        ...(rptEndZones.has(id) ? { rptEnd: true } : {}),
        ...(rptBothZones.has(id) ? { rptBoth: true } : {}),
        ...(barlineOf.has(id) ? { barline: barlineOf.get(id) } : {}),
        ...(endingOf.has(id) ? { ending: endingOf.get(id) } : {}),
        ...(signsOf.has(id)
          ? {
              signs: MEASURE_SIGNS.filter((s) => signsOf.get(id)!.includes(s)),
            }
          : {}),
      });
      boxesOnly.push(box);
    }
    if (!hasBreaks) {
      // No breaks recorded yet — default the page break to the first measure
      // and suggest system starts for the other row starts (kept independent).
      const rowStarts = new Set(
        readingOrderRows(boxesOnly).map((row) => row[0]),
      );
      const pageFirst = boxesOnly[0];
      for (const zone of zones) {
        zone.pb = zone.box === pageFirst;
        zone.sb = rowStarts.has(zone.box) && zone.box !== pageFirst;
      }
    }
    pages.push({
      image: tagAttribute(graphic, "target") ?? "",
      width: Number(tagAttribute(graphic, "width") ?? 0),
      height: Number(tagAttribute(graphic, "height") ?? 0),
      zones,
    });
  }

  return {
    headXml,
    scoreDef,
    ...(Object.keys(movementDefs).length ? { movementDefs } : {}),
    ...(Object.keys(defChanges).length ? { defChanges } : {}),
    pages,
    hasMeasures,
    hasBreaks,
  };
}

/** A score definition that starts at a measure (scoreDefinitions). */
export type ScoreDefinitionStart = {
  /** The `<scoreDef>`'s xml:id; "" without one. */
  id: string;
  /** The ordinal of the measure it starts at, over the body's measures in document order. */
  measure: number;
  /** That measure's xml:id; "" without one. */
  measureId: string;
  /** The xml:id of the zone that measure's `@facs` names; "" without one. */
  zone: string;
} & (
  | { kind: "movement"; scoreDef: ScoreDefModel }
  | { kind: "change"; change: DefChangeModel }
);

/**
 * The score definitions that start in `mei`, in document order: per
 * `<mdiv>`, the first `<scoreDef>` in it before its first measure whose
 * xml:id lacks DEF_CHANGE_PREFIX (kind "movement", read by parseScoreDef),
 * and each `<scoreDef>` whose xml:id has DEF_CHANGE_PREFIX before a measure
 * that starts no movement (kind "change", its key and meter attributes, and
 * the keys and meters of its staves that its own do not give them). A
 * definition is listed at the measure after it; one with no measure after
 * it in its `<mdiv>` is not listed, nor is any other `<scoreDef>`. The
 * content of `<parts>` is not read.
 */
export function scoreDefinitions(mei: string): ScoreDefinitionStart[] {
  const body = firstElementNamed(mei, "body");
  if (!body) return [];
  const text = mei.slice(0, body.end);
  const elementAt = new Map(
    [...elementsNamed(text, "scoreDef", true)].map((el) => [el.start, el]),
  );
  const starts: ScoreDefinitionStart[] = [];
  let opening: { id: string; scoreDef: ScoreDefModel } | null = null;
  let change: { id: string; change: DefChangeModel } | null = null;
  // The staves of the current <mdiv>'s opening, and those of them that do not
  // follow the score's key and got one by a change, by number.
  let staves: StaffModel[] = [];
  let keyed = new Set<number>();
  // The time signatures in force in it.
  let times: TimesInForce | null = null;
  // Whether the current <mdiv> holds a measure, and an opening, so far.
  let measured = false;
  let opened = false;
  let ordinal = 0;
  let parts = 0;
  for (const tag of tagsIn(text, body.start)) {
    if (tag.name === "parts") {
      if (tag.kind === "start") parts++;
      else if (tag.kind === "end" && parts > 0) parts--;
      continue;
    }
    if (parts > 0 || tag.kind === "end") continue;
    const attribute = (name: string) => {
      const value = tag.attributes?.get(name);
      return value === undefined ? undefined : xmlUnescape(value);
    };
    if (tag.name === "mdiv") {
      measured = opened = false;
      opening = change = null;
      staves = [];
      keyed = new Set();
      times = null;
    } else if (tag.name === "scoreDef") {
      const id = attribute("xml:id") ?? "";
      if (id.startsWith(DEF_CHANGE_PREFIX)) {
        const values: DefChangeModel = {};
        for (const [field, name] of [
          ["keysig", "keysig"],
          ["meterCount", "meter.count"],
          ["meterUnit", "meter.unit"],
          ["meterSym", "meter.sym"],
        ] as const) {
          const value = attribute(name);
          if (value !== undefined) values[field] = value;
        }
        const el = elementAt.get(tag.start);
        const timed = meterRead(el?.tag ?? "", "");
        for (const def of elementsNamed(el?.inner ?? "", "staffDef", true)) {
          const n = Number(tagAttribute(def.tag, "n"));
          const key = tagAttribute(def.tag, "keysig");
          const staff = staves[n - 1];
          if (
            key !== null &&
            staff &&
            (!values.keysig ||
              keyed.has(n) ||
              key !== staffKeysig(values.keysig, staff))
          ) {
            values.staffKeys = { ...values.staffKeys, [n]: key };
            if (!followsKey(staff)) keyed.add(n);
          }
          const time = meterRead(def.tag, def.inner);
          if (time && staff && !(timed && sameTime(time, timed)))
            values.staffMeters = { ...values.staffMeters, [n]: time };
        }
        const own = times
          ? withScoreTime(times, values, staves.length)
          : values;
        times &&= changedTimes(times, own);
        change = { id, change: own };
      } else if (!measured && !opened) {
        const el = elementAt.get(tag.start);
        opening = {
          id,
          scoreDef: parseScoreDef(el ? text.slice(el.start, el.end) : ""),
        };
        opened = true;
        staves = opening.scoreDef.staves;
        times = openingTimes(opening.scoreDef);
      }
    } else if (tag.name === "measure") {
      const at = {
        measure: ordinal++,
        measureId: attribute("xml:id") ?? "",
        zone: (attribute("facs") ?? "").replace(/^#/, ""),
      };
      if (opening) starts.push({ kind: "movement", ...opening, ...at });
      else if (change && measured)
        starts.push({ kind: "change", ...change, ...at });
      measured = true;
      opening = change = null;
    }
  }
  return starts;
}

/**
 * Swap an MEI document's `<meiHead>` for another. Used on an uploaded encoding
 * once it has been converted: the converter emits its own header, which the
 * campaign replaces with the piece's, so every piece MEI describes itself and
 * its source the same way. A document with no header gets one inserted after
 * the root element's start tag.
 */
export function replaceMeiHead(mei: string, headXml: string): string {
  // A header with content first, else an empty <meiHead/>.
  const head =
    firstElementNamed(mei, "meiHead") ??
    [...elementsNamed(mei, "meiHead", true)].find(
      (el) => el.inner === "" && el.tag.endsWith("/>"),
    ) ??
    null;
  if (head)
    return mei.slice(0, head.start) + headXml.trim() + mei.slice(head.end);
  const root = /<mei\b[^>]*>/.exec(mei);
  if (!root) return mei;
  const at = root.index + root[0].length;
  return `${mei.slice(0, at)}\n${headXml}${mei.slice(at)}`;
}
