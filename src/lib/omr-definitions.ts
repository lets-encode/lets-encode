// The score definitions of a piece prepared by OMR as its transcription reads
// them: the clefs, key and meter printed where a movement starts, and the
// changes of key and meter within it. What a score definition task opens with.
// Pure functions, no DOM.

import type { ProposedMeasure } from "./encoding-proposal.ts";
import {
  definitionWithRead,
  instrumentsOf,
  staffPlan,
  type StaffPlan,
} from "./instrument-naming.ts";
import {
  type DefChangeModel,
  type ParsedFacsimile,
  type ScoreDefModel,
  type StaffModel,
} from "./mei-facsimile.ts";
import { namedPieceStaves } from "./omr-page-checks.ts";
import type { LayoutInstruments } from "./omr-layout.ts";
import { fifthsFor, keysigFor } from "./omr-musicxml.ts";
import type { OmrRecord } from "./omr-record.ts";
import { sameMeter, signaturesRead, type Meter } from "./omr-stitch.ts";
import { scoreMeasures, stavesBetween } from "./omr-timeline.ts";
import {
  appliedChange,
  changeValues,
  keyMeterOf,
  withKeyMeter,
  type KeyMeter,
} from "./setup/segment-definitions.ts";
import { transOf, transposes, unpitched } from "./staff-edit.ts";
import { concertKeysigs } from "./transposition.ts";

/** What one staff reads at a measure, by its score staff (1-based). */
type Reading = {
  staff: number;
  fifths: number | null;
  time: Meter | null;
};

/** The first of `values` more than half of `voters` staves give alike; null for
    none. */
function agreed<T>(
  values: T[],
  voters: number,
  same: (a: T, b: T) => boolean,
): T | null {
  return (
    values.find(
      (value) => values.filter((v) => same(v, value)).length * 2 > voters,
    ) ?? null
  );
}

/**
 * The score's key that more than half of the staves of `readings` print, each
 * read against its transposition; null for none. Staves that print the same key
 * in enharmonic spellings agree. It is then spelled as most of the staves that do
 * not transpose print it; where all transpose, as the most of them allow; of
 * several, as the one nearest to `inForce`. Staves with a key of their own do
 * not count.
 */
function keyRead(
  readings: Reading[],
  inForce: string,
  staves: StaffModel[],
): string | null {
  const keyed = readings.flatMap(({ staff, fifths }) => {
    const model = staves[staff - 1];
    if (!model || model.keysig !== undefined || unpitched(model)) return [];
    const plain = !transposes(model);
    return [
      {
        plain,
        keys:
          fifths === null
            ? []
            : concertKeysigs(keysigFor(fifths), transOf(model)),
      },
    ];
  });
  const alike = (a: string, b: string) =>
    (fifthsFor(a) - fifthsFor(b)) % 12 === 0;
  const key = agreed(
    keyed.flatMap(({ keys }) => keys.slice(0, 1)),
    keyed.length,
    alike,
  );
  if (key === null) return null;
  const agreeing = keyed.filter(({ keys }) => keys.some((k) => alike(k, key)));
  const plain = agreeing.filter((staff) => staff.plain);
  const spelled = (plain.length ? plain : agreeing).flatMap(({ keys }) => keys);
  const count = (k: string) => spelled.filter((s) => s === k).length;
  const distance = (k: string) => Math.abs(fifthsFor(k) - fifthsFor(inForce));
  return [...new Set(spelled)].sort(
    (a, b) => count(b) - count(a) || distance(a) - distance(b),
  )[0];
}

/**
 * The change of key and meter the staves read at a measure (`readings`) under
 * `inForce`: what more than half of them read alike and is not in force.
 */
