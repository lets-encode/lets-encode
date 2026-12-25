// The facsimile pre-tasks (zone editor): reading a pre-task, and submitting a
// measure or layout correction, a segmentation, a piece's repeats and
// endings, a score definition or an encoding alignment.

import type { FileChange } from "../forge/types.ts";
import {
  parseTaskCsv,
  parseStateCsv,
  parseLockCsv,
  parseHistoryCsv,
  findRow,
  CONFIG_PATH,
  HISTORY_PATH,
  LOCK_PATH,
  STATE_PATH,
  TASK_PATH,
  configPageAddresses,
  configPieceRegions,
} from "../campaign-tables.ts";
import type { TaskRow, PageRegion } from "../campaign-tables.ts";
import { usesOmr } from "../campaign-init.ts";
import { waitsFor } from "../campaign-claim.ts";
import { liveLocks } from "../campaign-reaper.ts";
import type { CommandEnvelope } from "../command-envelope.ts";
import {
  measureIdsIn,
  parseFacsimileMei,
  buildFacsimileMei,
} from "../mei-facsimile.ts";
import type {
  FacsimileModel,
  PageModel,
  ParsedFacsimile,
} from "../mei-facsimile.ts";
import { joinsParts, pieceFieldForPath } from "../coordinator-policy.ts";
import {
  resolveFacsimileImageUrls,
  resolveRepoRelativeTarget,
} from "../facsimile-images.ts";
import { tidyMei } from "../mei-format.ts";
import {
  correctedLayoutJson,
  layoutInstruments,
  layoutSource,
  withCorrectedLayout,
  withDetectedStaves,
  withLayoutSystems,
} from "../omr-layout.ts";
import type {
  LayoutInstruments,
  LayoutRecord,
  LayoutSource,
} from "../omr-layout.ts";
import { transcribedDefinitions } from "../omr-definitions.ts";
import { parseOmrRecord } from "../omr-record.ts";
import {
  alignmentPath,
  correctedLayoutPath,
  layoutRecordPath,
  omrRecordPath,
} from "../piece-files.ts";
import {
  isPreTask,
  movementOfLocator,
  OLD_CAMPAIGN,
  taskDescription,
} from "../campaign-graph.ts";
import { segmentRanges } from "../mei-segments.ts";
import { mergeSetupSubmission } from "../segment-submission.ts";
import { encodingSurfaces } from "../encoding-surfaces.ts";
import type { EncodingBoxes } from "../zones/encoding-boxes.ts";
import {
  segmentedPages,
  segmentScopes,
  type SegmentScope,
} from "../zones/segments.ts";
import {
  boxChangesOf,
  differentReason,
  movementStavesOf,
} from "../encoding-align.ts";
import type { AlignmentChoices, Pin } from "../encoding-align.ts";
import type { UploadedEncoding } from "../segment-submission.ts";
import { alignEncoding, alignmentMessage } from "../encoding-merge.ts";
import {
  encodingProposal,
  type ProposedMeasure,
} from "../encoding-proposal.ts";
import {
  instrumentScoreDef,
  openingTranscriptions,
  staffPlan,
} from "../instrument-naming.ts";
import {
  definitionAt,
  definitionStarts,
  movementIndex,
} from "../setup/segment-definitions.ts";
import type { CommandContext, CommandDef, Result } from "./core.ts";
import { workSource } from "./task-branch.ts";
import type { ClaimTables, FileSource } from "./task-branch.ts";
import { muteOnce } from "./change-request.ts";
import { submitSetup } from "./setup-submission.ts";
import { readTableFiles } from "./tables.ts";

/** Whether a score holds notation in its measures rather than seeds or empty layers. */
const hasNotation = (mei: string): boolean =>
  /<(note|rest|chord|space|beam|tuplet)\b/.test(mei);

