// A piece's recognised staves read through in order, from its score and its
// recognition record: each page's systems with the record's entry for every
// staff box, the score staff each box is placed on (the staff its named
// instrument staff id gives, or else solved system after system through the
// piece, each system placed with the clefs in force and the staves the
// system before it showed, and the volunteers' placements from the record
// kept), and the transcriptions with the recorded clef
// corrections applied. From these the clef per staff,
// the key and the meter in force at any page start are computed by stitching
// the pages before it, so a draft continues where the piece stands. Pure
// functions, no DOM.

import { staffKeysig } from "./mei-facsimile.ts";
import type {
  MeasureBox,
  ParsedFacsimile,
  ScoreDefModel,
  TimeSignature,
} from "./mei-facsimile.ts";
import { measuresCovered, pageSystems } from "./omr-layout.ts";
import {
  correctClef,
  fifthsFor,
  percussionStaff,
  staffClefToken,
  type ClefCorrectionState,
} from "./omr-musicxml.ts";
import { sameBox } from "./omr-record.ts";
import type { OmrRecord, OmrStaffEntry } from "./omr-record.ts";
import {
  appliedChange,
  keyMeterOf,
  settledChange,
  withKeyMeter,
} from "./setup/segment-definitions.ts";
import {
  measureCount,
  measureSlice,
  stitchPage,
  tiesInto,
  withLateStart,
  withMeasures,
  type PageSignatures,
  type Ties,
} from "./omr-stitch.ts";

export interface PageStaves {
  /** 1-based. */
  page: number;
  systems: MeasureBox[][];
  /** Staff boxes on no system. */
  unplaced: number;
  /** The record's entry for each box; null where the record does not describe the box. */
  entries: (OmrStaffEntry | null)[][];
  /** The score staff (1-based) each box shows; 0 for none. */
  assigned: number[][];
  /** The measure of its system (0-based) each box starts in. */
  starts: number[][];
  /** Each box's transcription with the clef corrections applied, with empty
      measures up to the one the box starts in; null for none. */
  transcriptions: (string | null)[][];
}

/** A clef correction within a movement: the score staff, the clef read at its
    start and the clef it should be. */
export interface ClefCorrection {
  staff: number;
  read: string;
  corrected: string;
  /** The ordinals of the movement's first measure and of the one after its
      last. */
  from: number;
  to: number;
}

/**
 * Every page's staves, in page order, as they are read. Each box is placed on
 * the score staff `placedBoxes` gives (per page, each staff box's index → its
 * score staff n), 0 where it has none.
 */
export function pieceStaves(
  parsed: Pick<ParsedFacsimile, "pages">,
  record: OmrRecord,
  placedBoxes: Map<number, number>[],
): PageStaves[] {
  return parsed.pages.map((pg, p) => {
    const page = p + 1;
    const staves = pg.staves ?? [];
    const recorded = record.pages.find((r) => r.n === page)?.staves ?? [];
    const { systems, measures, unplaced } = pageSystems(pg);
    const starts = systems.map((system, s) =>
      system.map((box) => measuresCovered(box, measures[s]).from),
    );
    // Each box's key (`staff-zone-P-K`, see OmrStaffEntry.zone).
    const zones = systems.map((system) =>
      system.map((box) => `staff-zone-${page}-${staves.indexOf(box) + 1}`),
    );
    const entries = systems.map((system, s) =>
      system.map((box, i) => {
        const entry = recorded.find((e) => e.zone === zones[s][i]);
        return entry && sameBox(entry.box, box) ? entry : null;
      }),
    );
    const assigned: number[][] = [];
    const transcriptions: (string | null)[][] = [];
    systems.forEach((system, s) => {
      const placed = system.map(
        (box) => placedBoxes[p]?.get(staves.indexOf(box)) ?? 0,
      );
      assigned.push(placed);
      transcriptions.push(
        entries[s].map((entry, i) => {
          const xml = entry?.musicxml ?? null;
          return xml && withLateStart(xml, starts[s][i]);
        }),
      );
    });
    return {
      page,
      systems,
      unplaced,
      entries,
      assigned,
      starts,
      transcriptions,
    };
  });
}

