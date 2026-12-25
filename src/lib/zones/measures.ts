// The measures of the edit pages: their labels in reading order, their
// break and section flags, their repeats, endings and signs, and the names
// these take in titles and accessible labels.

import {
  readingOrderRows,
  measureLabels,
  SIGN_TEXT,
  type MeasureBox,
  type MeasureSign,
} from "../mei-facsimile.ts";
import type { EditPage, EditZone } from "./edit-pages.ts";
import type { MeasureAt } from "./segments.ts";

// The page break is derived from position (each page's first measure). A page
// break implies a system break, so on a page's first measure the system flag
// is fixed on and the button is disabled. The score's first measure always
// opens the first movement, so its movement flag is fixed on too.
export const pbAt = (z: number) => z === 0;
export const sbActive = (pages: EditPage[], p: number, z: number) =>
  pbAt(z) || pages[p].zones[z].sb;
// Pages without measures, such as a title page, may stand before it.
export const sectionLocked = (pages: EditPage[], p: number, z: number) =>
  z === 0 && pages.slice(0, p).every((pg) => !pg.zones.length);

// Whether a zone starts a movement in the emitted MEI (the very first
// measure always opens the first one).
export const startsMovement = (pages: EditPage[], p: number, z: number) =>
  sectionLocked(pages, p, z) || pages[p].zones[z].division === "mdiv";

// Every measure in reading order with what its label is computed from.
export const numbering = (pages: EditPage[]) =>
  pages.flatMap((pg, p) =>
    pg.zones.map((zone, z) => ({
      zone,
      override: zone.override,
      pickup: zone.pickup,
      movementStart: startsMovement(pages, p, z),
    })),
  );

// Recompute every label from reading order, movements, pickups and
// overrides ("10a" continues as 11).
export function renumber(pages: EditPage[]) {
  const measures = numbering(pages);
  const labels = measureLabels(measures);
  measures.forEach((m, i) => (m.zone.label = labels[i]));
}

/** The measure that starts the movement p, z lies in. */
function movementStart(pages: EditPage[], p: number, z: number): MeasureAt {
  while (!startsMovement(pages, p, z))
    if (z > 0) z--;
    else {
      do p--;
      while (!pages[p].zones.length);
      z = pages[p].zones.length - 1;
    }
  return { p, z };
}

/** Whether a section starts after the movement's first measure p, z in it. */
function sectionsFollow(pages: EditPage[], p: number, z: number): boolean {
  for (let q = p; q < pages.length; q++)
    for (let i = q === p ? z + 1 : 0; i < pages[q].zones.length; i++) {
      if (startsMovement(pages, q, i)) return false;
      if (pages[q].zones[i].division === "section") return true;
    }
  return false;
}

/** Whether a section starts at measure p, z: one set there, or the first of a
    movement in which another one follows. */
export const startsSection = (pages: EditPage[], p: number, z: number) =>
  startsMovement(pages, p, z)
    ? !!pages[p].zones[z].firstSection || sectionsFollow(pages, p, z)
    : pages[p].zones[z].division === "section";

/** Whether the section start at p, z is implied by a later one: every measure
    of a movement with sections lies in one. */
export const sectionImplied = (pages: EditPage[], p: number, z: number) =>
  startsMovement(pages, p, z) && sectionsFollow(pages, p, z);

/** Run `change`; a movement it leaves with its first section alone keeps that
    one where it has a name. */
function keepingNamed(
  pages: EditPage[],
  p: number,
  z: number,
  change: () => void,
) {
  const at = movementStart(pages, p, z);
  const start = pages[at.p].zones[at.z];
  change();
  if (start.sectionName && startsMovement(pages, at.p, at.z))
    start.firstSection = true;
  dropStale(pages);
  renumber(pages);
}

/**
 * Start a movement at measure p, z or take its start back, and renumber; false
 * when nothing changed. The first measure always starts the first movement. A
 * section that starts at the measure still does, with its name; one that a
 * later section only implied goes with the movement, unless it has a name.
 */
export function setMovement(
  pages: EditPage[],
  p: number,
  z: number,
  on: boolean,
): boolean {
  if (sectionLocked(pages, p, z) || startsMovement(pages, p, z) === on)
    return false;
  const zone = pages[p].zones[z];
  const section = on
    ? startsSection(pages, p, z)
    : !!(zone.firstSection || zone.sectionName);
  keepingNamed(pages, p, z, () => {
    zone.division = on ? "mdiv" : section ? "section" : undefined;
    zone.firstSection = (on && section) || undefined;
    if (!on && !section) zone.sectionName = undefined;
  });
  return true;
}

