// The score definitions of a piece prepared by OMR as its transcription reads
// them: at every measure where the score starts a movement or marks a change
// of key or meter, the clefs, key and meter printed there. What a score
// definition task opens with. Pure functions, no DOM.

import type { ProposedMeasure } from "./encoding-proposal.ts";
import {
  definitionWithRead,
  instrumentsOf,
  staffPlan,
  type StaffPlan,
} from "./instrument-naming.ts";
import { staffKeysig } from "./mei-facsimile.ts";
import type { ParsedFacsimile, ScoreDefModel } from "./mei-facsimile.ts";
import { namedPieceStaves } from "./omr-page-checks.ts";
import type { LayoutInstruments } from "./omr-layout.ts";
import { proposeScoreDef, readAttributes } from "./omr-musicxml.ts";
import type { OmrRecord } from "./omr-record.ts";
import { scoreMeasures, stavesBetween } from "./omr-timeline.ts";
import {
  appliedChange,
  changeValues,
  keyMeterOf,
  type KeyMeter,
} from "./setup/segment-definitions.ts";

/**
 * What the transcription `record` proposes at the measures of `parsed` where a
 * score definition starts (withProposedValues); no entry for any other
 * measure. A movement keeps the staves in force before it, with the clefs,
 * key and meter read at its first measure, which `readOver` puts over any
 * other definition; a staff its first system does not
 * print keeps its clef. A change holds the key and meter that differ from
 * those in force. Definitions the score holds already are taken as they are.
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

  const out: ProposedMeasure[] = [];
  let scoreDef: ScoreDefModel = parsed.scoreDef;
  let inForce: KeyMeter = keyMeterOf(scoreDef);
  parsed.pages
    .flatMap((page) => page.zones)
    .forEach((zone, i) => {
      if (i > 0 && zone.division === "mdiv") {
        const own = parsed.movementDefs?.[i];
        const xmls = readAt(i, scoreDef.staves.length);
        const readOver = (def: ScoreDefModel) =>
          definitionWithRead(def, xmls, [], instrumentsOf(plan));
        scoreDef = own ?? readOver({ ...scoreDef, ...keyMeterOf(inForce) });
        inForce = keyMeterOf(scoreDef);
        out[i] = { change: {}, scoreDef, readOver };
      } else if (i > 0 && zone.defChange) {
        const own = parsed.defChanges?.[i];
        let change = own ?? {};
        if (!own || !Object.keys(own).length) {
          // The score's key is read from the staves written in it.
          const staves = scoreDef.staves;
          const written = readAt(i, staves.length).filter(
            (xml, k) =>
              xml &&
              staffKeysig(scoreDef.keysig, staves[k]) === scoreDef.keysig,
          );
          const read = written.map((xml) => readAttributes(xml!));
          const proposed = proposeScoreDef([], written);
          change = changeValues(inForce, {
            ...inForce,
            ...(read.some((a) => a.fifths !== null)
              ? { keysig: proposed.keysig }
              : {}),
            ...(read.some((a) => a.time)
              ? {
                  meterCount: proposed.meterCount,
                  meterUnit: proposed.meterUnit,
                  meterSym: proposed.meterSym,
                }
              : {}),
          });
        }
        inForce = appliedChange(inForce, change);
        // Without staves, no key of a single staff is proposed.
        out[i] = { change, scoreDef: { ...scoreDef, staves: [] } };
      }
    });
  return out;
}
