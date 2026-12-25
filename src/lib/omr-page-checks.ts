// Which pages of a segment of an 'omr-instruments' piece ask the encoder to
// check the draft's staves against the scan, and why: a page on which an
// instrument is first named, an instrument is written on other staves than in
// the system before it (divisi), or the recognition changes a clef at a system
// start. The piece's first system gets no reasons. Pure functions; no DOM.

import {
  isPercussion,
  type ParsedFacsimile,
  type ScoreDefModel,
} from "./mei-facsimile.ts";
import type { OmrRecord } from "./omr-record.ts";
import { readAttributes, staffClefToken } from "./omr-musicxml.ts";
import { clefReadAt } from "./omr-stitch.ts";
import {
  correctedStaves,
  pieceStaves,
  systemRows,
  type ClefCorrection,
  type PageStaves,
} from "./omr-timeline.ts";
import { plannedBoxes, type StaffPlan } from "./instrument-naming.ts";

const pitched = (token: string) => /^[GFC]\d/.test(token);

/** A movement whose score definition is decided: the ordinal of its first
    measure and the definition. */
export type DefinedMovement = { from: number; scoreDef: ScoreDefModel };

/**
 * A piece's staves read through, each box placed on the score staff the
 * staff plan gives it, with the clef corrections the score definitions of
 * `movements` give, those of the first movements in order, by default of the
 * first alone: in each a staff whose clef differs from the one its recognition
 * has where it is first printed in the movement (both pitched) is read in the
 * definition's clef (omr-musicxml correctClef), and a percussion staff, whose
 * clef the model does not know, as one (percussionStaff).
 */
export function namedPieceStaves(
  parsed: Pick<ParsedFacsimile, "pages" | "scoreDef">,
  record: OmrRecord,
  plan: StaffPlan,
  movements: DefinedMovement[] = [{ from: 0, scoreDef: parsed.scoreDef }],
): PageStaves[] {
  const placed = plannedBoxes(plan, parsed.pages.length);
  const staves = pieceStaves(parsed, record, placed);
  const zones = parsed.pages.flatMap((page) => page.zones);
  const rows = systemRows(parsed.pages);
  // The first clef read for score staff `n` from measure `from` up to but
  // excluding `to`, and whether that is in the system `from` lies in.
  const readBetween = (n: number, from: number, to: number) => {
    for (const { page, system, start, count } of rows) {
      if (from >= start + count || to <= start) continue;
      const { assigned, transcriptions } = staves[page];
      for (const [i, xml] of (transcriptions[system] ?? []).entries()) {
        const clef =
          xml && assigned[system][i] === n
            ? clefReadAt(xml, Math.max(0, from - start))
            : null;
        if (clef) return { clef, xml: xml!, opening: start <= from };
      }
    }
    return null;
  };
  const corrections: ClefCorrection[] = [];
  // Per staff, the correction in the last movement so far that reads its clef;
  // null for none there.
  const last = new Map<number, ClefCorrection | null>();
  for (const [k, { from, scoreDef }] of movements.entries()) {
    const end = zones.findIndex((z, i) => i > from && z.division === "mdiv");
    const to = end < 0 ? zones.length : end;
    const before = movements[k - 1]?.scoreDef;
    const opening = rows.find((r) => from < r.start + r.count);
    const printed = opening && staves[opening.page].assigned[opening.system];
    for (const [i, staff] of scoreDef.staves.entries()) {
      const n = i + 1;
      const corrected = staffClefToken(staff);
      const first = readBetween(n, from, to);
      const read = first?.clef ?? "G2";
      const at = { staff: n, read, corrected, from, to };
      const earlier = last.get(n);
      if (first) last.set(n, null);
      const correct = () => {
        corrections.push(at);
        if (first) last.set(n, at);
      };
      if (!first) {
        if (isPercussion(staff)) correct();
        continue;
      }
      if (read === corrected) continue;
      // The clef of a staff that enters after the movement's first system was not
      // there to compare. Where the definition only keeps the one of the movement
      // before, the one read stands; one read in no movement before was proposed
      // as it is read. A pitched staff whose clef is not read in that system
      // counts as one that enters later: the next clef can be a real change. For
      // a percussion staff, whose clef is never read, it is enough to be printed.
      const compared = isPercussion(staff)
        ? printed?.includes(n)
        : first.opening;
      const kept =
        !compared &&
        before?.staves[i] !== undefined &&
        staffClefToken(before.staves[i]) === corrected &&
        readBetween(n, 0, from) !== null;
      // One that is read with a key signature there is a pitched staff.
      if (isPercussion(staff)) {
        if (!kept || !readAttributes(first.xml).fifths) correct();
        continue;
      }
      // A clef corrected where it was read last is the same misreading again.
      const known = earlier?.read === read && earlier.corrected === corrected;
      if ((!kept || known) && pitched(read) && pitched(corrected)) correct();
    }
  }
  return correctedStaves(parsed, staves, corrections);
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