/** Everything the zone editor needs about a facsimile pre-task. */
export interface FacsimileTaskData {
  model: ParsedFacsimile;
  /** Per page (same order as model.pages), a direct download URL for its image. */
  imageUrls: string[];
  fragment: string;
  locator: string;
  /** The piece's preparation from config.yaml, one of PREPARATIONS. */
  preparation: string;
  /** Per page (same order as model.pages), the piece's regions on it from
      config.yaml, in image pixels; empty where the config gives none. */
  regions: PageRegion[][];
  /** Whether the score holds any notation (notes, rests, chords), or the
      piece starts from an uploaded encoding, whose notation a draft of a
      setup task leaves out. */
  hasNotation: boolean;
  /** Whether the number of staves is fixed: by the staff naming of a piece
      prepared by OMR. */
  stavesFixed: boolean;
  status: string;
  /** Whether the viewer holds the task's active encoding lock (may edit/submit). */
  holdsLock: boolean;
  /** Who holds the task's active encoding lock ('' when unclaimed). */
  encodingLockUser: string;
  /** When that lock was granted, which tells it from a later claim, and when it
      runs out (ISO); '' when unclaimed. */
  encodingLockGranted: string;
  encodingLockExpires: string;
  /** Where the score was read from when not from `main`: the holder's saved
      work or the work kept from expired claims. */
  workSource: FileSource | null;
  /** The commit of the viewer's task branch the editor opens on; null when
      the branch does not exist. A draft is saved on top of it only. */
  draftBase: string | null;
  /** Whether nothing was entered for the task yet: it was never submitted, and
      there is no saved work of the viewer's. */
  fresh: boolean;
  /** The incomplete task this one waits for (task.csv depends_on); '' when none. */
  blockedBy: string;
  /** The instruments the staff naming named (layout-corrected.json); null when none. */
  instruments: LayoutInstruments | null;
  /** For an encoding alignment, the uploaded encoding; null otherwise. */
  upload: string | null;
  /**
   * For an encoding alignment, the alignment record (alignment.json) where
   * the score was read from; null when there is none.
   */
  alignment: string | null;
  /**
   * For an encoding alignment, the piece's score in the campaign, which the
   * alignment is made on; null otherwise.
   */
  campaignScore: string | null;
  /** For a repeats and endings task, the piece's segments; null otherwise. */
  segments: SegmentScope[] | null;
  /**
   * For a segmentation or repeats and endings task of a piece with an uploaded
   * encoding, what the encoding proposes per measure of the score; for a score
   * definition of a
   * piece prepared by OMR, what its transcription proposes at the measures
   * where one starts; null otherwise.
   */
  proposal: ProposedMeasure[] | null;
  /**
   * For a score definition of a piece with an uploaded encoding, its files and
   * the staves chosen per movement where the score was read from; null
   * otherwise.
   */
  encoding: UploadedEncoding | null;
  /**
   * For a measure correction the viewer works on, of a piece with an uploaded
   * encoding, the measure boxes the encoding holds; null otherwise.
   */
  encodingBoxes: EncodingBoxes | null;
}

/**
 * The model a score is built again from: the header, the score definitions
 * (the opening one, the movements' own and the changes of key and meter)
 * and the pages of the parsed score `parsed`, with `change` put over them.
 */
const rebuildModel = (
  parsed: ParsedFacsimile,
  change: Partial<FacsimileModel> = {},
): FacsimileModel => ({
  headXml: parsed.headXml,
  scoreDef: parsed.scoreDef,
  movementDefs: parsed.movementDefs,
  defChanges: parsed.defChanges,
  pages: parsed.pages,
  ...change,
});