/** The systems of `pages` in score order, each with the ordinal of its first
    measure and its number of measures. */
export function systemRows(
  pages: ParsedFacsimile["pages"],
): { page: number; system: number; start: number; count: number }[] {
  let ordinal = 0;
  return pages.flatMap((pg, page) => {
    const rows: ReturnType<typeof systemRows> = [];
    for (const [i, zone] of pg.zones.entries()) {
      if (i === 0 || zone.pb || zone.sb)
        rows.push({ page, system: rows.length, start: ordinal, count: 0 });
      rows[rows.length - 1].count++;
      ordinal++;
    }
    return rows;
  });
}

/**
 * `staves` (pieceStaves) with the clef `corrections`, each from its movement's
 * first measure on, system after system, until a clef read as anything else than
 * the misread one; to a percussion staff throughout.
 */
export function correctedStaves(
  parsed: Pick<ParsedFacsimile, "pages">,
  staves: PageStaves[],
  corrections: ClefCorrection[],
): PageStaves[] {
  const out = staves.map((page) => ({
    ...page,
    transcriptions: page.transcriptions.map((system) => [...system]),
  }));
  const rows = systemRows(parsed.pages);
  for (const { staff, read, corrected, from, to } of corrections) {
    let state: ClefCorrectionState = "misread";
    // The clef read last, on a percussion staff.
    let clef = read;
    for (const { page, system, start, count } of rows) {
      if (from >= start + count || to <= start) continue;
      const { assigned, transcriptions } = out[page];
      transcriptions[system]?.forEach((xml, i) => {
        if (!xml || assigned[system][i] !== staff) return;
        transcriptions[system][i] = withMeasures(
          xml,
          Math.max(0, from - start),
          // One read with more measures than the system has keeps them.
          to < start + count ? to - start : Infinity,
          (measures) => {
            if (corrected === "perc") {
              const result = percussionStaff(measures, clef);
              clef = result.clef;
              return result.musicxml;
            }
            const result = correctClef(measures, read, corrected, state);
            state = result.state;
            return result.musicxml;
          },
        );
      });
    }
  }
  return out;
}

/** A page's placements for stitchPage: the 0-based part of each box, -1 for none. */
export const placementsOf = (staves: PageStaves): number[][] =>
  staves.assigned.map((system) => system.map((n) => n - 1));

/** The clef per score staff, the keys and the meters a score definition opens with. */
function scoreStart(
  scoreDef: ScoreDefModel,
): { clefs: string[] } & PageSignatures {
  const { keysig } = scoreDef;
  const timeOf = ({ meterCount, meterUnit, meterSym }: TimeSignature) => ({
    beats: meterCount,
    beatType: meterUnit,
    symbol: meterSym === "common" || meterSym === "cut" ? meterSym : "",
  });
  return {
    clefs: scoreDef.staves.map((s) => staffClefToken(s)),
    fifths: fifthsFor(keysig),
    keys: scoreDef.staves.map((staff) => fifthsFor(staffKeysig(keysig, staff))),
    time: timeOf(scoreDef),
    ...(scoreDef.staves.some(({ meter }) => meter)
      ? { times: scoreDef.staves.map(({ meter }) => timeOf(meter ?? scoreDef)) }
      : {}),
  };
}

/** What the score sets at one of its measures. */
export interface ScoreMeasure {
  /** The ordinal of the first measure of its movement. */
  movement: number;
  /** The definition its movement opens with. */
  scoreDef: ScoreDefModel;
  /** The key and meter in force: the movement's, with the changes up to the measure. */
  signatures: PageSignatures;
}

