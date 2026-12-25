// Which pages of a segment of an 'omr-instruments' piece ask the encoder to
// check the draft's staves against the scan, and why: a page on which an
// instrument is first named, an instrument is written on other staves than in
// the system before it (divisi), or the recognition changes a clef at a system
// start. The piece's first system gets no reasons. Pure functions; no DOM.

import type { ParsedFacsimile } from "./mei-facsimile.ts";
import type { OmrRecord } from "./omr-record.ts";
import { staffClefToken } from "./omr-musicxml.ts";
import { pieceStaves, type PageStaves } from "./omr-timeline.ts";
import {
  openingTranscriptions,
  plannedBoxes,
  type StaffPlan,
} from "./instrument-naming.ts";

const pitched = (token: string) => /^[GFC]\d/.test(token);

/**
 * A piece's staves read through, each box placed on the score staff the
 * staff plan gives it, with the clef corrections the score definition gives:
 * a staff whose clef differs from the one its recognition opens with
 * (openingTranscriptions, both pitched) is read in the definition's clef
 * (omr-musicxml correctClef).
 */
export function namedPieceStaves(
  parsed: Pick<ParsedFacsimile, "pages" | "scoreDef">,
  record: OmrRecord,
  plan: StaffPlan,
): PageStaves[] {
  const placed = plannedBoxes(plan, parsed.pages.length);
  const { byStaff } = openingTranscriptions(plan, parsed.pages, record);
  const clefs = parsed.scoreDef.staves.flatMap((staff, i) => {
    const corrected = staffClefToken(staff);
    const r = staffClefToken(byStaff.get(plan.staves[i]?.id ?? "") ?? null);
    return r && r !== corrected && pitched(r) && pitched(corrected)
      ? [{ staff: i + 1, read: r, corrected }]
      : [];
  });
  return pieceStaves(parsed, record, placed, clefs);
}

const list = (names: string[]): string => [...new Set(names)].join(", ");

/**
 * Per page (index 0 for page 1), the reasons to check the part of it a segment
 * covers: sentences naming the instruments first named there, those on other
 * staves than before and the staves whose clef changes at a system start.
 * `parts` holds, by page number, the indices of the segment's systems on the
 * page and the staves (0-based) whose clef changes there; a page without an
 * entry has no reasons.
 */
export function pageChecks(
  pages: PageStaves[],
  plan: StaffPlan,
  parts: Map<number, { systems: number[]; clefs: number[] }>,
): string[][] {
  const byStaff = new Map(
    plan.staves.map((staff, i) => {
      const { instrument } = staff;
      const parts = staff.parts.map((p) => instrument.parts[p].name).join(", ");
      return [
        i + 1,
        {
          instrument: instrument.id,
          label: parts ? `${instrument.name} ${parts}` : instrument.name,
        },
      ];
    }),
  );
  const nameOf = new Map(
    plan.staves.map((s) => [s.instrument.id, s.instrument.name]),
  );
  // Per instrument, the staves it was last printed on, as "n,n".
  const last = new Map<string, string>();
  return pages.map((staves, p) => {
    const first: string[] = [];
    const moved: string[] = [];
    for (const [s, assigned] of staves.assigned.entries()) {
      // The piece's first system names its instruments for the first time.
      const reported =
        (p > 0 || s > 0) && Boolean(parts.get(p + 1)?.systems.includes(s));
      const shown = new Map<string, number[]>();
      for (const n of assigned) {
        const at = byStaff.get(n);
        if (at)
          shown.set(at.instrument, [...(shown.get(at.instrument) ?? []), n]);
      }
      for (const [instrument, ns] of shown) {
        const key = [...ns].sort((a, b) => a - b).join(",");
        const before = last.get(instrument);
        if (reported && before === undefined)
          first.push(nameOf.get(instrument)!);
        else if (reported && before !== key)
          moved.push(nameOf.get(instrument)!);
        last.set(instrument, key);
      }
    }
    const reasons: string[] = [];
    if (first.length) reasons.push(`First named on this page: ${list(first)}.`);
    if (moved.length)
      reasons.push(
        `On other staves than in the system before: ${list(moved)}.`,
      );
    const clefs = (parts.get(p + 1)?.clefs ?? []).flatMap(
      (k) => byStaff.get(k + 1)?.label ?? [],
    );
    if (clefs.length) reasons.push(`The clef changes on ${list(clefs)}.`);
    return reasons;
  });
}