const readFacsimile: CommandDef<{ task_id: string }, FacsimileTaskData> = {
  id: "campaign.readFacsimile",
  version: 1,
  log: "none",
  async run({ task_id }, ctx) {
    const { forge: f, owner, repo, viewer } = ctx;
    const { files, canPush } = await readTableFiles(ctx);
    const [taskCsv, stateCsv, lockCsv, configYaml] = [
      TASK_PATH,
      STATE_PATH,
      LOCK_PATH,
      CONFIG_PATH,
    ].map((path) => files[path]);
    const task = findRow(parseTaskCsv(taskCsv ?? ""), task_id, "");
    if (!task) throw new Error(`Unknown task ${task_id}.`);
    if (!isPreTask(task.locator)) throw new Error(OLD_CAMPAIGN);
    const preparation =
      pieceFieldForPath(configYaml, task.fragment, "preparation") ??
      "measure-detection";
    const lockRows = parseLockCsv(lockCsv ?? "");
    const locks = liveLocks(lockRows);
    const encodingLock = locks.find(
      (l) =>
        l.task_id === task_id && l.subtask_id === "" && l.kind === "encoding",
    );
    const holdsLock = viewer !== "" && encodingLock?.user_id === viewer;
    const state = parseStateCsv(stateCsv ?? "");
    const taskState = findRow(state.rows, task_id, "");
    // The claim holder's editor opens on their saved work, else on the work
    // kept from expired claims, else on the campaign's score.
    const history = parseHistoryCsv(files[HISTORY_PATH] ?? "");
    const source =
      holdsLock && taskState?.status === "encoding_required"
        ? await workSource(ctx, task, {
            history,
            locks: lockRows,
            canPush,
          })
        : null;
    const fresh =
      !source &&
      !history.some(
        (h) =>
          h.task_id === task_id &&
          h.action === "submit_encoding" &&
          h.outcome === "accepted",
      );
    const from = source ?? { owner, repo, ref: undefined };
    const [mei, corrected] = await Promise.all([
      f.getRepoFile(from.owner, from.repo, task.fragment, from.ref),
      usesOmr(preparation)
        ? f.getRepoFile(
            from.owner,
            from.repo,
            correctedLayoutPath(task.fragment),
            from.ref,
          )
        : null,
    ]);
    if (mei == null) throw new Error(`Could not read ${task.fragment}.`);
    const model = parseFacsimileMei(mei);
    if (usesOmr(preparation))
      model.pages = withCorrectedLayout(model.pages, corrected);
    const pageImages = model.pages.map((page) =>
      resolveRepoRelativeTarget(task.fragment, page.image),
    );
    const regions = configPieceRegions(configYaml, task.fragment, pageImages);
    // The staff layout starts from the boxes the measure correction's
    // detection found, which its layout record keeps.
    if (task.locator === "staff-layout" && !source)
      model.pages = withDetectedStaves(
        model.pages,
        await f.getRepoFile(owner, repo, layoutRecordPath(task.fragment)),
        regions,
      );
    const instruments = corrected ? layoutInstruments(corrected) : null;
    let segments: SegmentScope[] | null = null;
    if (task.locator === "repeats") {
      const read = segmentRanges(
        mei,
        model.pages.reduce((n, pg) => n + pg.zones.length, 0),
      );
      if (!read.ok) throw new Error(read.message);
      segments = segmentScopes(read.segments, model.pages);
    }
    const aligning = task.locator === "encoding-align";
    const [upload, alignment, campaignScore] = aligning
      ? await alignmentInputs(ctx, task, configYaml, from)
      : [null, null, null];
    const movement = movementOfLocator(task.locator);
    const encodingPath = pieceFieldForPath(
      configYaml,
      task.fragment,
      "encoding",
    );
    const encoding =
      encodingPath && movement !== null
        ? await readEncoding(ctx, task, encodingPath, from)
        : null;
    const proposal =
      encodingPath && ["segmentation", "repeats"].includes(task.locator)
        ? await readProposal(ctx, task, encodingPath)
        : instruments && movement !== null
          ? await readTranscribed(
              ctx,
              task,
              {
                ...readUpTo(model, mei, movement, fresh),
                pages: withLayoutSystems(model.pages, corrected),
              },
              instruments,
            )
          : null;
    const encodingBoxes =
      encodingPath &&
      task.locator === "measure-zones" &&
      !usesOmr(preparation) &&
      holdsLock &&
      taskState?.status === "encoding_required"
        ? await readEncodingBoxes(
            ctx,
            task,
            encodingPath,
            source ? null : model,
            configPageAddresses(configYaml, pageImages),
          )
        : null;
    const imageUrls = await resolveFacsimileImageUrls(
      f,
      owner,
      repo,
      task.fragment,
      model.pages.map((page) => page.image),
    );
    const blockedBy = waitsFor(
      task.depends_on,
      (t) => findRow(state.rows, t, "")?.status,
    );
    return {
      model,
      imageUrls,
      fragment: task.fragment,
      locator: task.locator,
      preparation,
      regions,
      hasNotation: hasNotation(mei) || !!encodingPath,
      stavesFixed: usesOmr(preparation),
      status: taskState?.status ?? "",
      holdsLock,
      encodingLockUser: encodingLock?.user_id ?? "",
      encodingLockGranted: encodingLock?.timestamp ?? "",
      encodingLockExpires: encodingLock?.expires ?? "",
      workSource: source,
      draftBase: source?.sha ?? null,
      fresh,
      blockedBy,
      instruments,
      upload,
      alignment,
      campaignScore,
      segments,
      proposal,
      encoding,
      encodingBoxes,
    };
  },
};