/**
 * Start a section at measure p, z or take its start back; false when nothing
 * changed, as for a movement's first section while another one follows.
 */
export function setSection(
  pages: EditPage[],
  p: number,
  z: number,
  on: boolean,
): boolean {
  if (startsSection(pages, p, z) === on || (!on && sectionImplied(pages, p, z)))
    return false;
  const zone = pages[p].zones[z];
  if (!on) zone.sectionName = undefined;
  keepingNamed(pages, p, z, () => {
    if (startsMovement(pages, p, z)) zone.firstSection = on || undefined;
    else zone.division = on ? "section" : undefined;
  });
  return true;
}

/**
 * Drop what does not apply to a measure's division: a movement's name and the
 * mark of its first section where no movement starts, and the first section's
 * name of a movement without sections.
 */
export function dropStale(pages: EditPage[]) {
  let start: EditZone | null = null;
  let divided = false;
  const close = () => {
    if (start && !divided && !start.firstSection) start.sectionName = undefined;
  };
  pages.forEach((pg, p) =>
    pg.zones.forEach((zone, z) => {
      if (startsMovement(pages, p, z)) {
        close();
        start = zone;
        divided = false;
      } else {
        zone.mdivName = undefined;
        zone.firstSection = undefined;
        if (zone.division === "section") divided = true;
      }
    }),
  );
  close();
}

// The first box of every reading-order row of a page but its first row,
// whose first box carries the page break.
export function rowStarts(pages: EditPage[], p: number): Set<MeasureBox> {
  const rows = readingOrderRows(pages[p].zones.map((z) => z.box));
  return new Set(rows.slice(1).map((row) => row[0]));
}

// Re-sort a page's zones into reading order (after geometry changed), set
// its system beginnings from the rows where none was set by hand, then
// renumber everything.
export function resort(pages: EditPage[], p: number) {
  const zones = pages[p].zones;
  const byBox = new Map(zones.map((z) => [z.box, z]));
  const rows = readingOrderRows(zones.map((z) => z.box));
  pages[p].zones = rows.flat().map((box) => byBox.get(box)!);
  const starts = new Set(rows.slice(1).map((row) => row[0]));
  for (const zone of pages[p].zones) {
    zone.sb = zone.sbOverride ?? starts.has(zone.box);
  }
  renumber(pages);
}

// Staff and grand-staff boxes are kept top to bottom, then left to right.
export function resortStaves(
  pages: EditPage[],
  p: number,
  layer: "staves" | "grandstaves" = "staves",
) {
  pages[p][layer].sort(
    (a, b) => a.box.uly - b.box.uly || a.box.ulx - b.box.ulx,
  );
}

export const SIGN_NAME: Record<MeasureSign, string> = {
  segno: "Segno",
  coda: "Coda",
  daCapo: SIGN_TEXT.daCapo,
  dalSegno: SIGN_TEXT.dalSegno,
  fine: SIGN_TEXT.fine,
  toCoda: SIGN_TEXT.toCoda,
};
export const SIGN_TITLE: Record<MeasureSign, string> = {
  segno: "The segno sign at the start of this measure",
  coda: "The coda sign at the start of this measure",
  daCapo: "Da capo at the end of this measure: back to the beginning",
  dalSegno: "Dal segno at the end of this measure: back to the segno",
  fine: "Fine at the end of this measure: the end of the piece after a repeat",
  toCoda: "To Coda at the end of this measure: on to the coda",
};
/** The double and final barline as the panel and the titles name them. */
export const BARLINE_NAME = {
  dbl: "Double barline",
  end: "Final barline",
} as const;

/** A barline or sign set on a measure: its name, and its icon or its text. */
export interface MeasureMark {
  name: string;
  /** Its name in Icon.svelte; absent for a sign written as text. */
  icon?:
    | "repeat-start"
    | "repeat-end"
    | "repeat-both"
    | "barline-double"
    | "barline-final"
    | "segno"
    | "coda";
  text?: string;
  /** Where in the measure it stands. */
  at: "start" | "end";
}
type MarkedZone = Pick<
  EditZone,
  "rptStart" | "rptEnd" | "rptBoth" | "barline" | "signs"
