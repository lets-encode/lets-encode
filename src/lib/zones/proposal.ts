// The marks an uploaded encoding proposes (encoding-proposal.ts) put on the
// edit pages: in the segmentation its movements, sections and changes of key
// or time signature, in the repeats and endings a segment's barlines, repeats,
// endings and signs.

import type { ProposedMeasure } from "../encoding-proposal.ts";
import { clonePages, type EditPage, type EditZone } from "./edit-pages.ts";
import { dropStale, renumber } from "./measures.ts";
import type { SegmentScope } from "./segments.ts";

/** The marks a segmentation takes from the encoding, and those the repeats and endings take. */
const SEGMENTATION = [
  "division",
  "mdivName",
  "sectionName",
  "defChange",
] as const;
const REPEATS = [
  "rptStart",
  "rptEnd",
  "rptBoth",
  "barline",
  "ending",
  "signs",
] as const;

const zonesOf = (pages: EditPage[]): EditZone[] =>
  pages.flatMap((p) => p.zones);

/** The measures a proposal covers: all, or those of `segment`. */
const range = (count: number, segment: SegmentScope | null) => ({
  from: segment?.from ?? 0,
  to: segment?.to ?? count,
});

/** Whether `zones` carry every mark `proposed` has in the range, beside any others. */
function carries(
  zones: EditZone[],
  proposed: EditZone[],
  segment: SegmentScope | null,
): boolean {
  const { from, to } = range(zones.length, segment);
  const fields = segment ? REPEATS : SEGMENTATION;
  return proposed.slice(from, to).every((marks, i) =>
    fields.every((field) => {
      const own = zones[from + i];
      if (field === "signs")
        return (marks.signs ?? []).every((sign) => own.signs?.includes(sign));
      return !marks[field] || own[field] === marks[field];
    }),
  );
}

/**
 * A copy of `pages` with the marks of `proposal` in place of their own: the
 * divisions, names and changes of every measure, or with `segment` the
 * barlines, repeats, endings and signs of its measures. Null when the proposal
 * covers another number of measures than the pages have, or the pages carry all
 * its marks.
 */
export function withProposal(
  pages: EditPage[],
  proposal: ProposedMeasure[],
  segment: SegmentScope | null,
): EditPage[] | null {
  const next = clonePages(pages);
  const zones = zonesOf(next);
  if (zones.length !== proposal.length) return null;
  const { from, to } = range(zones.length, segment);
  for (let i = from; i < to; i++) {
    const marks = proposal[i];
    if (segment)
      Object.assign(zones[i], {
        rptStart: marks.rptStart,
        rptEnd: marks.rptEnd,
        rptBoth: marks.rptBoth,
        barline: marks.barline,
        ending: marks.ending,
        signs: marks.signs ? [...marks.signs] : undefined,
      });
    else
      Object.assign(zones[i], {
        division: marks.division,
        mdivName: marks.mdivName,
        sectionName: marks.sectionName,
        defChange: marks.defChange,
      });
  }
  if (!segment) {
    dropStale(next);
    renumber(next);
  }
  return carries(zonesOf(pages), zones, segment) ? null : next;
}

/**
 * What `proposal` holds, as a list of counts ("7 sections, 5 changes of key
 * or time signature"); '' when it holds nothing the task sets.
 */
export function proposalText(
  proposal: ProposedMeasure[],
  segment: SegmentScope | null,
): string {
  const { from, to } = range(proposal.length, segment);
  const marks = proposal.slice(from, to);
  const count = (test: (m: ProposedMeasure) => boolean) =>
    marks.filter(test).length;
  const words = (n: number, one: string, many = `${one}s`) =>
    n ? [`${n} ${n === 1 ? one : many}`] : [];
  if (segment) {
    // Neighbouring measures with the same ending are one ending.
    const endings = marks.filter(
      (m, i) => m.ending && m.ending !== marks[i - 1]?.ending,
    ).length;
    return [
      ...words(
        count((m) => !!(m.rptStart || m.rptEnd || m.rptBoth)),
        "measure with a repeat",
        "measures with a repeat",
      ),
      ...words(
        count((m) => m.barline === "dbl"),
        "double barline",
      ),
      ...words(
        count((m) => m.barline === "end"),
        "final barline",
      ),
      ...words(endings, "ending"),
      ...words(
        marks.reduce((n, m) => n + (m.signs?.length ?? 0), 0),
        "sign",
      ),
    ].join(", ");
  }
  const movements = count((m) => m.division === "mdiv");
  const starts = count((m) => m.division === "section");
  // Each movement with a section start has a first section before it.
  let divided = 0;
  let open = false;
  for (const m of marks) {
    if (m.division === "mdiv") open = false;
    if (m.division === "section" && !open) {
      open = true;
      divided++;
    }
  }
  return [
    ...words(movements && movements + 1, "movement"),
    ...words(starts + divided, "section"),
    ...words(
      count((m) => !!m.defChange),
      "change of key or time signature",
      "changes of key or time signature",
    ),
  ].join(", ");
}