/** The measure boxes the uploaded encoding at `path` holds, with the pages the
    campaign's score has measures on; `model` is that score where it is read
    already, `addresses` the IIIF address of each page's image. */
async function readEncodingBoxes(
  ctx: CommandContext,
  task: TaskRow,
  path: string,
  model: ParsedFacsimile | null,
  addresses: (string | null)[],
): Promise<EncodingBoxes> {
  const { forge: f, owner, repo } = ctx;
  const [upload, mei] = await Promise.all([
    f.getRepoFile(owner, repo, path),
    model ? null : f.getRepoFile(owner, repo, task.fragment),
  ]);
  if (upload == null) throw new Error(`Could not read ${path}.`);
  if (!model && mei == null)
    throw new Error(`Could not read ${task.fragment}.`);
  const { pages } = model ?? parseFacsimileMei(mei!);
  return {
    surfaces: encodingSurfaces(upload),
    pages: pages.map((page, i) => ({
      hasMeasures: page.zones.length > 0,
      iiif: addresses[i],
    })),
  };
}

/** `model`, read from the score `mei`, for reading the transcription of the
    movement with xml:id `movement`: the movements before it with their
    definitions as their own, and the movement with its own unless nothing was
    entered for it yet (`fresh`). */
function readUpTo(
  model: ParsedFacsimile,
  mei: string,
  movement: string,
  fresh: boolean,
): ParsedFacsimile {
  const found = definitionStarts(mei, model.pages);
  if ("error" in found) throw new Error(found.error);
  const own = movementIndex(found, movement);
  const defined = found.movements.slice(1, fresh ? own : own + 1);
  return {
    ...model,
    movementDefs: Object.fromEntries(
      defined.map(({ measure }) => [measure, definitionAt(model, measure)]),
    ),
  };
}

/** What the piece's transcription proposes where a score definition starts;
    null when the campaign has no recognition record. */
async function readTranscribed(
  ctx: CommandContext,
  task: TaskRow,
  model: ParsedFacsimile,
  instruments: LayoutInstruments,
): Promise<ProposedMeasure[] | null> {
  const record = parseOmrRecord(
    await ctx.forge.getRepoFile(
      ctx.owner,
      ctx.repo,
      omrRecordPath(task.fragment),
    ),
  );
  return record && transcribedDefinitions(model, record, instruments);
}

/** What the uploaded encoding at `path` proposes per measure of the piece's
    score in the campaign, along the accepted alignment. */
async function readProposal(
  ctx: CommandContext,
  task: TaskRow,
  path: string,
): Promise<ProposedMeasure[]> {
  const { upload, record } = await readEncoding(ctx, task, path);
  return encodingProposal(upload, record);
}

/** The uploaded encoding at `path` and the piece's alignment record in the
    campaign, with the staves chosen per movement in the record at `from`; by
    default the campaign's. */
async function readEncoding(
  ctx: CommandContext,
  task: TaskRow,
  path: string,
  from?: { owner: string; repo: string; ref: string | undefined },
): Promise<UploadedEncoding> {
  const { forge: f, owner, repo } = ctx;
  const recordPath = alignmentPath(task.fragment);
  const [upload, record, own] = await Promise.all([
    f.getRepoFile(owner, repo, path),
    f.getRepoFile(owner, repo, recordPath),
    from?.ref
      ? f.getRepoFile(from.owner, from.repo, recordPath, from.ref)
      : null,
  ]);
  if (upload == null) throw new Error(`Could not read ${path}.`);
  if (record == null) throw new Error(`Could not read ${recordPath}.`);
  return { upload, record, staves: movementStavesOf(own ?? record) };
}

