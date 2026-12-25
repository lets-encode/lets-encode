// The draft an OMR-prepared piece's encoding task starts from: the measures of
// its segment. Run when the encoding task's branch has just been created: the
// staff transcriptions are taken from the piece's recognition record
// (`omr.xml`, committed by the staff naming), with the clef corrections the
// score definition gives. On every page the segment touches, they are
// stitched into a page score, each staff on the score staff its named
// instrument gives, that starts in the clefs the measures before it leave in
// force and has the key and meter of every measure from the score, where the
// segmentation and the score definition task set them. Verovio converts it to
// MEI, which is put into the segment's measures on the page; the score is then
// committed to the task branch mei-friend opens. The staves follow the staff
// plan (staffPlan): a staff a system does not print rests where its
// instrument's parts rest and holds an mSpace where they are on other staves
// (unprintedStaves), a printed staff's layers are numbered by its parts, and a
// system opens with a `<scoreDef>` where the staves it shows or their names
// change (systemScoreDef). The note names the measures the transcription reads
// another key or meter at, and the reasons to check a page (pageChecks). A
// task whose measures already hold an encoding, a submission sent back for
// changes, gets no draft. No recognition runs here.
// Browser only: the verovio WASM module.

import type { ForgeClient } from "./forge/types.ts";
import { parseFacsimileMei } from "./mei-facsimile.ts";
import { stitchPage, type StitchChange } from "./omr-stitch.ts";
import {
  clefsAt,
  placementsOf,
  scoreMeasures,
  stavesBetween,
  type ScoreMeasure,
  type StavesPart,
} from "./omr-timeline.ts";
import { segmentRanges, segmentTitle } from "./mei-segments.ts";
import { holdsEncoding, insertPageDraft } from "./omr-draft.ts";
import { parseOmrRecord, type OmrRecord } from "./omr-record.ts";
import { correctedLayoutPath, omrRecordPath } from "./piece-files.ts";
import {
  layoutInstruments,
  layoutSource,
  withCorrectedLayout,
  withLayoutSystems,
  type LayoutSource,
} from "./omr-layout.ts";
import {
  plannedSystemIndex,
  staffPlan,
  staffStates,
  systemScoreDef,
  unprintedStaves,
  type StaffPlan,
} from "./instrument-naming.ts";
import { namedPieceStaves, pageChecks } from "./omr-page-checks.ts";
import { tidyMei } from "./mei-format.ts";
import { recordApplications, type Application } from "./mei-provenance.ts";
import { addXmlIds } from "./mei-ids.ts";
import { checkMei } from "./mei-check.ts";
import { createToolkit } from "./verovio-render.ts";
import type { VerovioToolkit } from "verovio/esm";

// The transcription is converted in a toolkit of its own, leaving the shared
// one to the score preview whose document it holds.
let converter: Promise<VerovioToolkit> | null = null;
const getConverter = (): Promise<VerovioToolkit> =>
  (converter ??= createToolkit().catch((err) => {
    converter = null;
    throw err;
  }));

export interface SegmentDraftOptions {
  forge: ForgeClient;
  /** The campaign repo and the head the branch was created at. */
  owner: string;
  repo: string;
  headSha: string;
  /** Where the task branch lives (the campaign repo or the volunteer's fork). */
  workRepo: { owner: string; repo: string };
  branch: string;
  /** The piece's score path and the segment the task covers. */
  fragment: string;
  segment: string;
  progress: (step: string) => void;
}

export interface SegmentDraftResult {
  /** What was done, for the hand-off message; names every mismatch. */
  note: string;
  /** The mismatches the note names: staves left out, empty or misplaced. */
  warnings: string[];
}

/**
 * The applications the header records for a transcription: the layout model
 * with the day it ran, where the corrected layout names it, and the staff
 * pipeline with the model it ran and the day it ran.
 */
export function transcriptionApplications(
  layout: LayoutSource | null,
  record: OmrRecord,
): Application[] {
  const { staffPipeline: pipeline, staffModel: model } = record;
  return [
    ...(layout
      ? [
          {
            name: `Musibot ${layout.model.name} ${layout.model.version}`,
            isodate: layout.detected,
            description: `Layout detection by the model ${layout.model.name} ${layout.model.version}.`,
          },
        ]
      : []),
    {
      name: `Musibot ${pipeline.name} ${pipeline.version}`,
      isodate: record.transcribed,
      description: model
        ? `Staff transcription by the pipeline ${pipeline.name} ${pipeline.version} with the model ${model.name} ${model.version}.`
        : "",
    },
  ];
}

