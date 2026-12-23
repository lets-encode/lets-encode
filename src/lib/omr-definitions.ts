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
  staffKeysig,
  type DefChangeModel,
  type ParsedFacsimile,
  type ScoreDefModel,
} from "./mei-facsimile.ts";
import { namedPieceStaves } from "./omr-page-checks.ts";
import type { LayoutInstruments } from "./omr-layout.ts";
import { fifthsFor, keysigFor } from "./omr-musicxml.ts";
import type { OmrRecord } from "./omr-record.ts";
import {
  sameMeter,
  signaturesRead,
  wrapFifths,
  type Meter,
} from "./omr-stitch.ts";
import { scoreMeasures, stavesBetween } from "./omr-timeline.ts";
import {
  appliedChange,
  changeValues,
  keyMeterOf,
  type KeyMeter,
} from "./setup/segment-definitions.ts";
import { unpitched } from "./staff-edit.ts";

/** What one staff reads at a measure, by its score staff (1-based). */
type Reading = {
  staff: number;
  fifths: number | null;
  time: Meter | null;
};

/** The value more than half of `voters` staves give alike; null for none. */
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
 * The change of key and meter the staves read at a measure (`readings`) under
 * `inForce`: what more than half of them read alike and is not in force. The
 * key goes by how far each staff's key is from the one in force on it, so
 * transposing staves count too, and staves with a key of their own do not.
 */
function changeRead(
  readings: Reading[],
  inForce: KeyMeter,
  def: ScoreDefModel,
): DefChangeModel {
  const keyed = readings.filter(({ staff }) => {
    const model = def.staves[staff - 1];
    return model && model.keysig === undefined && !unpitched(model);
  });
  const shift = agreed(
    keyed.flatMap(({ staff, fifths }) =>
      fifths === null
        ? []
        : [
            wrapFifths(
              fifths -
                fifthsFor(staffKeysig(inForce.keysig, def.staves[staff - 1])),
            ),
          ],
    ),
    keyed.length,
    (a, b) => a === b,
  );
  const time = agreed(
    readings.flatMap((r) => (r.time ? [r.time] : [])),
    readings.length,
    sameMeter,
  );
  const current: Meter = {
    beats: inForce.meterCount,
    beatType: inForce.meterUnit,
    symbol: inForce.meterSym,
  };
  const fifths = fifthsFor(inForce.keysig) + (shift ?? 0);
  const symbol =
    time?.symbol === "common" || time?.symbol === "cut" ? time.symbol : "";
  return changeValues(keyMeterOf(inForce), {
    ...keyMeterOf(inForce),
    ...(shift
      ? {
          keysig: keysigFor(
            fifths > 7 ? fifths - 12 : fifths < -7 ? fifths + 12 : fifths,
          ),
        }
      : {}),
    ...(time && !sameMeter(time, current)
      ? {
          meterCount: symbol ? (symbol === "cut" ? "2" : "4") : time.beats,
          meterUnit: symbol ? (symbol === "cut" ? "2" : "4") : time.beatType,
          meterSym: symbol,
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
        scoreDef = own ?? readOver({ ...scoreDef, ...keyMeterOf(inForce) });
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