/** An encoding alignment's files: the upload, the alignment record where
    the score is read from, and the campaign's score. */
async function alignmentInputs(
  ctx: CommandContext,
  task: TaskRow,
  configYaml: string | null,
  from: { owner: string; repo: string; ref: string | undefined },
): Promise<[string, string | null, string]> {
  const { forge: f, owner, repo } = ctx;
  const path = pieceFieldForPath(configYaml, task.fragment, "encoding");
  if (!path) throw new Error(`${task.fragment} has no uploaded encoding.`);
  const [upload, alignment, mei] = await Promise.all([
    f.getRepoFile(owner, repo, path),
    f.getRepoFile(
      from.owner,
      from.repo,
      alignmentPath(task.fragment),
      from.ref,
    ),
    f.getRepoFile(owner, repo, task.fragment),
  ]);
  if (upload == null) throw new Error(`Could not read ${path}.`);
  if (mei == null) throw new Error(`Could not read ${task.fragment}.`);
  return [upload, alignment, mei];
}

/**
 * The score a measure or layout correction's `pages` amount to, built on the
 * campaign's score `current`, and for a `layout` correction its corrected
 * boxes, with the layout model named by `source`. The header is carried over
 * verbatim, the score definition through the parse.
 *
 * A layout correction (a piece prepared by OMR) writes its measure zones with
 * a margin and leaves the measures empty: the notation comes from
 * transcription later. Its tight measure, staff and grand-staff boxes go to
 * `layout-corrected.json`. One that names the instruments also gives the score
 * its staves (instrumentScoreDef), with the clefs, key and meter proposed from
 * its recognition record `omr` where it has one. `emptyMeasures` keeps the
 * measures empty without a layout correction's padding and side file (the
 * segmentation of an OMR-prepared piece, whose zones are padded already).
 */
function facsimileScore(
  current: string,
  pages: PageModel[],
  layout: boolean,
  instruments?: LayoutInstruments,
  omr?: string | null,
  source?: LayoutSource | null,
  emptyMeasures = layout,
): { content: string; corrected: string | null } {
  const parsed = parseFacsimileMei(current);
  const record = instruments && omr ? parseOmrRecord(omr) : null;
  return {
    content: tidyMei(
      buildFacsimileMei(
        rebuildModel(parsed, {
          scoreDef: instruments
            ? instrumentScoreDef(
                instruments,
                parsed.scoreDef,
                pages,
                record
                  ? openingTranscriptions(
                      staffPlan(instruments, pages),
                      pages,
                      record,
                    )
                  : undefined,
              )
            : parsed.scoreDef,
          pages,
        }),
        {
          withBreaks: true,
          emptyMeasures,
          padZones: layout,
          taken: measureIdsIn(current),
        },
      ),
    ),
    corrected: layout ? correctedLayoutJson(pages, instruments, source) : null,
  };
}

// The files at `paths` in the viewer's saved work, or in the work kept from
// expired claims; null where there is none, and for a null path. The place of
// the work is looked up only when a path is asked for.
async function savedSideFiles(
  ctx: CommandContext,
  task: TaskRow,
  paths: (string | null)[],
  tables: ClaimTables,
): Promise<(string | null)[]> {
  const source = paths.some(Boolean)
    ? await workSource(ctx, task, tables)
    : null;
  return Promise.all(
    paths.map((path) =>
      source && path
        ? ctx.forge.getRepoFile(source.owner, source.repo, path, source.ref)
        : null,
    ),
  );
}