/** The draft of a segment task (`segment-<xml:id>`). */
export async function draftSegment(
  o: SegmentDraftOptions,
): Promise<SegmentDraftResult> {
  const { forge, owner, repo, fragment, segment } = o;
  const [head, recordXml, corrected] = await Promise.all([
    forge.getRepoFile(owner, repo, fragment, o.headSha),
    forge.getRepoFile(owner, repo, omrRecordPath(fragment), o.headSha),
    forge.getRepoFile(owner, repo, correctedLayoutPath(fragment), o.headSha),
  ]);
  if (head == null) throw new Error(`Could not read ${fragment}.`);
  let score = head;
  const parsed = parseFacsimileMei(score);
  parsed.pages = withLayoutSystems(
    withCorrectedLayout(parsed.pages, corrected),
    corrected,
  );
  const ranges = segmentRanges(
    score,
    parsed.pages.reduce((n, pg) => n + pg.zones.length, 0),
  );
  if (!ranges.ok) throw new Error(ranges.message);
  const range = ranges.segments.find((s) => s.id === segment);
  if (!range) throw new Error(`${fragment} has no segment ${segment}.`);
  const subject = segmentTitle(range);
  if (holdsEncoding(score, range.from, range.to)) {
    return { note: "Continuing from the submitted encoding.", warnings: [] };
  }
  const record = parseOmrRecord(recordXml);
  if (!record) {
    return {
      note: `The piece has no recognition record (${omrRecordPath(fragment)}), so ${subject} has no draft.`,
      warnings: [],
    };
  }
  o.progress("Reading the recognition record");
  // Recorded before the pages are drafted, so the header entries get their
  // ids with the first drafted page's.
  score = recordApplications(
    score,
    transcriptionApplications(layoutSource(corrected), record),
  );
  const named = corrected ? layoutInstruments(corrected) : null;
  if (!named) throw new Error(`The staves of ${fragment} are not named.`);
  const plan = staffPlan(named, parsed.pages);
  const measures = scoreMeasures(parsed);
  // The movements up to the segment's.
  const pieces = namedPieceStaves(
    parsed,
    record,
    plan,
    measures
      .slice(0, range.from + 1)
      .flatMap(({ movement, scoreDef }, i) =>
        movement === i ? [{ from: movement, scoreDef }] : [],
      ),
  );
  const allUnprinted = unprintedStaves(plan);
  const states = staffStates(plan);
  const parts = new Map(
    stavesBetween(parsed, pieces, measures, range.from, range.to).map(
      (part) => [part.staves.page, part],
    ),
  );
  const pageNumbers = [...parts.keys()];
  // Per page, a segment's systems and the clefs its draft changes there.
  const segmentChecks = new Map<
    number,
    { systems: number[]; clefs: number[] }
  >();
  let clefs = clefsAt(parsed, pieces, measures, range.from);

  // Pages without a draft and why, the mismatches of the drafted ones, and
  // the reasons to check them, each naming its page.
  const skipped: string[] = [];
  const warnings: string[] = [];
  const checks: string[] = [];
  const of = (page: number, text: string) => `Page ${page}: ${text}`;
  const labels = parsed.pages.flatMap((pg) => pg.zones.map((z) => z.label));
  // Per measure in score order, the index of its planned system, or of the
  // next one where its own is not planned.
  const systemsOfMeasures = parsed.pages.flatMap((pg, p) => {
    let system = -1;
    return pg.zones.map((zone, i) => {
      if (i === 0 || zone.pb || zone.sb) system++;
      const own = system;
      return plan.systems.findIndex(
        (at) => at.page > p || (at.page === p && at.system >= own),
      );
    });
  });
  const systemOf = (ordinal: number) => systemsOfMeasures[ordinal];
  let drafted = 0;
  let filled = 0;
  for (const page of pageNumbers) {
    if (!parsed.pages[page - 1].staves?.length) {
      skipped.push(`Page ${page} has no staff boxes, so it has no draft.`);
      continue;
    }
    const part = parts.get(page)!;
    const { staves } = part;
    const flat = staves.systems.flat();
    if (!flat.length) {
      skipped.push(
        `Page ${page}: no staff box lies on a system of measure boxes, so it has no draft.`,
      );
      continue;
    }
    const unrecorded = staves.entries.flat().filter((e) => !e).length;
    const failed = staves.entries.flat().filter((e) => e && !e.musicxml).length;

    o.progress(`Assembling page ${page} of ${pageNumbers.length}`);
    const printed = staves.systems.map(
      (_, s) => new Set(staves.assigned[s].filter((n) => n > 0)),
    );
    const left = staves.assigned.flat().filter((n) => n === 0).length;
    // Per system of the page, from the staff plan solved through the piece:
    // how the staves it does not print are written, the parts each printed
    // staff carries, and the <scoreDef> it opens with.
    const planned = staves.systems.map((_, s) =>
      plannedSystemIndex(plan, page - 1, part.systems[s].system),
    );
    const unprinted = planned.map((g) => allUnprinted[g] ?? new Map());
    const layerParts = planned.map(
      (g) =>
        new Map(
          g < 0
            ? []
            : [...plan.systems[g].boxes.values()].flatMap((at) =>
                plan.staves[at.n - 1].instrument.parts.length
                  ? [[at.n, at.parts] as const]
                  : [],
              ),
        ),
    );
    const systemScoreDefs = planned.map((g, s) =>
      g >= 0
        ? partScoreDef(plan, states, g, part.systems[s], measures, systemOf)
        : "",
    );
    const stitched = stitchPage(
      staves.transcriptions,
      clefs,
      placementsOf(staves),
      part.given,
      part.ties,
    );
    clefs = stitched.clefs;
    segmentChecks.set(page, {
      systems: part.systems.map((s) => s.system),
      clefs: stitched.changes.flatMap((c) => c.part ?? []),
    });
    const tk = await getConverter();
    let draft: ReturnType<typeof insertPageDraft>;
    try {
      if (!tk.loadData(stitched.musicxml))
        throw new Error("Verovio could not read the transcription.");
      draft = insertPageDraft(
        score,
        page,
        tk.getMEI({}),
        stitched.measuresPerSystem,
        printed,
        stitched.openingClefs,
        unprinted,
        layerParts,
        systemScoreDefs,
        {
          id: range.id,
          staffCount: measures[range.from].scoreDef.staves.length,
        },
      );
    } catch (e) {
      warnings.push(
        `Page ${page} could not be drafted and stays empty: ${(e as Error).message}`,
      );
      continue;
    }
    // The page prefix keeps the new ids of one page apart from another's, the
    // segment prefix those of two segments that share a page.
    score = addXmlIds(draft.mei, `${range.id}-p${page}-`);
    drafted++;
    filled += draft.filled;
    warnings.push(
      ...[
        ...(staves.unplaced
          ? [
              `${staves.unplaced} staff box(es) lie on no system of measure boxes and were left out.`,
            ]
          : []),
        ...(failed
          ? [
              `${failed} of ${flat.length} staves could not be transcribed and stay empty.`,
            ]
          : []),
        ...(unrecorded
          ? [
              `${unrecorded} of ${flat.length} staves are not in the recognition record, since their boxes changed after the score definition, and stay empty.`,
            ]
          : []),
        ...(left
          ? [
              `${left} staff box(es) name no staff of the score and were left out.`,
            ]
          : []),
      ].map((w) => of(page, w)),
      ...partWarnings(
        part,
        stitched.changes,
        (i) => labels[i] ?? "",
        (n) =>
          measures[part.systems[0].from].scoreDef.staves[n - 1]?.label ?? "",
      ),
    );
  }
  const reasons = pageChecks(pieces, plan, segmentChecks);
  for (const page of pageNumbers)
    checks.push(...reasons[page - 1].map((c) => of(page, c)));
  if (!drafted)
    return {
      note:
        [...skipped, ...warnings].join(" ") ||
        `${subject} has no pages, so it has no draft.`,
      warnings,
    };

  await commitScore(
    o,
    score,
    `Transcription draft of ${subject} (${record.staffPipeline.name} ${record.staffPipeline.version})`,
  );

  return {
    note:
      `${subject} was drafted into ${filled} measure(s).` +
      (skipped.length ? ` ${skipped.join(" ")}` : "") +
      (warnings.length ? ` ${warnings.join(" ")}` : "") +
      (checks.length
        ? ` Check the clefs, key, meter and staves against the scan: ${checks.join(" ")}`
        : ""),
    warnings,
  };
}