function changeRead(
  readings: Reading[],
  inForce: KeyMeter,
  def: ScoreDefModel,
): DefChangeModel {
  const key = keyRead(readings, inForce.keysig, def.staves);
  // Staves with a meter of their own do not count.
  const timed = readings.filter(({ staff }) => !inForce.staffMeters?.[staff]);
  const time = agreed(
    timed.flatMap((r) => (r.time ? [r.time] : [])),
    timed.length,
    sameMeter,
  );
  const current: Meter = {
    beats: inForce.meterCount,
    beatType: inForce.meterUnit,
    symbol: inForce.meterSym,
  };
  const symbol =
    time?.symbol === "common" || time?.symbol === "cut" ? time.symbol : "";
  return changeValues(keyMeterOf(inForce), {
    ...keyMeterOf(inForce),
    ...(key === null ? {} : { keysig: key }),
    ...(time && !sameMeter(time, current)
      ? {
          meterCount: symbol ? (symbol === "cut" ? "2" : "4") : time.beats,
          meterUnit: symbol ? (symbol === "cut" ? "2" : "4") : time.beatType,
          meterSym: symbol,
          staffMeters: undefined,
        }
      : {}),
  });
}

/**
 * What the transcription `record` proposes for the score definitions of
 * `parsed`; no entry for a measure without a proposal. At the first measure of
 * a later movement: the staves in force before it with the clefs, key and
 * meter read there, which `readOver` puts over any other definition; a staff
 * its first system does not print keeps its clef, and a definition the score
 * holds is taken as it is. At any other measure: the change of key and meter
 * read there (changeRead). The changes the score holds are not looked at.
 */
export function transcribedDefinitions(
  parsed: ParsedFacsimile,
  record: OmrRecord,
  named: LayoutInstruments,
): ProposedMeasure[] {
  const plan: StaffPlan = staffPlan(named, parsed.pages);
  const pieces = namedPieceStaves(parsed, record, plan);
  const measures = scoreMeasures(parsed);
  // The transcription of measure `at` per score staff; null where its system
  // does not print the staff or has no transcription.
  const readAt = (at: number, staves: number): (string | null)[] => {
    const [part] = stavesBetween(parsed, pieces, measures, at, at + 1);
    const xmls: (string | null)[] = Array.from({ length: staves }, () => null);
    part?.staves.assigned[0].forEach((n, i) => {
      if (n > 0 && n <= staves)
        xmls[n - 1] ??= part.staves.transcriptions[0][i];
    });
    return xmls;
  };
  // Per measure of the score, what each transcribed staff reads at it.
  const readings = parsed.pages.flatMap((page, p) => {
    const systems: number[] = [];
    page.zones.forEach((zone, z) => {
      if (z === 0 || zone.pb || zone.sb) systems.push(0);
      systems[systems.length - 1]++;
    });
    return systems.flatMap((count, s) => {
      const staves = (pieces[p].transcriptions[s] ?? []).flatMap((xml, i) => {
        const staff = pieces[p].assigned[s][i];
        return xml && staff > 0 ? [{ staff, read: signaturesRead(xml) }] : [];
      });
      return Array.from({ length: count }, (_, m): Reading[] =>
        staves.flatMap(({ staff, read }) =>
          read[m] ? [{ staff, ...read[m] }] : [],
        ),
      );
    });
  });

  const out: ProposedMeasure[] = [];
  let scoreDef: ScoreDefModel = parsed.scoreDef;
  let inForce: KeyMeter = keyMeterOf(scoreDef);
  parsed.pages
    .flatMap((page) => page.zones)
    .forEach((zone, i) => {
      if (i === 0) return;
      if (zone.division === "mdiv") {
        const own = parsed.movementDefs?.[i];
        const xmls = readAt(i, scoreDef.staves.length);
        const readOver = (def: ScoreDefModel) =>
          definitionWithRead(def, xmls, [], instrumentsOf(plan));
        scoreDef = own ?? readOver(withKeyMeter(scoreDef, keyMeterOf(inForce)));
        inForce = keyMeterOf(scoreDef);
        out[i] = { change: {}, scoreDef, readOver };
        return;
      }
      const change = changeRead(readings[i], inForce, scoreDef);
      if (!Object.keys(change).length) return;
      inForce = appliedChange(inForce, change);
      out[i] = { change, scoreDef };
    });
  return out;
}