async function submitFacsimile(
  ctx: CommandContext,
  task_id: string,
  pages: PageModel[],
  envelope: CommandEnvelope | null,
  kind: "zones" | "layout" | "segmentation" | "repeats" = "zones",
  rawLayout?: LayoutRecord,
  instruments?: LayoutInstruments,
  omr?: string,
): Promise<Result> {
  const { forge: f, owner, repo } = ctx;
  const layout = kind === "layout";
  try {
    await muteOnce(ctx);
    const { files, canPush } = await readTableFiles(ctx);
    const task = findRow(parseTaskCsv(files[TASK_PATH] ?? ""), task_id, "");
    if (!task) return { error: `Unknown task ${task_id}.` };
    const { fragment, locator } = task;
    const recordPath = omrRecordPath(fragment);
    const layoutPath = layoutRecordPath(fragment);
    const correctedPath = correctedLayoutPath(fragment);
    // The recognition record and the layout model's raw output from an earlier
    // session of the claim were saved with the work.
    const savedRecordPath = instruments && omr == null ? recordPath : null;
    const savedLayoutPath = layout && !rawLayout ? layoutPath : null;
    const campaignFile = (path: string | null) =>
      path ? f.getRepoFile(owner, repo, path) : null;
    const [
      current,
      campaignCorrected,
      campaignRecord,
      campaignLayout,
      [savedRecord, savedLayout],
    ] = await Promise.all([
      campaignFile(fragment),
      campaignFile(layout ? correctedPath : null),
      campaignFile(instruments ? recordPath : null),
      campaignFile(savedLayoutPath),
      savedSideFiles(ctx, task, [savedRecordPath, savedLayoutPath], {
        history: parseHistoryCsv(files[HISTORY_PATH] ?? ""),
        locks: parseLockCsv(files[LOCK_PATH] ?? ""),
        canPush,
      }),
    ]);
    if (current == null) return { error: `Could not read ${fragment}.` };
    // A segmentation takes only the divisions from the pages it was given;
    // the measures of an OMR-prepared piece stay empty for transcription.
    // A segmentation and a repeats and endings task are then merged onto
    // the campaign's score as the coordinator merges them
    // (mergeSetupSubmission), which keeps only the fields the task sets.
    // So are a staff layout and a staff naming, which other tasks run beside.
    if (kind === "segmentation") {
      const merged = segmentedPages(parseFacsimileMei(current), pages);
      if (typeof merged === "string") return { error: merged };
      pages = merged;
    }
    const joins = joinsParts(locator);
    // The campaign's own record still proposes the score definition when the
    // editor and the saved work hold none.
    const record = omr ?? savedRecord ?? campaignRecord;
    const rawLayoutJson = rawLayout
      ? JSON.stringify(rawLayout, null, "\t") + "\n"
      : savedLayout !== campaignLayout
        ? savedLayout
        : null;
    // The boxes' layout model: the raw output's, else the one the campaign's
    // corrected layout names.
    const built = facsimileScore(
      current,
      pages,
      layout,
      instruments,
      record,
      layoutSource(rawLayoutJson) ?? layoutSource(campaignCorrected),
      joins
        ? usesOmr(
            pieceFieldForPath(files[CONFIG_PATH], fragment, "preparation"),
          )
        : layout,
    );
    const content =
      (joins ? mergeSetupSubmission(locator, current, built.content) : null) ??
      built.content;
    const title =
      locator === "staff-layout"
        ? `Correct the staff layout (${task_id})`
        : locator === "staff-naming"
          ? `Name the staves (${task_id})`
          : kind === "segmentation"
            ? `Set the segmentation (${task_id})`
            : kind === "repeats"
              ? `Set the repeats and endings (${task_id})`
              : `Correct measure zones (${task_id})`;
    const label =
      kind === "segmentation"
        ? `Segmentation of ${task_id}`
        : kind === "repeats"
          ? `Repeats and endings of ${task_id}`
          : `${taskDescription(locator)} of ${task_id}`;
    // The corrected boxes, the layout model's raw output and the recognition
    // record go next to the score, one file each per piece.
    const sideFiles: FileChange[] = [];
    if (built.corrected !== null && built.corrected !== campaignCorrected)
      sideFiles.push({ path: correctedPath, content: built.corrected });
    if (rawLayoutJson)
      sideFiles.push({ path: layoutPath, content: rawLayoutJson });
    if (record != null && record !== campaignRecord)
      sideFiles.push({ path: recordPath, content: record });
    return await submitSetup(
      ctx,
      {
        task_id,
        branchPrefix: kind,
        label,
        title,
        body: `${title}. Opened from the app.`,
        score: { path: fragment, content },
        sideFiles,
      },
      envelope,
    );
  } catch (e) {
    return { error: `Submission failed: ${(e as Error).message}` };
  }
}

