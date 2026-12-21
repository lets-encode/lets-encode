// Campaign initialisation logic — Action A, `by-piece` strategy, schema v3.
// See DESIGN.md §5. Pure functions: strings/objects in, strings out. No
// filesystem or network access.
//
// A campaign describes one physical source holding N pieces (works). Each piece
// is one MEI at its own path and one group of tasks; the tables address every
// task by that path, which is what the coordinator resolves a submission
// against.
//
// Produces, from a filled config:
//   - config.yaml            (configToYaml)
//   - sources/<piece>/score.mei  (one per piece; built by mei-facsimile.ts)
//   - tracking/task.csv      (buildTaskCsv: per piece, a measure-correction
//                             or layout pre-task, then by page a score-setup
//                             pre-task and one encoding task per covered
//                             page, by segment a segmentation pre-task; each
//                             with a validation subtask)
//   - tracking/state.csv     (buildStateCsv: tasks encoding_required, subtasks pending)
//   - tracking/lock.csv      (buildLockCsv: header only)
//   - tracking/history.csv   (buildHistoryCsv: header only)
//   - README.md              (buildCampaignReadme: title and a link to the campaign page)

import {
  COMMENT_COLUMNS,
  HISTORY_COLUMNS,
  LOCK_COLUMNS,
  STATE_BASE_COLUMNS,
  TASK_COLUMNS,
  csvRow,
  DEFAULT_MAX_CLAIMS,
  DEFAULT_STALE_MINUTES,
} from "./campaign-tables.ts";

/** The central automation pointer the campaign workflow reads (DESIGN.md §4). */
export interface AutomationPointer {
  central_repository: string;
  ref: string;
  path: string;
}

/** A region of one page image that a piece covers. */
export interface ConfigZone {
  /** 1-based page number, matching the page's `<pb>` / surface id. */
  surface: number;
  ulx: number;
  uly: number;
  lrx: number;
  lry: number;
}

/** One work within the source: its own MEI, its own tasks. */
export interface ConfigPiece {
  id: string;
  /** 'facsimile': regions of the page images that volunteers encode. */
  kind: string;
  /** Repo path of this piece's MEI — the `fragment` its tasks address. */
  path: string;
  /** Regions this piece covers. */
  zones: ConfigZone[];
  /**
   * How the piece's score is prepared before encoding: 'measure-detection'
   * (measure boxes detected at creation and corrected in the
   * measure-correction pre-task) or 'omr-instruments' (staff and measure
   * boxes from the Musibot layout model, corrected in the layout pre-task,
   * which also names the instrument of every staff box; encoding starts from
   * its transcription). Unset means 'measure-detection'.
   */
  preparation?: string;
  /**
   * The repo path of the uploaded encoding the piece starts from
   * (uploadPath): its measures are aligned with the corrected ones in the
   * encoding-alignment pre-task. Unset means none.
   */
  encoding?: string;
  header: { title: string; composer: string };
}

/** The ways a piece's score can be prepared before encoding. */
export const PREPARATIONS = ["measure-detection", "omr-instruments"] as const;
export type Preparation = (typeof PREPARATIONS)[number];

/** Whether a preparation takes its staff and measure boxes from the Musibot layout model. */
export const usesOmr = (preparation?: string | null): boolean =>
  preparation === "omr-instruments";

/** Whether a piece can be divided by segment: prepared by measure detection,
    without an uploaded encoding. */
export const divisibleBySegment = (
  piece: Pick<ConfigPiece, "preparation" | "encoding">,
): boolean => !usesOmr(piece.preparation) && !piece.encoding;

/** How a new campaign's encoding is divided: by segment when every piece can
    be, by page otherwise or when `override` is 'page'. */
export const campaignDivision = (
  pieces: Pick<ConfigPiece, "preparation" | "encoding">[],
  override?: "page" | null,
): Division =>
  override !== "page" && pieces.every(divisibleBySegment) ? "segment" : "page";

/**
 * How a piece's encoding is divided into tasks: 'page', one encoding task per
 * page; 'segment', one per larger segment, set in the segmentation pre-task.
 */
export const DIVISIONS = ["page", "segment"] as const;
export type Division = (typeof DIVISIONS)[number];

