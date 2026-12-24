// Tracking-table (de)serialisation for the five tables (task / state / lock
// / history / comment), all keyed by (task_id, subtask_id): a row with an EMPTY
// subtask_id addresses the whole task (the unit of encoding), a row with a
// subtask_id addresses one validation portion. Pure functions: CSV text in,
// plain objects out (and back) — plus the scalar readers for config.yaml and
// the id → login resolution both the campaign page and the stats layer use. No
// GitHub client of its own, no filesystem.
//
// Table layouts are defined in DESIGN.md §5. The five base state columns are
// fixed; everything after them is a validation cell (validate_status_1…n), so
// `required_validations` is just their count.

import type { MeasureAnchor } from "./editor-units.ts";

/** A task-definition row from task.csv. */
export interface TaskRow {
  task_id: string;
  subtask_id: string;
  fragment: string;
  locator: string;
  /** Reserved for a future per-task claim policy; written empty, not yet enforced. */
  allowlist: string;
  /** Reserved for a future per-task claim policy; written empty, not yet enforced. */
  blocklist: string;
  /**
   * The task_ids that must be completed before this task can be claimed,
   * separated by a space; empty = none.
   */
  depends_on: string;
}

/** The task ids of a `depends_on` cell. */
export const dependenciesOf = (dependsOn: string | undefined): string[] =>
  (dependsOn ?? "").split(" ").filter(Boolean);

/** A lock row from lock.csv. */
export interface LockRow {
  task_id: string;
  subtask_id: string;
  /** The GitHub numeric account id (as a string) of who holds the lock. */
  user_id: string;
  timestamp: string;
  kind: string;
  /** ISO-8601 time at which the reaper releases the lock. */
  expires: string;
}

/**
 * An append-only history row from history.csv. `command`, `version` and
 * `input` record the app command behind the event, when there was one: the
 * command's id, its version, and its input as JSON. They stay empty for events
 * that arrived without a command envelope (hand-opened PRs, scheduled reaps).
 * `pr` is the number of the pull request the row decides, empty for events
 * that are no pull request.
 */
export interface HistoryRow {
  timestamp: string;
  task_id: string;
  subtask_id: string;
  /** The GitHub numeric account id (as a string) of who caused the event. */
  user_id: string;
  action: string;
  outcome: string;
  detail: string;
  command?: string;
  version?: string;
  input?: string;
  pr?: string;
}

/**
 * A comment row from comment.csv: the campaign's comment log. A `fail`
 * comment is the mandatory explanation of a fail validation; `comment`
 * and `reply` carry the discussion. A discussion comment with an empty
 * task_id belongs to the campaign rather than a task. Comments are anchored to
 * measures (page + measure range), not pixels, so they survive re-encoding.
 */
export interface CommentRow {
  /** Random id, assigned by the campaign automation. */
  comment_id: string;
  task_id: string;
  subtask_id: string;
  /** 'fail' | 'comment' | 'reply'. */
  kind: string;
  /** 1-based facsimile page the comment anchors to; '' = unanchored. */
  page: string;
  measure_start: string;
  measure_end: string;
  /** The GitHub numeric account id (as a string) of the comment's author. */
  author_id: string;
  timestamp: string;
  /** 'true' once resolved; '' while open. */
  resolved: string;
  /** comment_id of the comment this replies to; '' for top-level comments. */
  parent_id: string;
  body: string;
  /** The piece's score path a campaign comment's measure anchor refers to;
   *  '' on task comments, whose task names the piece. */
  fragment: string;
}

/**
 * A state.csv row, keyed by column name. The base columns are always present;
 * the validation columns (validate_status_1…n) are reached via the index
 * signature and are only meaningful on subtask rows.
 */
export interface StateRow {
  task_id: string;
  subtask_id: string;
  status: string;
  /** The GitHub numeric account id (as a string) of who submitted the encoding. */
  encoder: string;
  encoded_at: string;
  [column: string]: string;
}

/** A parsed state table: the header, the validate_status_* slice, the keyed rows. */
export interface ParsedState {
  header: string[];
  validationColumns: string[];
  rows: StateRow[];
}

/** Repo paths of the campaign config and the five tracking tables. */
export const CONFIG_PATH = "config.yaml";
export const TASK_PATH = "tracking/task.csv";
export const STATE_PATH = "tracking/state.csv";
export const LOCK_PATH = "tracking/lock.csv";
export const HISTORY_PATH = "tracking/history.csv";
export const COMMENT_PATH = "tracking/comment.csv";