// Measure correction: submit stage C — the corrected zones with one generated
// measure per zone (numbered from the zone labels) and the page/system
// breaks. The validation subtask reviews all of it.
const submitZones: CommandDef<{ task_id: string; pages: PageModel[] }, Result> =
  {
    id: "campaign.submitZones",
    version: 2,
    log: "pr",
    background: true,
    envelopeInput: ({ task_id, pages }) => ({
      task_id,
      measures: pages.reduce((n, p) => n + p.zones.length, 0),
      systems: pages.reduce(
        (n, p) => n + p.zones.filter((z) => z.sb).length,
        0,
      ),
    }),
    run: ({ task_id, pages }, ctx, envelope) =>
      submitFacsimile(ctx, task_id, pages, envelope),
  };

// The corrections of a piece prepared by OMR, at stage C with empty measures;
// the boxes go to `layout-corrected.json` alongside, and the validation
// subtask reviews them. They come from three tasks: the measure correction
// submits the measure boxes with the breaks, the staff layout the staff and
// grand-staff boxes, and the staff naming the instruments; the last two change
// the campaign's current score by their own part only (mergeSetupSubmission).
// `layout` is the model's raw output for every page, present when detection ran
// in the editor session; it is committed as `layout.json` next to the score.
// `instruments` are the instruments named, and `omr` is the piece's recognition
// record, committed as `omr.xml` next to the score for the drafts.
const submitOmrLayout: CommandDef<
  {
    task_id: string;
    pages: PageModel[];
    layout?: LayoutRecord;
    instruments?: LayoutInstruments;
    omr?: string;
  },
  Result
> = {
  id: "campaign.submitOmrLayout",
  version: 2,
  log: "pr",
  background: true,
  envelopeInput: ({ task_id, pages }) => ({
    task_id,
    staves: pages.reduce((n, p) => n + (p.staves?.length ?? 0), 0),
    grandstaves: pages.reduce((n, p) => n + (p.grandstaves?.length ?? 0), 0),
    measures: pages.reduce((n, p) => n + p.zones.length, 0),
    systems: pages.reduce((n, p) => n + p.zones.filter((z) => z.sb).length, 0),
  }),
  run: ({ task_id, pages, layout, instruments, omr }, ctx, envelope) =>
    submitFacsimile(
      ctx,
      task_id,
      pages,
      envelope,
      "layout",
      layout,
      instruments,
      omr,
    ),
};

// Segmentation: submit what each measure starts (a movement or a section),
// the movements' and sections' names and the places where the key or time
// signature changes, taken from `pages` by position onto the campaign's
// current score, which is rebuilt as for a measure correction with its
// measures numbered anew; the boxes, the numbers' inputs, the breaks, the
// repeats, endings and signs and the score definition stay the campaign's.
// Fails when a page of `pages` holds another number of measures than the
// campaign's score. The validation subtask reviews the division.
const submitSegmentation: CommandDef<
  { task_id: string; pages: PageModel[] },
  Result
> = {
  id: "campaign.submitSegmentation",
  version: 1,
  log: "pr",
  background: true,
  envelopeInput: ({ task_id, pages }) => ({
    task_id,
    movements:
      1 +
      pages.reduce(
        (n, p, i) =>
          n +
          p.zones.filter((z, j) => z.division === "mdiv" && (i > 0 || j > 0))
            .length,
        0,
      ),
    sections: pages.reduce(
      (n, p) => n + p.zones.filter((z) => z.division === "section").length,
      0,
    ),
  }),
  run: ({ task_id, pages }, ctx, envelope) =>
    submitFacsimile(ctx, task_id, pages, envelope, "segmentation"),
};