/** A schema-v3 campaign config object. */
export interface CampaignConfig {
  schema_version: number;
  campaign: {
    /** The campaign's handle: repo name, registry slug and address at once. */
    name: string;
    /** Human-readable label for the campaign. */
    title: string;
    description: string;
    /** The instigator's stable numeric GitHub account id (as a string). */
    instigator: string;
    /** This campaign repo's stable numeric GitHub id (rename/transfer-proof). */
    repo_id: number;
    language: string;
    license: string;
  };
  automation: AutomationPointer;
  /** The physical source the pieces were read from. */
  source: {
    kind: string;
    /** Committed page images, repo-relative. */
    images: string[];
    header: {
      title: string;
      composer: string;
      publisher: string;
      date: string;
    };
    /** Which acknowledgement the instigator agreed to, for provenance. */
    rights_acknowledged: string;
  };
  pieces: ConfigPiece[];
  fragmentation: {
    strategy: string;
    /** 'page': one encoding task per page of a piece; 'segment': one per larger segment. */
    division: Division;
  };
  validation: {
    required_validations: number;
    pass_threshold: number;
    /** The encoder may review their own work, and one person every review. */
    allow_self_validation?: boolean;
  };
  locking: { stale_after_minutes: number; max_claims_per_person: number };
}

/** Create-form fields feeding buildCampaignConfig; unset fields fall to defaults. */
export interface CampaignFields {
  name: string;
  title: string;
  description: string;
  language?: string;
  license: string;
  sourceHeader: {
    title: string;
    composer: string;
    publisher: string;
    date: string;
  };
  images: string[];
  rightsAcknowledged: string;
  pieces: ConfigPiece[];
  division?: Division;
  required_validations?: number;
  pass_threshold?: number;
  allow_self_validation?: boolean;
  stale_after_minutes?: number;
  max_claims_per_person?: number;
}

// Defaults for fields the create form does not surface.
const DEFAULTS = {
  language: "en",
  division: "page" as Division,
  required_validations: 1,
  pass_threshold: 1,
  stale_after_minutes: DEFAULT_STALE_MINUTES,
  max_claims_per_person: DEFAULT_MAX_CLAIMS,
};

/** The repo path a piece's MEI is committed to, and its tasks address. */
export const piecePath = (id: string): string => `sources/${id}/score.mei`;

/** The repo path of the uploaded encoding a piece starts from. */
export const uploadPath = (id: string): string => `sources/${id}/upload.mei`;

// JSON string syntax is valid for YAML double-quoted scalars and escapes
// quotes, backslashes, newlines and control characters.
function yamlStr(value: unknown): string {
  return JSON.stringify(String(value ?? ""));
}

// One piece kind and two preparations are implemented. Fail loudly rather
// than silently mis-initialising.
export function assertSupported(config: CampaignConfig): void {
  if (!config.pieces?.length)
    throw new Error("config.pieces must contain at least one piece.");
  for (const piece of config.pieces) {
    if (piece.kind !== "facsimile") {
      throw new Error(
        `Unsupported piece kind: ${piece.kind} (only 'facsimile' is implemented).`,
      );
    }
    if (!piece.path) throw new Error(`Piece ${piece.id} has no path.`);
    if (piece.encoding && usesOmr(piece.preparation))
      throw new Error(
        `Piece ${piece.id} starts from an encoding and cannot be prepared by OMR.`,
      );
    if (
      piece.preparation !== undefined &&
      !PREPARATIONS.includes(piece.preparation as Preparation)
    ) {
      throw new Error(
        `Unsupported piece preparation: ${piece.preparation} (only ${PREPARATIONS.map((p) => `'${p}'`).join(", ")} are implemented).`,
      );
    }
  }
  if (!DIVISIONS.includes(config.fragmentation.division))
    throw new Error(
      `Unsupported division: ${config.fragmentation.division} (only ${DIVISIONS.map((d) => `'${d}'`).join(", ")} are implemented).`,
    );
  if (config.fragmentation.division === "segment")
    for (const piece of config.pieces)
      if (!divisibleBySegment(piece))
        throw new Error(
          `Piece ${piece.id}: division by segment needs measure detection without an uploaded encoding.`,
        );
  // Two pieces sharing a path would make a submission ambiguous: the
  // coordinator resolves a task by its fragment path alone.
  const paths = config.pieces.map((piece) => piece.path);
  if (new Set(paths).size !== paths.length) {
    throw new Error("Each piece must have a distinct path.");
  }
}