// Check the score and commit it to the task branch.
async function commitScore(
  o: SegmentDraftOptions,
  score: string,
  message: string,
): Promise<void> {
  const content = tidyMei(score);
  const meiError = await checkMei(content);
  if (meiError)
    throw new Error(`The draft fails the MEI schema check (${meiError}).`);
  o.progress("Committing the draft to the task branch");
  await o.forge.commitFiles(
    o.workRepo.owner,
    o.workRepo.repo,
    [{ path: o.fragment, content }],
    message,
    { branch: o.branch },
  );
}

/**
 * The `<scoreDef>` planned system `g` opens with in a segment's draft, from
 * where the segment has it (`at`), against what the staves show and carry
 * there: at the start of a movement what its definition shows, its names
 * being those of the piece's first system (instrumentScoreDef), then what the
 * movement's systems before it changed; '' within a system.
 */
export function partScoreDef(
  plan: StaffPlan,
  states: ReturnType<typeof staffStates>,
  g: number,
  at: StavesPart["systems"][number],
  measures: ScoreMeasure[],
  systemOf: (ordinal: number) => number,
): string {
  const { movement, scoreDef } = measures[at.from];
  if (movement !== at.from && !at.opens) return "";
  let from = states[0].map(({ parts }, i) => ({
    parts,
    visible: scoreDef.staves[i]?.visible !== false,
  }));
  if (movement !== at.from)
    // A staff keeps its names through the systems that do not print it.
    for (const system of states.slice(systemOf(movement), g))
      from = system.map((now, i) =>
        now.visible ? now : { ...now, parts: from[i].parts },
      );
  return systemScoreDef(plan, states, g, from);
}