/** What the score sets at each of its measures, in score order. */
export function scoreMeasures(
  parsed: Pick<
    ParsedFacsimile,
    "scoreDef" | "movementDefs" | "defChanges" | "pages"
  >,
): ScoreMeasure[] {
  let movement = 0;
  let { scoreDef } = parsed;
  let inForce = keyMeterOf(scoreDef);
  return parsed.pages
    .flatMap((page) => page.zones)
    .map((zone, i) => {
      const change = parsed.defChanges?.[i];
      if (zone.division === "mdiv") {
        movement = i;
        scoreDef = parsed.movementDefs?.[i] ?? scoreDef;
        inForce = keyMeterOf(scoreDef);
      } else if (zone.defChange && change)
        inForce = appliedChange(
          inForce,
          settledChange(inForce, change, scoreDef.staves),
        );
      const { clefs: _, ...signatures } = scoreStart(
        withKeyMeter(scoreDef, inForce),
      );
      return { movement, scoreDef, signatures };
    });
}

/** The part of a page's staves that lies in a run of measures. */
export interface StavesPart {
  /** The page's staves, limited to the systems and measures of the run. */
  staves: PageStaves;
  /** Per system of `staves`: its index on the page, the ordinal of its first
      measure in the run, whether that measure starts the system, how many
      measures the whole system has as boxes, and per staff box as transcribed
      (0 for a staff without a transcription), and the ordinal of the measure
      each box starts in where that is not the system's first, else null. */
  systems: {
    system: number;
    from: number;
    opens: boolean;
    boxes: number;
    transcribed: number[];
    late: (number | null)[];
  }[];
  /** Per system of `staves`, the key and meter the score sets at each measure. */
  given: PageSignatures[][];
  /** Per system and staff box of `staves`, the notes tied into the run where
      it starts within the system. */
  ties: Ties[][];
}

/**
 * The staves of `pages` (pieceStaves) that show the measures with the
 * ordinals `from` up to but excluding `to`, per page that has any.
 * `measures` is what the score sets at each measure (scoreMeasures).
 */
export function stavesBetween(
  parsed: Pick<ParsedFacsimile, "pages">,
  pages: PageStaves[],
  measures: ScoreMeasure[],
  from: number,
  to: number,
): StavesPart[] {
  const rows = systemRows(parsed.pages);
  return parsed.pages.flatMap((_, p) => {
    const staves = pages[p];
    const kept = rows.flatMap(({ page, system, start, count }) => {
      const first = Math.max(from, start);
      const last = Math.min(to, start + count);
      return page === p && first < last
        ? [{ system, start, count, first, last }]
        : [];
    });
    if (!kept.length) return [];
    return [
      {
        staves: {
          ...staves,
          systems: kept.map((k) => staves.systems[k.system]),
          entries: kept.map((k) => staves.entries[k.system]),
          assigned: kept.map((k) => staves.assigned[k.system]),
          starts: kept.map((k) => staves.starts[k.system]),
          transcriptions: kept.map((k) =>
            staves.transcriptions[k.system].map((xml) =>
              measureSlice(xml, k.first - k.start, k.last - k.start),
            ),
          ),
        },
        systems: kept.map((k) => ({
          system: k.system,
          from: k.first,
          opens: k.first === k.start,
          boxes: k.count,
          transcribed: staves.transcriptions[k.system].map(measureCount),
          late: staves.starts[k.system].map((at) => (at ? k.start + at : null)),
        })),
        given: kept.map((k) =>
          measures.slice(k.first, k.last).map((m) => m.signatures),
        ),
        ties: kept.map((k) =>
          staves.transcriptions[k.system].map((xml, i) =>
            tiesInto(
              xml,
              k.first - k.start,
              measures.slice(k.start, k.first).map((m) => m.signatures),
              staves.assigned[k.system][i] - 1,
            ),
          ),
        ),
      },
    ];
  });
}

/**
 * The clef per score staff in force at the measure with the ordinal `at`: the
 * definition's of its movement, carried through the movement's measures
 * before it as the stitching reads them.
 */
export function clefsAt(
  parsed: Pick<ParsedFacsimile, "pages">,
  pages: PageStaves[],
  measures: ScoreMeasure[],
  at: number,
): string[] {
  const { movement, scoreDef } = measures[at];
  let { clefs } = scoreStart(scoreDef);
  for (const { staves, given } of stavesBetween(
    parsed,
    pages,
    measures,
    movement,
    at,
  ))
    clefs = stitchPage(
      staves.transcriptions,
      clefs,
      placementsOf(staves),
      given,
    ).clefs;
  return clefs;
}