/**
 * Build the schema-v3 campaign config object from the wizard's fields, the
 * instigator's numeric account id, the central automation pointer, and the
 * campaign repo's numeric id. Unspecified optional fields fall back to defaults.
 */
export function buildCampaignConfig(
  fields: CampaignFields,
  instigator: string,
  automation: AutomationPointer,
  repoId: number,
): CampaignConfig {
  return {
    schema_version: 3,
    campaign: {
      name: fields.name,
      title: fields.title,
      description: fields.description,
      instigator,
      repo_id: repoId,
      language: fields.language ?? DEFAULTS.language,
      license: fields.license,
    },
    automation: { ...automation },
    source: {
      kind: "facsimile",
      images: fields.images,
      header: {
        title: fields.sourceHeader.title,
        composer: fields.sourceHeader.composer,
        publisher: fields.sourceHeader.publisher,
        date: fields.sourceHeader.date,
      },
      rights_acknowledged: fields.rightsAcknowledged,
    },
    pieces: fields.pieces,
    fragmentation: {
      strategy: "by-piece",
      division: fields.division ?? DEFAULTS.division,
    },
    validation: {
      required_validations:
        fields.required_validations ?? DEFAULTS.required_validations,
      pass_threshold: fields.pass_threshold ?? DEFAULTS.pass_threshold,
      ...(fields.allow_self_validation ? { allow_self_validation: true } : {}),
    },
    locking: {
      stale_after_minutes:
        fields.stale_after_minutes ?? DEFAULTS.stale_after_minutes,
      max_claims_per_person:
        fields.max_claims_per_person ?? DEFAULTS.max_claims_per_person,
    },
  };
}

/**
 * The campaign repository's README: its title, what the repository is, and a
 * request to contribute through the campaign page at `campaignUrl` on the
 * Let's Encode site at `siteUrl`.
 */
export function buildCampaignReadme(
  config: CampaignConfig,
  siteUrl: string,
  campaignUrl: string,
): string {
  const title = config.campaign.title || config.campaign.name;
  return (
    `# ${title}\n\n` +
    `This repository holds the scores and task records of a campaign on ` +
    `[Let's Encode](${siteUrl}), where volunteers encode music together.\n\n` +
    `To take part, please use the [campaign page](${campaignUrl}). ` +
    `Please don't edit files or open pull requests here directly: ` +
    `the campaign's automation keeps the scores and task records consistent, ` +
    `and it can only do that for work done through the campaign page.\n`
  );
}

/**
 * Serialise a schema-v3 config object to the canonical config.yaml text.
 * Rejects unsupported configs (assertSupported), so nothing unsupported is
 * ever committed as a campaign's config.
 */
export function configToYaml(config: CampaignConfig): string {
  assertSupported(config);
  const { campaign: c, source: s, validation: v, locking: l } = config;
  const images = s.images.length
    ? s.images.map((image) => `    - ${yamlStr(image)}\n`).join("")
    : "";
  const pieces = config.pieces
    .map((piece) => {
      const zones = piece.zones.length
        ? piece.zones
            .map(
              (z) =>
                `      - { surface: ${z.surface}, ulx: ${z.ulx}, uly: ${z.uly}, ` +
                `lrx: ${z.lrx}, lry: ${z.lry} }\n`,
            )
            .join("")
        : "";
      return (
        `  - id: ${yamlStr(piece.id)}\n` +
        `    kind: ${yamlStr(piece.kind)}\n` +
        (piece.preparation
          ? `    preparation: ${yamlStr(piece.preparation)}\n`
          : "") +
        `    path: ${yamlStr(piece.path)}\n` +
        (piece.encoding ? `    encoding: ${yamlStr(piece.encoding)}\n` : "") +
        `    zones:${zones ? `\n${zones}` : " []\n"}` +
        `    header:\n` +
        `      title: ${yamlStr(piece.header.title)}\n` +
        `      composer: ${yamlStr(piece.header.composer)}\n`
      );
    })
    .join("");
  return (
    `schema_version: ${config.schema_version}\n` +
    `campaign:\n` +
    `  name: ${yamlStr(c.name)}\n` +
    `  title: ${yamlStr(c.title)}\n` +
    `  description: ${yamlStr(c.description)}\n` +
    `  instigator: ${yamlStr(c.instigator)}\n` +
    `  repo_id: ${c.repo_id}\n` +
    `  language: ${yamlStr(c.language)}\n` +
    `  license: ${yamlStr(c.license)}\n` +
    `automation:\n` +
    `  central_repository: ${yamlStr(config.automation.central_repository)}\n` +
    `  ref: ${yamlStr(config.automation.ref)}\n` +
    `  path: ${yamlStr(config.automation.path)}\n` +
    `source:\n` +
    `  kind: ${yamlStr(s.kind)}\n` +
    `  images:${images ? `\n${images}` : " []\n"}` +
    `  header:\n` +
    `    title: ${yamlStr(s.header.title)}\n` +
    `    composer: ${yamlStr(s.header.composer)}\n` +
    `    publisher: ${yamlStr(s.header.publisher)}\n` +
    `    date: ${yamlStr(s.header.date)}\n` +
    `  rights_acknowledged: ${yamlStr(s.rights_acknowledged)}\n` +
    `pieces:\n${pieces}` +
    `fragmentation:\n` +
    `  strategy: ${yamlStr(config.fragmentation.strategy)}\n` +
    `  division: ${yamlStr(config.fragmentation.division)}\n` +
    `validation:\n` +
    `  required_validations: ${v.required_validations}\n` +
    `  pass_threshold: ${v.pass_threshold}\n` +
    (v.allow_self_validation ? `  allow_self_validation: true\n` : "") +
    `locking:\n` +
    `  stale_after_minutes: ${l.stale_after_minutes}\n` +
    `  max_claims_per_person: ${l.max_claims_per_person}\n`
  );
}