/**
 * What does not line up in a segment's part of a page: the staves of a system
 * transcribed with another number of measures than it has measure boxes, by
 * their names (`staffName`, of the staff `n` of the score) where not all of
 * them are, with the measure a staff box starts in where that is not the
 * system's first, and the measures
 * where the transcription reads another key or meter than the score's
 * (`changes`, from stitching with the score's given), by their numbers.
 */
export function partWarnings(
  part: StavesPart,
  changes: StitchChange[],
  label: (ordinal: number) => string,
  staffName: (n: number) => string,
): string[] {
  const { page } = part.staves;
  // A staff without a transcription is reported on its own.
  const uneven = part.systems.flatMap((s, i) => {
    const read = s.transcribed.flatMap((count, box) =>
      count
        ? [{ count, n: part.staves.assigned[i][box], late: s.late[box] }]
        : [],
    );
    const other = read.filter(({ count }) => count !== s.boxes);
    if (!other.length) return [];
    const [first] = other;
    const which =
      other.length === read.length &&
      other.every(({ count, late }) => count === first.count && late === null)
        ? `${first.count} measure(s) transcribed`
        : `another number of measures transcribed on ${other
            .map(
              ({ n, count, late }) =>
                `staff ${n}${staffName(n) && ` (${staffName(n)})`}: ${count}${late === null ? "" : `, from measure ${label(late)} on`}`,
            )
            .join(", ")}`;
    return [
      `Page ${page}, system ${s.system + 1}: ${s.boxes} measure box(es), ${which}.`,
    ];
  });
  const read = (kind: StitchChange["kind"]) =>
    changes
      .filter((c) => c.kind === kind)
      .map((c) => label(part.systems[c.system].from + (c.measure ?? 0)))
      .join(", ");
  const [keys, meters] = [read("key"), read("meter")];
  return [
    ...uneven,
    ...(keys
      ? [
          `Page ${page}: the transcription reads another key signature than the score at measure(s) ${keys}.`,
        ]
      : []),
    ...(meters
      ? [
          `Page ${page}: the transcription reads another time signature than the score at measure(s) ${meters}.`,
        ]
      : []),
  ];
}