// Repeats and endings: submit the barlines, repeats, endings and signs of the
// measures of the task's segment, taken from `pages` by position onto the
// campaign's current score (mergeSetupSubmission); everything else stays the
// campaign's. Fails when a page of `pages` holds another number of measures
// than the campaign's score, or when the score has no segment of the task.
// The validation subtask reviews the marks.
const submitRepeats: CommandDef<
  { task_id: string; pages: PageModel[] },
  Result
> = {
  id: "campaign.submitRepeats",
  version: 1,
  log: "pr",
  background: true,
  envelopeInput: ({ task_id, pages }) => ({
    task_id,
    repeats: pages.reduce(
      (n, p) =>
        n + p.zones.filter((z) => z.rptStart || z.rptEnd || z.rptBoth).length,
      0,
    ),
    barlines: pages.reduce(
      (n, p) =>
        n +
        p.zones.filter((z) => z.barline === "dbl" || z.barline === "end")
          .length,
      0,
    ),
    endings: pages.reduce(
      (n, p) => n + p.zones.filter((z) => z.ending).length,
      0,
    ),
    signs: pages.reduce(
      (n, p) => n + p.zones.reduce((m, z) => m + (z.signs?.length ?? 0), 0),
      0,
    ),
  }),
  run: ({ task_id, pages }, ctx, envelope) =>
    submitFacsimile(ctx, task_id, pages, envelope, "repeats"),
};

// The score and alignment record an encoding alignment with `pins` and the
// other choices amounts to, made on the campaign's score as described at
// alignEncoding, and whether that record differs from the campaign's.
async function alignmentScore(
  ctx: CommandContext,
  task: TaskRow,
  configYaml: string | null,
  pins: Pin[],
  { fileEdits, passages, pages }: AlignmentChoices,
) {
  const { owner, repo } = ctx;
  const [upload, record, campaign] = await alignmentInputs(
    ctx,
    task,
    configYaml,
    { owner, repo, ref: undefined },
  );
  const aligned = alignEncoding({
    current: campaign,
    upload,
    pins,
    fileEdits,
    passages,
    pages,
    boxChanges: boxChangesOf(record),
  });
  return { ...aligned, recordChanged: aligned.record !== record };
}

// Encoding alignment: submit the alignment record with where the pins and the
// alignment place the uploaded encoding's measures, and the score with its
// corrected boxes (AlignedEncoding.score). A file that does not fit the piece
// (kind "different") is not submitted.
const submitEncodingAlignment: CommandDef<
  { task_id: string; pins: Pin[] } & AlignmentChoices,
  Result
> = {
  id: "campaign.submitEncodingAlignment",
  version: 1,
  log: "pr",
  background: true,
  envelopeInput: ({ task_id, pins }) => ({ task_id, pins: pins.length }),
  async run({ task_id, pins, ...choices }, ctx, envelope) {
    try {
      await muteOnce(ctx);
      const { files } = await readTableFiles(ctx);
      const task = findRow(parseTaskCsv(files[TASK_PATH] ?? ""), task_id, "");
      if (!task) return { error: `Unknown task ${task_id}.` };
      const aligned = await alignmentScore(
        ctx,
        task,
        files[CONFIG_PATH],
        pins,
        choices,
      );
      if (aligned.summary.kind === "different")
        return { error: differentReason(aligned.summary) };
      const title = alignmentMessage(task_id, aligned.layout, aligned.merged);
      return await submitSetup(
        ctx,
        {
          task_id,
          branchPrefix: "align",
          label: `Encoding alignment of ${task_id}`,
          title,
          body: `${title}. Opened from the encoding alignment editor.`,
          score: { path: task.fragment, content: tidyMei(aligned.score) },
          sideFiles: aligned.recordChanged
            ? [{ path: alignmentPath(task.fragment), content: aligned.record }]
            : [],
        },
        envelope,
      );
    } catch (e) {
      return { error: `Submission failed: ${(e as Error).message}` };
    }
  },
};

export {
  alignmentScore,
  facsimileScore,
  readEncoding,
  readFacsimile,
  rebuildModel,
  submitEncodingAlignment,
  submitOmrLayout,
  submitRepeats,
  submitSegmentation,
  submitZones,
};