const taskId = (n: number): string => `T${String(n).padStart(4, "0")}`;
const preTaskId = (n: number): string => `P${String(n).padStart(4, "0")}`;

/**
 * Per piece, the 1-based page numbers carrying at least one measure — the pages
 * that become their own encoding task. Keyed by piece id.
 */
export type PieceSurfaces = Record<string, number[]>;

/**
 * The pages a piece is split by: measured pages, else every page it
 * covers. Both are the piece's own surface numbers, counted from 1 at its first
 * covered page, since config zones carry the source's page numbers.
 */
function surfacesFor(piece: ConfigPiece, surfaces?: PieceSurfaces): number[] {
  const measured = surfaces?.[piece.id];
  if (measured) return [...measured].sort((a, b) => a - b);
  const covered = new Set(piece.zones.map((zone) => zone.surface));
  return [...covered].map((_, i) => i + 1);
}

/** What the task plan reads of a config: its pieces and, optionally, its
    division ('page' when absent). */
export type PlanConfig = Pick<CampaignConfig, "pieces"> & {
  fragmentation?: Pick<CampaignConfig["fragmentation"], "division">;
};

/** One planned task: the row pair the task and state tables each emit for it. */
export interface PlannedTask {
  id: string;
  fragment: string;
  locator: string;
  dependsOn: string;
}

/**
 * The campaign's tasks, in table order.
 *
 * A piece opens with its measure-correction pre-task (DESIGN.md §7a, locator
 * `measure-zones`) covering measure boxes and numbers, page/system breaks and
 * movement boundaries — or, when prepared by OMR, with its layout pre-task
 * (locator `omr-layout`), which covers staff boxes and instrument names as
 * well and whose measures come from the layout model rather than from
 * detection at creation.
 *
 * A piece that starts from an uploaded encoding (`encoding`) gets an
 * encoding-alignment pre-task (locator `encoding-align`) right after its
 * measure task.
 *
 * A piece prepared by measure detection then gets its score-setup pre-task
 * (locator `score-setup`), delivering the piece's initial score definition —
 * staves with their clefs and instrument labels, key signature and meter; its
 * submission rebuilds the file and regenerates every measure body for that
 * definition, which is why encoding waits for it. After an alignment the
 * setup starts from the encoding's score definition.
 *
 * The encoding is split into one task per page carrying measures (locator
 * `surface-N`, matching that page's `<pb>`), each depending on the last
 * pre-task. A piece with no measured pages gets a single whole-file encoding
 * task.
 *
 * A piece prepared as 'omr-instruments' has no score-setup pre-task: its
 * layout pre-task names the instruments, and the first page task checks the
 * score definition before encoding. That first page task depends on the
 * layout pre-task and every later page task on the first page task.
 *
 * In a campaign divided by segment (`fragmentation.division` 'segment') a
 * piece gets its measure-correction pre-task and a segmentation pre-task
 * (locator `segmentation`) that depends on it, and nothing else: the score
 * definition, repeats and endings, and encoding tasks of its segments are
 * planned when the segmentation is accepted (planSegmentTasks,
 * campaign-plan.ts).
 *
 * Task numbers and pre-task numbers each run continuously across pieces, so
 * every id is unique campaign-wide. Both tables are rendered from this one
 * plan so they cannot fall out of step.
 */