>;
const END_MARK: Record<EndBarline, MeasureMark> = {
  rptend: { name: "Repeat end", icon: "repeat-end", at: "end" },
  rptboth: { name: "Double repeat", icon: "repeat-both", at: "end" },
  dbl: { name: BARLINE_NAME.dbl, icon: "barline-double", at: "end" },
  end: { name: BARLINE_NAME.end, icon: "barline-final", at: "end" },
};
/** The repeat start and the barline at the end of a measure, where set. */
export const barlineMarks = (zone: MarkedZone): MeasureMark[] => {
  const end = endBarlineOf(zone);
  return [
    ...(zone.rptStart
      ? [{ name: "Repeat start", icon: "repeat-start", at: "start" } as const]
      : []),
    ...(end ? [END_MARK[end]] : []),
  ];
};
/** The navigation signs of a measure: segno and coda at its start, the
    instructions at its end. */
export const signMarks = (zone: MarkedZone): MeasureMark[] =>
  (zone.signs ?? []).map((sign) =>
    sign === "segno" || sign === "coda"
      ? { name: SIGN_NAME[sign], icon: sign, at: "start" }
      : { name: SIGN_NAME[sign], text: SIGN_TEXT[sign], at: "end" },
  );
// The barlines, repeats, ending and signs of a measure, for its title and the
// read-only panel.
export const markNames = (zone: EditZone) => [
  ...barlineMarks(zone).map((m) => m.name),
  ...(zone.ending ? [`Ending ${zone.ending}`] : []),
  ...signMarks(zone).map((m) => m.name),
];

/** An entry of the list of marks: an ending with its first and last measure,
    or a measure with its barlines and signs. */
export type MarkEntry =
  | { ending: string; first: MeasureAt; last: MeasureAt }
  | { ending: null; first: MeasureAt; last: MeasureAt; marks: MeasureMark[] };
/**
 * The marks of the measures `at`, which follow each other, in their order. An
 * ending over several measures is one entry, across systems and pages, before
 * its first measure's own marks.
 */
export function markEntries(pages: EditPage[], at: MeasureAt[]): MarkEntry[] {
  const entries: MarkEntry[] = [];
  let run = null as MarkEntry | null;
  for (const m of at) {
    const zone = pages[m.p].zones[m.z];
    if (!zone.ending) run = null;
    else if (run?.ending === zone.ending) run.last = m;
    else entries.push((run = { ending: zone.ending, first: m, last: m }));
    const marks = [...barlineMarks(zone), ...signMarks(zone)];
    if (marks.length) entries.push({ ending: null, first: m, last: m, marks });
  }
  return entries;
}

/** The barlines a measure's end can carry, one at a time. */
export type EndBarline = "rptend" | "rptboth" | "dbl" | "end";
/** The barline at the measure's end; null for a plain one. */
export const endBarlineOf = (
  zone: Pick<EditZone, "rptBoth" | "rptEnd" | "barline">,
): EndBarline | null =>
  zone.rptBoth
    ? "rptboth"
    : zone.rptEnd
      ? "rptend"
      : zone.barline && zone.barline !== "single"
        ? zone.barline
        : null;

/**
 * Set or take back `bar` as the barline at the measure's end, in place of any
 * other. `encoded` says that the piece has an uploaded encoding, whose barline
 * the score takes where nothing is said of it: taken back, the barline is then
 * a plain one.
 */
export function toggleEndBarline(
  zone: EditZone,
  bar: EndBarline,
  encoded: boolean,
) {
  const on = endBarlineOf(zone) !== bar;
  zone.rptEnd = on && bar === "rptend";
  zone.rptBoth = on && bar === "rptboth";
  if (on) zone.barline = bar === "dbl" || bar === "end" ? bar : undefined;
  else zone.barline = encoded ? "single" : undefined;
}

// Hover tooltip naming a measure's breaks, pickup flag and marks, if it has
// any. On the page a system start shows as a blue bracket in the label, the
// marks as mark-places.ts places them.
export const zoneTitle = (pages: EditPage[], p: number, z: number) =>
  [
    pages[p].zones[z].pickup ? "Pickup" : "",
    pbAt(z)
      ? "First measure on the page: starts a system"
      : pages[p].zones[z].sb
        ? "Starts a system"
        : "",
    ...markNames(pages[p].zones[z]),
  ]
    .filter(Boolean)
    .join(" · ");
