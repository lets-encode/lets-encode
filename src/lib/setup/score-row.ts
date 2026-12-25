// The score the score definition editor draws: one row with the opening of a
// movement and, behind it, a measure for each change of key or time signature
// and for the selected measure. A last staff of its own, the spacer, holds a
// wide key and time signature at the opening and before every measure, so each
// sign has a column wide enough to be clicked, also where no staff has one. The
// spacer is not shown; its signs are where the columns stand.

import {
  buildBlankScoreMei,
  meterAttributes,
  openingTimes,
  sameTime,
  staffKeysig,
  type ScoreDefModel,
  type StaffModel,
} from "../mei-facsimile.ts";
import { xmlEscape } from "../mei-xml.ts";
import { isTablature } from "../staff-edit.ts";
import { withoutNames } from "./score-def.ts";

/** A measure of the row. */
export interface RowColumn {
  /** The definition in force at it, with the clefs in force there. */
  def: ScoreDefModel;
  /** The `<measure>` with the music of its staves; null for rests. */
  music: string | null;
}

/** The xml:id prefix of the spacer's `<staff>` in each measure. */
export const SPACER_PREFIX = "spacer-";

// A key signature and a time signature wider than any staff's: ten accidentals
// and five digits. They differ from one measure to the next, so both are drawn at
// each.
const SPACER_KEY = 10;
const spacerDef = (n: number, column: number, clef = "") => {
  const accid = column % 2 ? "f" : "s";
  const accidentals = Array.from(
    { length: SPACER_KEY },
    (_, i) =>
      `<keyAccid pname="${"cdefgab"[i % 7]}" oct="5" accid="${accid}"/>`,
  );
  return (
    `<staffDef n="${n}" lines="5"${clef} meter.count="20000" meter.unit="${column % 2 ? 8 : 4}">` +
    `<keySig sig="mixed">${accidentals.join("")}</keySig></staffDef>`
  );
};

const clefOf = (staff: StaffModel) =>
  `${staff.clefShape}${staff.clefLine}${staff.clefDis}${staff.clefDisPlace}`;
const clefAttributes = (staff: StaffModel) =>
  ` clef.shape="${xmlEscape(staff.clefShape)}" clef.line="${staff.clefLine}"` +
  (staff.clefDis
    ? ` clef.dis="${xmlEscape(staff.clefDis)}" clef.dis.place="${xmlEscape(staff.clefDisPlace)}"`
    : "");

/** What changes for each staff from the definition `before` to `after`, as the
    `<staffDef>`s of a `<scoreDef>` between two measures. */
function changedStaffDefs(
  before: ScoreDefModel,
  after: ScoreDefModel,
): string[] {
  const [was, is] = [openingTimes(before), openingTimes(after)];
  return after.staves.flatMap((staff, i) => {
    const n = i + 1;
    const old = before.staves[i];
    const key = staffKeysig(after.keysig, staff);
    const time = is.staffMeters?.[n] ?? is;
    const attributes =
      (clefOf(staff) === clefOf(old) ? "" : clefAttributes(staff)) +
      (isTablature(staff) || key === staffKeysig(before.keysig, old)
        ? ""
        : ` keysig="${xmlEscape(key)}"`) +
      (sameTime(time, was.staffMeters?.[n] ?? was)
        ? ""
        : meterAttributes(time));
    return attributes ? [`<staffDef n="${n}"${attributes}/>`] : [];
  });
}

/** `measure` with ids of its own, `column` appended to each, and the spacer's
    staff behind its last one. */
function rowMeasure(measure: string, column: number, spacer: number): string {
  const ids = new Set(
    [...measure.matchAll(/\bxml:id="([^"]+)"/g)].map(([, id]) => id),
  );
  const own = measure.replace(/<[^>]+>/g, (tag) =>
    tag
      .replace(/(\bxml:id="[^"]+)"/g, `$1-c${column}"`)
      .replace(/(["\s])#([^"\s]+)/g, (ref, before, id) =>
        ids.has(id) ? `${before}#${id}-c${column}` : ref,
      ),
  );
  const end = own.lastIndexOf("</staff>") + "</staff>".length;
  return `${own.slice(0, end)}<staff xml:id="${SPACER_PREFIX}${column}" n="${spacer}"><layer n="1"/></staff>${own.slice(end)}`;
}

/** The first `<measure>` of a score. */
export const measureOf = (mei: string): string =>
  mei.slice(
    mei.indexOf("<measure"),
    mei.indexOf("</measure>") + "</measure>".length,
  );

/** The row of `columns` as a score to render, without the names of the staves
    and groups. The first column is the opening; all have the same staves. */
export function scoreRowMei(headXml: string, columns: RowColumn[]): string {
  const [{ def }] = columns;
  const spacer = def.staves.length + 1;
  const blank = buildBlankScoreMei(headXml, withoutNames(def));
  const defEnd = blank.lastIndexOf("</scoreDef>");
  const groupEnd = blank.lastIndexOf("</staffGrp>", defEnd);
  const measureAt = blank.indexOf("<measure", defEnd);
  const measureEnd = blank.lastIndexOf("</measure>") + "</measure>".length;
  const rests = blank.slice(measureAt, measureEnd);
  const row = columns.map(({ def, music }, i) => {
    const measure = rowMeasure(music ?? rests, i, spacer);
    if (!i) return measure;
    const changed = changedStaffDefs(columns[i - 1].def, def);
    return `<scoreDef><staffGrp>${changed.join("")}${spacerDef(spacer, i)}</staffGrp></scoreDef>${measure}`;
  });
  return (
    blank.slice(0, groupEnd) +
    spacerDef(spacer, 0, ' clef.shape="G" clef.line="2"') +
    blank.slice(groupEnd, measureAt) +
    row.join("") +
    blank.slice(measureEnd)
  );
}