export function planTasks(
  config: PlanConfig,
  surfaces?: PieceSurfaces,
): PlannedTask[] {
  const planned: PlannedTask[] = [];
  let tasks = 0;
  let preTasks = 0;
  const bySegment = config.fragmentation?.division === "segment";
  for (const piece of config.pieces) {
    const pre = preTaskId(++preTasks);
    const locator = usesOmr(piece.preparation) ? "omr-layout" : "measure-zones";
    planned.push({ id: pre, fragment: piece.path, locator, dependsOn: "" });
    if (bySegment) {
      planned.push({
        id: preTaskId(++preTasks),
        fragment: piece.path,
        locator: "segmentation",
        dependsOn: pre,
      });
      continue;
    }
    let opening = pre;
    if (piece.encoding) {
      opening = preTaskId(++preTasks);
      planned.push({
        id: opening,
        fragment: piece.path,
        locator: "encoding-align",
        dependsOn: pre,
      });
    }
    if (piece.preparation !== "omr-instruments") {
      const setup = preTaskId(++preTasks);
      planned.push({
        id: setup,
        fragment: piece.path,
        locator: "score-setup",
        dependsOn: opening,
      });
      opening = setup;
    }
    const pages = surfacesFor(piece, surfaces);
    if (pages.length === 0) {
      planned.push({
        id: taskId(++tasks),
        fragment: piece.path,
        locator: "",
        dependsOn: opening,
      });
    } else {
      const first = taskId(tasks + 1);
      for (const [i, page] of pages.entries()) {
        planned.push({
          id: taskId(++tasks),
          fragment: piece.path,
          locator: `surface-${page}`,
          dependsOn:
            piece.preparation === "omr-instruments" && i > 0 ? first : opening,
        });
      }
    }
  }
  return planned;
}

/**
 * Build the task table: for every planned task a task row (empty subtask_id)
 * and one validation subtask S0001. Empty locators address the whole fragment;
 * allow/blocklists are open. A page task's PR is joined back into its piece's
 * score by page (mei-page-splice.ts).
 */
export function buildTaskCsv(
  config: PlanConfig,
  surfaces?: PieceSurfaces,
): string {
  const lines = [csvRow(TASK_COLUMNS)];
  for (const { id, fragment, locator, dependsOn } of planTasks(
    config,
    surfaces,
  )) {
    lines.push(csvRow([id, "", fragment, locator, "", "", dependsOn]));
    lines.push(csvRow([id, "S0001", fragment, locator, "", "", ""]));
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Build the initial state table: task rows start at encoding_required,
 * validation subtasks at pending, with empty validate_status_1…n cells. Its
 * rows mirror buildTaskCsv one-for-one.
 */
export function buildStateCsv(
  config: PlanConfig & Pick<CampaignConfig, "validation">,
  surfaces?: PieceSurfaces,
): string {
  const count = config.validation?.required_validations ?? 0;
  const validationCols = Array.from(
    { length: count },
    (_, i) => `validate_status_${i + 1}`,
  );
  const empty = validationCols.map(() => "");
  const lines = [csvRow([...STATE_BASE_COLUMNS, ...validationCols])];
  for (const { id } of planTasks(config, surfaces)) {
    lines.push(csvRow([id, "", "encoding_required", "", "", ...empty]));
    lines.push(csvRow([id, "S0001", "pending", "", "", ...empty]));
  }
  return `${lines.join("\n")}\n`;
}

/** Build the initial lock table: header only. */
export function buildLockCsv(): string {
  return `${csvRow(LOCK_COLUMNS)}\n`;
}

/** Build the initial history table: header only. */
export function buildHistoryCsv(): string {
  return `${csvRow(HISTORY_COLUMNS)}\n`;
}

/** Build the initial comment table: header only. */
export function buildCommentCsv(): string {
  return `${csvRow(COMMENT_COLUMNS)}\n`;
}