export const TASK_COLUMNS = [
  "task_id",
  "subtask_id",
  "fragment",
  "locator",
  "allowlist",
  "blocklist",
  "depends_on",
];
export const STATE_BASE_COLUMNS = [
  "task_id",
  "subtask_id",
  "status",
  "encoder",
  "encoded_at",
];
export const LOCK_COLUMNS = [
  "task_id",
  "subtask_id",
  "user_id",
  "timestamp",
  "kind",
  "expires",
];
export const HISTORY_COLUMNS = [
  "timestamp",
  "task_id",
  "subtask_id",
  "user_id",
  "action",
  "outcome",
  "detail",
  "command",
  "version",
  "input",
  "pr",
];
export const COMMENT_COLUMNS = [
  "comment_id",
  "task_id",
  "subtask_id",
  "kind",
  "page",
  "measure_start",
  "measure_end",
  "author_id",
  "timestamp",
  "resolved",
  "parent_id",
  "body",
  "fragment",
];

// RFC-4180 field: quote only when it contains a comma, quote or newline.
function csvField(value: unknown): string {
  const s = value == null ? "" : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** Serialise one CSV record (RFC-4180 quoting, no trailing newline). */
export const csvRow = (fields: unknown[]): string =>
  fields.map(csvField).join(",");

/** Parse CSV text into an array of rows (each an array of string fields). */
export function parseCsv(text: string): string[][] {
  if (text.startsWith("\uFEFF")) text = text.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        inQuotes = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field);
      // A blank line is not a record — skip it rather than yielding [''].
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
      field = "";
    } else if (c !== "\r") {
      field += c;
    }
  }
  // Flush a trailing record only if the file didn't end on a newline.
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// Object rows from CSV text, keyed by the given column names.
function parseRows<T>(text: string, columns: string[]): T[] {
  return parseCsv(text)
    .slice(1)
    .map(
      (cells) =>
        Object.fromEntries(columns.map((col, i) => [col, cells[i] ?? ""])) as T,
    );
}

/** Parse task.csv into task/subtask definition rows. */
export function parseTaskCsv(text: string): TaskRow[] {
  return parseRows<TaskRow>(text, TASK_COLUMNS);
}

/** Serialise task rows back to task.csv text (header + one line per row). */
export function serializeTaskCsv(rows: TaskRow[]): string {
  const lines = [
    csvRow(TASK_COLUMNS),
    ...rows.map((r) => csvRow(TASK_COLUMNS.map((c) => r[c as keyof TaskRow]))),
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * Parse state.csv. Returns { header, validationColumns, rows } where each row
 * is an object keyed by column name. validationColumns is the
 * validate_status_1…n slice.
 */
export function parseStateCsv(text: string): ParsedState {
  const all = parseCsv(text);
  const header = all[0] ?? [];
  const validationColumns = header.slice(STATE_BASE_COLUMNS.length);
  const rows = all
    .slice(1)
    .map(
      (cells) =>
        Object.fromEntries(
          header.map((col, i) => [col, cells[i] ?? ""]),
        ) as StateRow,
    );
  return { header, validationColumns, rows };
}

/** Serialise a parsed state table ({ header, rows }) back to state.csv text. */
export function serializeStateCsv({
  header,
  rows,
}: Pick<ParsedState, "header" | "rows">): string {
  const lines = [
    csvRow(header),
    ...rows.map((r) => csvRow(header.map((col) => r[col] ?? ""))),
  ];
  return `${lines.join("\n")}\n`;
}

/** Parse lock.csv into lock rows. */
export function parseLockCsv(text: string): LockRow[] {
  return parseRows<LockRow>(text, LOCK_COLUMNS);
}

/** Serialise lock rows back to lock.csv text (header + one line per row). */
export function serializeLockCsv(rows: LockRow[]): string {
  const lines = [
    csvRow(LOCK_COLUMNS),
    ...rows.map((r) => csvRow(LOCK_COLUMNS.map((c) => r[c as keyof LockRow]))),
  ];
  return `${lines.join("\n")}\n`;
}

/** Parse history.csv into history rows. */
export function parseHistoryCsv(text: string): HistoryRow[] {
  return parseRows<HistoryRow>(text, HISTORY_COLUMNS);
}

/** Append rows to history.csv text (append-only — existing lines are kept verbatim). */
export function appendHistory(text: string, rows: HistoryRow[]): string {
  const base =
    text === ""
      ? `${csvRow(HISTORY_COLUMNS)}\n`
      : text.endsWith("\n")
        ? text
        : `${text}\n`;
  return (
    base +
    rows
      .map(
        (r) =>
          `${csvRow(HISTORY_COLUMNS.map((c) => r[c as keyof HistoryRow]))}\n`,
      )
      .join("")
  );
}

/** Parse comment.csv into comment rows. */
export function parseCommentCsv(text: string): CommentRow[] {
  return parseRows<CommentRow>(text, COMMENT_COLUMNS);
}

/** Serialise comment rows back to comment.csv text (header + one line per row). */
export function serializeCommentCsv(rows: CommentRow[]): string {
  const lines = [
    csvRow(COMMENT_COLUMNS),
    ...rows.map((r) =>
      csvRow(COMMENT_COLUMNS.map((c) => r[c as keyof CommentRow])),
    ),
  ];
  return `${lines.join("\n")}\n`;
}

/** Append rows to comment.csv text (existing lines are kept verbatim). */
export function appendComments(text: string, rows: CommentRow[]): string {
  const base =
    text === ""
      ? `${csvRow(COMMENT_COLUMNS)}\n`
      : text.endsWith("\n")
        ? text
        : `${text}\n`;
  return (
    base +
    rows
      .map(
        (r) =>
          `${csvRow(COMMENT_COLUMNS.map((c) => r[c as keyof CommentRow]))}\n`,
      )
      .join("")
  );
}

/** The row addressing (task_id, subtask_id), or undefined. */
export function findRow<T extends { task_id: string; subtask_id: string }>(
  rows: T[],
  task_id: string,
  subtask_id: string,
): T | undefined {
  return rows.find((r) => r.task_id === task_id && r.subtask_id === subtask_id);
}

/**
 * True if a validate_status cell holds a pass verdict (`pass|<uid>|<ts>`).
 * A fail verdict is no cell value: it resets the task's cells.
 */
export function isPassVerdict(cell: string): boolean {
  return /^pass\|[^|]+\|[^|]+$/.test(cell);
}

/**
 * A top-level-or-nested scalar from config.yaml by key, without a YAML parser:
 * the first `key: value` line wins. Double-quoted values decode via JSON
 * string syntax (how configToYaml writes them); bare values lose trailing
 * comments. '' when absent or malformed.
 */
export function configString(yaml: string | null, key: string): string {
  const value =
    new RegExp(`^\\s*${key}:\\s*(.+?)\\s*$`, "m").exec(yaml ?? "")?.[1] ?? "";
  if (value.startsWith('"')) {
    try {
      const parsed = JSON.parse(value);
      return typeof parsed === "string" ? parsed : "";
    } catch {
      return "";
    }
  }
  return value.replace(/\s+#.*$/, "").trim();
}

/** A piece of the campaign as the app addresses it: its score and its name. */
export interface PieceRef {
  id: string;
  /** Repo path of the piece's MEI — the `fragment` its tasks address. */
  path: string;
  /** The piece's header title; '' when unset. */
  title: string;
  /** How the piece is prepared ('measure-detection', 'omr-instruments'); absent when the config states none. */
  preparation?: string;
}

/** The text of each piece entry in config.yaml, in config order: the
    indented lines under `pieces:`, split on their entries. */
export function configPieceEntries(yaml: string | null): string[] {
  const block =
    /^pieces:[^\S\n]*\n((?:[ \t].*\n?)*)/m.exec(yaml ?? "")?.[1] ?? "";
  return block.split(/^ {2}- /m).slice(1);
}

/**
 * The pieces from config.yaml, in config order, read the same way as
 * configString: the indented lines under `pieces:`, split on their entries.
 * Entries without a path are skipped, having no score to address.
 */
export function configPieces(yaml: string | null): PieceRef[] {
  const pieces: PieceRef[] = [];
  for (const entry of configPieceEntries(yaml)) {
    const path = configString(entry, "path");
    // The only `title:` in an entry is its header's.
    if (path) {
      const preparation = configString(entry, "preparation");
      pieces.push({
        id: configString(entry, "id"),
        path,
        title: configString(entry, "title"),
        ...(preparation ? { preparation } : {}),
      });
    }
  }
  return pieces;
}

/** A rectangle in a page image's own pixels. */
export interface PageRegion {
  ulx: number;
  uly: number;
  lrx: number;
  lry: number;
}

/**
 * The regions of the piece at `path` per page of its score, from config.yaml.
 * `pageImages` are the repository paths of the score's page images in score
 * order (null where unknown); a region on source page n (1-based) belongs to
 * the score page showing `source.images[n - 1]`. A page without regions gets
 * an empty list, as do all pages of a piece without regions.
 */
/** A zone of a piece entry in config.yaml, as written: its source page
    (1-based, of `source.images`) and its box. */
export interface ConfigZone extends PageRegion {
  surface: number;
}

/** The zones of one piece entry (configPieceEntries), in written order. */
export function configEntryZones(entry: string): ConfigZone[] {
  const zone =
    /\{\s*surface:\s*(\d+),\s*ulx:\s*(-?\d+),\s*uly:\s*(-?\d+),\s*lrx:\s*(-?\d+),\s*lry:\s*(-?\d+)\s*\}/g;
  return [...entry.matchAll(zone)].map((m) => {
    const [surface, ulx, uly, lrx, lry] = m.slice(1).map(Number);
    return { surface, ulx, uly, lrx, lry };
  });
}

/** A list under `source:` in config.yaml, one `    - "value"` line each. */
const configSourceList = (yaml: string, key: "images" | "iiif"): string[] =>
  (
    new RegExp(`^ {2}${key}:[^\\S\\n]*\\n((?: {4}- .*\\n?)*)`, "m").exec(
      yaml,
    )?.[1] ?? ""
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => configString(line.replace(/^\s*- /, "v: "), "v"));

/**
 * The address of the IIIF image each page was fetched from (source.iiif, one
 * per entry of source.images), null for an uploaded one and in a campaign that
 * keeps none. `pageImages` are the repository paths of the page images, null
 * where unknown.
 */
export function configPageAddresses(
  yaml: string | null,
  pageImages: (string | null)[],
): (string | null)[] {
  const images = configSourceList(yaml ?? "", "images");
  const addresses = configSourceList(yaml ?? "", "iiif");
  return pageImages.map(
    (path) => (path && addresses[images.indexOf(path)]) || null,
  );
}

export function configPieceRegions(
  yaml: string | null,
  path: string,
  pageImages: (string | null)[],
): PageRegion[][] {
  const text = yaml ?? "";
  const images = configSourceList(text, "images");
  const entry = configPieceEntries(text).find(
    (e) => configString(e, "path") === path,
  );
  const regions = pageImages.map((): PageRegion[] => []);
  for (const { surface, ...box } of configEntryZones(entry ?? "")) {
    const page = pageImages.indexOf(images[surface - 1] ?? null);
    if (page >= 0) regions[page].push(box);
  }
  return regions;
}

/** Fragment path → the piece's preparation, for the pieces that state one. */
export type PiecePreparations = Record<string, string>;

export function piecePreparationsOf(pieces: PieceRef[]): PiecePreparations {
  const preparations: PiecePreparations = {};
  for (const p of pieces)
    if (p.preparation) preparations[p.path] = p.preparation;
  return preparations;
}

/** Fragment path → piece display name, for task titles. */
export type PieceNames = Record<string, string>;

/** The display name of each piece (header title, else id), keyed by its path. */
export function pieceNamesOf(pieces: PieceRef[]): PieceNames {
  const names: PieceNames = {};
  for (const p of pieces) {
    const name = pieceLabel(p);
    if (name) names[p.path] = name;
  }
  return names;
}

/** A piece id for display: the wizard's numbered ids (piece-01) as "Piece 1". */
export const pieceIdLabel = (id: string): string => {
  const numbered = /^piece-(\d+)$/.exec(id);
  return numbered ? `Piece ${Number(numbered[1])}` : id;
};

/** A piece's display name: its title, or its id when it has none. */
export const pieceLabel = (p: { title: string; id: string }): string =>
  p.title || pieceIdLabel(p.id);

/** Display titles longer than this are shortened (clipTitle). */
export const TITLE_MAX = 40;

/** A title cut to at most `max` characters at a word boundary, with an
    ellipsis; a title that fits is returned unchanged. */
export function clipTitle(title: string, max = TITLE_MAX): string {
  if (title.length <= max) return title;
  const cut = title.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  const head = space >= max / 2 ? cut.slice(0, space) : cut;
  return `${head.replace(/[\s.,;:!?–-]+$/, "")}…`;
}

/** The colour zone (1–8) of the piece at `index` in config order. */
export const pieceZone = (index: number): number => (index % 8) + 1;

/**
 * A version of the piece's score, from the campaign history: it changes with
 * every accepted submission on one of the piece's tasks, the only change to
 * a score once the campaign exists.
 */
export function scoreVersion(
  history: HistoryRow[],
  taskDefs: TaskRow[],
  fragment: string,
): string {
  const tasks = new Set(
    taskDefs.filter((t) => t.fragment === fragment).map((t) => t.task_id),
  );
  return String(
    history.filter(
      (h) =>
        h.action === "submit_encoding" &&
        h.outcome === "accepted" &&
        tasks.has(h.task_id),
    ).length,
  );
}

/** A comment's anchor; a missing or unreadable measure number reads as -1, no
    measure's number. */
export function commentAnchor(c: CommentRow): MeasureAnchor {
  const measure = (v: string) =>
    v && Number.isFinite(Number(v)) ? Number(v) : -1;
  return {
    page: Number(c.page),
    m1: measure(c.measure_start),
    m2: measure(c.measure_end || c.measure_start),
  };
}

/** Whether `anchor` marks the measures the comment names; false for a comment
    that names none. */
export function marksComment(
  anchor: MeasureAnchor | null,
  c: CommentRow,
): boolean {
  if (!anchor || !c.measure_start) return false;
  const own = commentAnchor(c);
  return (
    own.page === anchor.page && own.m1 === anchor.m1 && own.m2 === anchor.m2
  );
}

/** locking.stale_after_minutes when config.yaml does not set it. */
export const DEFAULT_STALE_MINUTES = 1440;

/** locking.max_claims_per_person when config.yaml does not set it. */
export const DEFAULT_MAX_CLAIMS = 10;

/** A positive-integer scalar from config.yaml by key, or `fallback`. */
export function configNumber(
  yaml: string | null,
  key: string,
  fallback: number,
): number {
  const n = Number(
    new RegExp(`^\\s*${key}:\\s*(\\d+)`, "m").exec(yaml ?? "")?.[1],
  );
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** A boolean scalar from config.yaml by key; false unless the value is `true`. */
export function configFlag(yaml: string | null, key: string): boolean {
  return configString(yaml, key) === "true";
}

/**
 * validation.pass_threshold from config.yaml: how many pass verdicts complete
 * a subtask. Defaults to the full slot count and is capped by it — a threshold
 * above the number of slots could never be met. 0 without slots: the campaign's
 * tasks get no reviews.
 */
export function passThresholdOf(
  yaml: string | null,
  validationSlots: number,
): number {
  return Math.min(
    configNumber(yaml, "pass_threshold", validationSlots),
    validationSlots,
  );
}

/**
 * Resolve every numeric account id the tables mention (encoders, lock
 * holders, history actors, comment authors, verdict authors) to its current
 * login via `getUserLogin` (memoised in the forge client). An id that can't
 * be resolved is omitted, so the UI falls back to showing the raw id.
 */
export async function resolveLogins(
  getUserLogin: (id: number) => Promise<string | null>,
  d: {
    rows: StateRow[];
    locks: LockRow[];
    history: HistoryRow[];
    comments: CommentRow[];
  },
): Promise<Record<string, string>> {
  const ids = new Set<string>();
  for (const r of d.rows) if (r.encoder) ids.add(r.encoder);
  for (const l of d.locks) if (l.user_id) ids.add(l.user_id);
  for (const h of d.history) if (h.user_id) ids.add(h.user_id);
  for (const c of d.comments) if (c.author_id) ids.add(c.author_id);
  for (const r of d.rows) {
    for (const cell of Object.values(r)) {
      if (isPassVerdict(cell)) ids.add(cell.split("|")[1]);
    }
  }
  const logins: Record<string, string> = {};
  await Promise.all(
    [...ids].map(async (id) => {
      const n = Number(id);
      if (!Number.isInteger(n) || n <= 0) return; // not a numeric id: leave as-is
      try {
        const login = await getUserLogin(n);
        if (login) logins[id] = login;
      } catch {
        // A failed lookup just falls back to the id in the UI.
      }
    }),
  );
  return logins;
}
