// The task projection: a pure projection of the tracking tables into per-task
// display state — status keys, validation slots and the viewer's next step.
// No authoritative state lives here — everything derives from task.csv,
// state.csv, lock.csv and config.yaml, so the projection re-derives on every
// table refresh. No Svelte, no GitHub.

import { isPassVerdict } from "./campaign-tables.ts";
import { claimRefusal, waitsFor, waitsForAll } from "./campaign-claim.ts";
import type {
  CommentRow,
  HistoryRow,
  TaskRow,
  StateRow,
  LockRow,
} from "./campaign-tables.ts";
import { segmentName } from "./mei-segments.ts";

/**
 * Numeric account id → current login. The tables key people by their stable
 * numeric id; the app resolves logins for display and passes them in. An
 * unresolved id falls back to showing the id itself.
 */
export type Logins = Record<string, string>;

/** The display handle for a stored user id: its login, or the id if unresolved. */
export const handle = (logins: Logins, id: string): string => logins[id] || id;

/** The tables (and config) the projection is derived from. */
export interface GraphData {
  taskDefs: TaskRow[];
  rows: StateRow[];
  validationColumns: string[];
  locks: LockRow[];
  passThreshold: number;
  /** validation.allow_self_validation from config.yaml: the encoder may validate their own work. */
  allowSelfValidation?: boolean;
  /** locking.stale_after_minutes from config.yaml: how long a claim holds. */
  claimMinutes?: number;
}

/** Status keys shared by node pills, chips and the tables view. */
export type StatusKey =
  | "completed"
  | "encoding_required"
  | "encoding"
  | "claimed"
  | "validation_required"
  | "pending"
  | "blocked"
  | "pass"
  | "review"
  | "open";

// The statuses state.csv holds on a task row.
const TASK_STATUSES = new Set<string>([
  "encoding_required",
  "validation_required",
  "completed",
]);

/** One validation slot on its task node. */
export interface NodeSlot {
  sub: string;
  slot: number;
  key: StatusKey;
  label: string;
  who: string;
  /** The slot is open and the encoding is in — it can be claimed for review. */
  claimable: boolean;
  /** The slot is open and the viewer may not review it: they encoded the
      task or already recorded a verdict on it. */
  needsAnother: boolean;
  /** The stored user id behind the slot (verdict author or lock holder); '' when open. */
  user: string;
  /** The verdict's or lock's timestamp; '' when open. */
  ts: string;
}

/** One task's projected display state. */
export interface TaskNode {
  task: string;
  kind: "pre" | "encode";
  statusKey: StatusKey;
  slots: NodeSlot[];
  passes: number;
  threshold: number;
  /** The viewer's next step (nextUpRank). */
  nextUp: boolean;
}

/**
 * Whether a task is a pre-task: measure correction (`measure-zones`), staff
 * layout (`staff-layout`) and staff naming (`staff-naming`) of a piece prepared
 * by OMR, segmentation (`segmentation`) or repeats and endings (`repeats`), all
 * in the zone editor; encoding alignment (`encoding-align`: an uploaded
 * encoding's measures placed in the corrected ones) in the alignment editor;
 * score definition of a movement (`scoredef-<xml:id>`: its staves, clefs, key
 * signatures and meters) in the setup editor. Encoding tasks (`segment-<xml:id>`) are not pre-tasks
 * and use mei-friend.
 */
export function isPreTask(locator: string): boolean {
  return preTaskKind(locator) !== null;
}

/** A task's work stage. */
export type WorkStage =
  | "score definition"
  | "measure correction"
  | "staff layout"
  | "staff naming"
  | "encoding alignment"
  | "segmentation"
  | "repeats and endings"
  | "encoding";

/** The kinds of pre-task, each keyed as in PRE_TASKS: the locator itself, or for
    the score definition of a movement what its locator starts with. */
export type PreTaskKind =
  | "measure-zones"
  | "staff-layout"
  | "staff-naming"
  | "encoding-align"
  | "segmentation"
  | "repeats"
  | "scoredef";

/** What the app knows of each kind of pre-task: the route segment of its own
    editor, its work stage, its name, what it asks for, briefly (the board's
    card) and in full (the task box), and what its review checks. */
const PRE_TASKS: Record<
  PreTaskKind,
  {
    route: "setup" | "zones" | "align";
    stage: WorkStage;
    name: string;
    brief: string;
    full: string;
    review: string;
  }
> = {
  "staff-layout": {
    route: "zones",
    stage: "staff layout",
    name: "Staff layout",
    brief: "Check the staff boxes and the grand staves on each page.",
    full: "Check the staff boxes on each page, then the grand staves, and correct the wrong ones.",
    review:
      "Check that every staff has one box and that grand staves are joined.",
  },
  "staff-naming": {
    route: "zones",
    stage: "staff naming",
    name: "Staff naming",
    brief: "Name the instrument of each staff.",
    full: "Name the instruments of the first system, then choose the instrument of every staff in the other systems.",
    review: "Check that every staff has the right instrument and part.",
  },
  "measure-zones": {
    route: "zones",
    stage: "measure correction",
    name: "Measure correction",
    brief: "Check the measure boxes on each page and correct the wrong ones.",
    full: "Check the measure boxes on each page and correct the wrong ones.",
    review:
      "Check that every measure has one box and that the numbers are right.",
  },
  "encoding-align": {
    route: "align",
    stage: "encoding alignment",
    name: "Encoding alignment",
    brief:
      "Check that each measure on the pages holds the right measure of the encoding, and correct the wrong ones.",
    full: "Check that each measure on the pages holds the right measure of the encoding, and correct the wrong ones.",
    review:
      "Check that each measure on the page holds the same music in the encoding.",
  },
  segmentation: {
    route: "zones",
    stage: "segmentation",
    name: "Segmentation",
    brief: "Mark where the movements and sections of the piece start.",
    full: "Mark where movements and sections start, and name them. Each segment is encoded as its own task.",
    review:
      "Check that every movement and section starts at the right measure.",
  },
  repeats: {
    route: "zones",
    stage: "repeats and endings",
    name: "Repeats and endings",
    brief: "Mark the barlines, repeats, endings and signs of the piece.",
    full: "Mark the barlines, repeats, endings and signs of the piece.",
    review:
      "Check that the barlines, repeats, endings and signs are those of the pages.",
  },
  scoredef: {
    route: "setup",
    stage: "score definition",
    name: "Score definition",
    brief:
      "Check or enter the movement's staves, clefs, key and time signature, and changes of key or time.",
    full: "Check or enter the movement's staves, clefs, key and time signature, and changes of key or time.",
    review:
      "Check that the staves, clefs, key signatures and time signatures are those of the pages.",
  },
};

/** The kind of pre-task a locator addresses; null for an encoding task's locator
    or any other. */
export function preTaskKind(locator: string): PreTaskKind | null {
  if (movementOfLocator(locator) !== null) return "scoredef";
  return locator !== "scoredef" && Object.hasOwn(PRE_TASKS, locator)
    ? (locator as PreTaskKind)
    : null;
}

/** What the app knows of the pre-task a locator addresses; null for any other. */
const preTaskOf = (locator: string) => {
  const kind = preTaskKind(locator);
  return kind ? PRE_TASKS[kind] : null;
};

/** What a pre-task asks for, briefly or in full; '' for any other locator. */
export function preTaskInstruction(locator: string, full = false): string {
  const pre = preTaskOf(locator);
  if (!pre) return "";
  return full ? pre.full : pre.brief;
}

/** What the review of a pre-task checks; '' for any other locator. */
export const preTaskReview = (locator: string): string =>
  preTaskOf(locator)?.review ?? "";

/** The app route segment a pre-task's own editor lives under. */
export function preTaskRoute(locator: string): string {
  return preTaskOf(locator)?.route ?? "zones";
}

/** The app route of a pre-task's own editor. */
export const preTaskHref = (
  campaign: string,
  locator: string,
  task: string,
): string => `/${campaign}/${preTaskRoute(locator)}/${task}`;

/** The full-screen review view of an encoding task. */
export const reviewViewHref = (campaign: string, task: string): string =>
  `/${campaign}/review/${task}`;

/** Where a review of the task happens: a pre-task's own editor, else the review view. */
export const reviewHref = (
  campaign: string,
  locator: string,
  task: string,
): string =>
  isPreTask(locator)
    ? preTaskHref(campaign, locator, task)
    : reviewViewHref(campaign, task);

/** The campaign page, with `task` open in its side panel when given. */
export const taskHref = (campaign: string, task?: string | null): string =>
  `/${encodeURIComponent(campaign)}${task ? `?task=${encodeURIComponent(task)}` : ""}`;

/** A task's work stage from its locator; a send-back returns the task to it. */
export const workStage = (locator: string): WorkStage =>
  preTaskOf(locator)?.stage ?? "encoding";

/** Where a task's work happens: mei-friend for an encoding, the pre-task's own page otherwise. */
export const workPlace = (locator: string): string =>
  isPreTask(locator) ? workStage(locator) : "mei-friend";

/**
 * The button label that claims a task: an encoding also opens mei-friend, a
 * different site, so its label says so.
 */
export const claimLabel = (locator: string): string =>
  isPreTask(locator)
    ? `Claim & open ${workStage(locator)}`
    : "Claim & open in mei-friend";

/** How long a claim of `minutes` holds, in words: "1 day", "36 hours". */
export function claimTerm(minutes: number): string {
  const [n, unit] =
    minutes % 1440 === 0
      ? [minutes / 1440, "day"]
      : minutes % 60 === 0
        ? [minutes / 60, "hour"]
        : [minutes, "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** What the viewer is about to do with a task: claim its encoding (or
    pre-task), continue the one they hold, claim a review, or continue it. */
export type TaskActionMode =
  | "claim"
  | "continue"
  | "claim-review"
  | "continue-review";

/** A task's main button: its label, its tooltip, where it leads and the
    stage whose colour it takes. */
export interface TaskAction {
  label: string;
  /** The label without the place, for a narrow row. */
  short: string;
  title: string;
  /** mei-friend (another site, opened by the editor command), a pre-task's own
      editor, or the review view. */
  target: "mei-friend" | "pre" | "review";
  stage: "enc" | "pre" | "review";
}

/**
 * The main button for `task` in `mode`, the same wherever a task is offered.
 * A pre-task is worked on and reviewed in its own editor; an encoding is worked
 * on in mei-friend. A claim's tooltip says how long it holds (`claimMinutes`).
 */
export function taskAction(
  task: {
    locator: string;
    pre: boolean;
    threshold: number;
    claimMinutes?: number;
  },
  mode: TaskActionMode,
): TaskAction {
  const place = workPlace(task.locator);
  const term = task.claimMinutes
    ? ` Reserved for you for ${claimTerm(task.claimMinutes)}. You can give it back at any time.`
    : "";
  if (mode === "claim-review")
    return {
      label: "Claim to review",
      short: "Claim to review",
      title: task.pre
        ? `Claims a review of this task and opens the ${place}.${term}`
        : `Claims a review of this task and opens the review.${term}`,
      target: task.pre ? "pre" : "review",
      stage: "review",
    };
  if (mode === "continue-review")
    return task.pre
      ? {
          label: "Continue review",
          short: "Continue",
          title: `Opens the ${place} to review the submitted work.`,
          target: "pre",
          stage: "review",
        }
      : {
          label: "Continue review",
          short: "Continue",
          title:
            "Opens the review view: score and facsimile side by side, with the Approve and Request changes buttons.",
          target: "review",
          stage: "review",
        };
  const claim = mode === "claim";
  const short = claim ? "Claim & open" : "Continue";
  if (task.pre)
    return {
      label: claim ? claimLabel(task.locator) : `Continue in ${place}`,
      short,
      title: claim
        ? `Claims this task and opens the ${place}.${term}`
        : `Opens the ${place} of the task you hold.`,
      target: "pre",
      stage: "pre",
    };
  return {
    label: claim ? claimLabel(task.locator) : "Continue in mei-friend",
    short,
    title: claim
      ? `Claims this task and opens the score in mei-friend.${term} On the first login there, GitHub asks for access to all your repositories, private ones too.`
      : `Opens the task you hold in mei-friend. Completing it there submits it${isReviewed(task) ? " for review" : ""}.`,
    target: "mei-friend",
    stage: "enc",
  };
}

/** The app page a task's button leads to; null for mei-friend, which the
    editor command opens. */
export function taskActionHref(
  campaign: string,
  task: { task: string; locator: string },
  action: TaskAction,
): string | null {
  if (action.target === "pre")
    return preTaskHref(campaign, task.locator, task.task);
  if (action.target === "review") return reviewViewHref(campaign, task.task);
  return null;
}

/**
 * How many pass verdicts complete a task: the per-subtask threshold times its
 * subtask count. A task without validation subtasks has a threshold of 0 — it
 * completes on its accepted submission, with no validation record.
 */
export const taskThreshold = (
  passThreshold: number,
  subtaskCount: number,
): number => passThreshold * subtaskCount;

/** Whether a task's submission is reviewed, from its threshold (taskThreshold). */
export const isReviewed = (task: { threshold: number }): boolean =>
  task.threshold > 0;

/** The locator of the encoding task of the larger segment with xml:id `id`. */
export const segmentLocator = (id: string): string => `segment-${id}`;

/** The segment's xml:id of an encoding-per-segment locator (`segment-<xml:id>`); null for any other. */
export function segmentOfLocator(locator: string): string | null {
  const m = /^segment-(.+)$/.exec(locator);
  return m ? m[1] : null;
}

/** The locator of the score definition task of the movement with xml:id `id`. */
export const definitionLocator = (id: string): string => `scoredef-${id}`;

/** The movement's xml:id (`<mdiv>`) of a score definition task's locator
    (`scoredef-<xml:id>`); null for any other. */
export function movementOfLocator(locator: string): string | null {
  const m = /^scoredef-(.+)$/.exec(locator);
  return m ? m[1] : null;
}

/** The xml:id of the part of the piece a task covers: an encoding's segment, or
    a score definition's movement; null for the whole piece. */
export const partOfLocator = (locator: string): string | null =>
  segmentOfLocator(locator) ?? movementOfLocator(locator);

/** Whether a task is planned when its piece's segmentation is accepted: the
    repeats and endings, a movement's score definition, and a segment's
    encoding. */
export const isSegmentTask = (locator: string): boolean =>
  locator === "repeats" ||
  movementOfLocator(locator) !== null ||
  segmentOfLocator(locator) !== null;

/** A segment's name from its xml:id (mei-segments.ts). */
export { segmentName };

/** Whether a locator addresses something: a segment or a pre-task. */
export const knownLocator = (locator: string): boolean =>
  segmentOfLocator(locator) !== null || isPreTask(locator);

/**
 * Whether the task table of a campaign is one of an earlier version of the app.
 * Every other campaign has a segmentation task, whose acceptance adds the tasks
 * of the segments.
 */
export const isOldCampaign = (tasks: Pick<TaskRow, "locator">[]): boolean =>
  tasks.length > 0 &&
  !tasks.some(
    ({ locator }) => locator === "segmentation" || isSegmentTask(locator),
  );

/** What is said of such a campaign, and of a task the app does not know. */
export const OLD_CAMPAIGN =
  "This campaign was created with an earlier version of the app and can no longer be opened.";

/** What the task asks for, from its locator. An encoding task is called
    "Encode" whether it starts from scratch or from a recognised draft. */
export function taskDescription(locator: string): string {
  return preTaskOf(locator)?.name ?? "Encode";
}

/** The name of the part of the piece a task covers ("Movement 2 · Section 1");
    '' for the whole piece. */
export function taskScope(locator: string): string {
  const part = partOfLocator(locator);
  return part === null ? "" : segmentName(part);
}

/** A task's name without its piece: description, then scope. */
export function taskName(locator: string): string {
  const scope = taskScope(locator);
  const description = taskDescription(locator);
  return scope ? `${description} · ${scope}` : description;
}

// ---------------------------------------------------------------------------
// Table lookups. The tables arrive as freshly parsed arrays on every refresh,
// so each index is built once per array (keyed on array identity) and every
// lookup after it is O(1). The contract this relies on: parsed table arrays
// are replaced, never mutated in place.

const defIndexes = new WeakMap<TaskRow[], Map<string, TaskRow>>();
function taskDefIndex(defs: TaskRow[]): Map<string, TaskRow> {
  let index = defIndexes.get(defs);
  if (!index) {
    index = new Map();
    for (const t of defs) if (t.subtask_id === "") index.set(t.task_id, t);
    defIndexes.set(defs, index);
  }
  return index;
}

const stateIndexes = new WeakMap<
  StateRow[],
  { main: Map<string, StateRow>; subs: Map<string, StateRow[]> }
>();
function stateIndex(rows: StateRow[]) {
  let index = stateIndexes.get(rows);
  if (!index) {
    index = { main: new Map(), subs: new Map() };
    for (const r of rows) {
      if (r.subtask_id === "") index.main.set(r.task_id, r);
      else {
        const list = index.subs.get(r.task_id);
        if (list) list.push(r);
        else index.subs.set(r.task_id, [r]);
      }
    }
    stateIndexes.set(rows, index);
  }
  return index;
}

const lockIndexes = new WeakMap<LockRow[], Map<string, LockRow[]>>();
function lockIndex(locks: LockRow[]): Map<string, LockRow[]> {
  let index = lockIndexes.get(locks);
  if (!index) {
    index = new Map();
    for (const l of locks) {
      const key = `${l.task_id}|${l.subtask_id}|${l.kind}`;
      const list = index.get(key);
      if (list) list.push(l);
      else index.set(key, [l]);
    }
    lockIndexes.set(locks, index);
  }
  return index;
}

const taskDef = (d: GraphData, task: string) =>
  taskDefIndex(d.taskDefs).get(task);
const taskState = (d: GraphData, task: string) =>
  stateIndex(d.rows).main.get(task);
const subRowsOf = (d: GraphData, task: string) =>
  stateIndex(d.rows).subs.get(task) ?? [];

const encodingLock = (d: GraphData, task: string) =>
  lockIndex(d.locks).get(`${task}||encoding`)?.[0];
// Table order is preserved per key, which the slot assignment relies on.
const validationLocks = (d: GraphData, task: string, sub: string) =>
  lockIndex(d.locks).get(`${task}|${sub}|validation`) ?? [];

/**
 * Whether `viewer` may claim the task (`sub` '') or a review of its subtask
 * `sub` now, by the rule the campaign automation decides claims with.
 */
export function canClaim(
  d: GraphData,
  viewer: string,
  task: string,
  sub = "",
): boolean {
  return (
    viewer !== "" &&
    claimRefusal({
      tasks: d.taskDefs,
      state: d,
      locks: d.locks,
      intent: {
        task_id: task,
        subtask_id: sub,
        kind: sub ? "validation" : "encoding",
      },
      author: viewer,
      allowSelfValidation: d.allowSelfValidation,
      passThreshold: d.passThreshold,
    }) === null
  );
}

/** The incomplete task this task waits for (task.csv depends_on), or ''. */
export const blockedBy = (d: GraphData, task: string): string =>
  waitsFor(taskDef(d, task)?.depends_on, (t) => taskState(d, t)?.status);

/** All incomplete tasks this task waits for (task.csv depends_on), in order. */
export const blockedByAll = (d: GraphData, task: string): string[] =>
  waitsForAll(taskDef(d, task)?.depends_on, (t) => taskState(d, t)?.status);

const isEncoded = (status: string) =>
  status === "validation_required" || status === "completed";

const cellsOf = (d: GraphData, row: StateRow) =>
  d.validationColumns.map((c) => row[c] ?? "");
const passesOf = (d: GraphData, row: StateRow) =>
  cellsOf(d, row).filter(isPassVerdict).length;

// Validation locks do not carry a slot number. Assign them in table order to
// the still-empty validation cells, which is the same order submissions fill.
const validationLockForSlot = (d: GraphData, row: StateRow, slot: number) => {
  const cells = cellsOf(d, row);
  if (cells[slot] !== "") return undefined;
  const emptyIndex = cells.slice(0, slot).filter((cell) => cell === "").length;
  return validationLocks(d, row.task_id, row.subtask_id)[emptyIndex];
};

const nextUnreservedSlot = (d: GraphData, row: StateRow): number =>
  cellsOf(d, row).findIndex(
    (cell, slot) => cell === "" && !validationLockForSlot(d, row, slot),
  );

// Whether `viewer` already recorded a pass on this subtask row. One
// verdict per person (unless self-validation is allowed), matching checkClaim.
const hasVerdictBy = (d: GraphData, row: StateRow, viewer: string): boolean =>
  cellsOf(d, row).some(
    (cell) => isPassVerdict(cell) && cell.split("|")[1] === viewer,
  );

// The main node's status key: blocked wins, then a held encoding lock, then
// the state.csv status itself. A claimed facsimile pre-task (measure
// correction) reads as 'claimed' rather than 'encoding' — the work is a
// correction on the facsimile, not an encoding pass.
function mainStatusKey(d: GraphData, task: string): StatusKey {
  if (blockedBy(d, task)) return "blocked";
  const status = taskState(d, task)?.status ?? "pending";
  if (status === "encoding_required" && encodingLock(d, task)) {
    return isPreTask(taskDef(d, task)?.locator ?? "") ? "claimed" : "encoding";
  }
  if (TASK_STATUSES.has(status)) return status as StatusKey;
  return "pending";
}

/** One validation slot's derived display state. */
interface SlotState {
  key: StatusKey;
  sub: string;
  user: string;
  ts: string;
  needsAnother?: boolean;
}

// The slot's state from its validate_status cell: a pass renders solid,
// active locks occupy separate empty slots, and the rest are open.
// `viewer` tailors the open-slot text: the encoder — and a validator who
// already recorded a verdict on the subtask — sees that another volunteer is
// needed rather than a claim prompt.
function slotState(
  d: GraphData,
  row: StateRow,
  slot: number,
  viewer = "",
  logins: Logins = {},
): SlotState {
  const cell = cellsOf(d, row)[slot] ?? "";
  if (isPassVerdict(cell)) {
    const [, user, ts] = cell.split("|");
    return {
      key: "pass",
      sub: `@${handle(logins, user)} · approved`,
      user,
      ts,
    };
  }
  if (cell !== "") {
    return {
      key: "pending",
      sub: "invalid review data",
      user: "",
      ts: "",
    };
  }
  const lock = validationLockForSlot(d, row, slot);
  if (lock) {
    return {
      key: "review",
      sub: `@${handle(logins, lock.user_id)} · in review`,
      user: lock.user_id,
      ts: lock.timestamp,
    };
  }
  const taskStatus = taskState(d, row.task_id);
  const waiting = !isEncoded(taskStatus?.status ?? "");
  const locator = taskDef(d, row.task_id)?.locator ?? "";
  // The slot needs someone else: the viewer encoded the task or already
  // recorded a verdict on this subtask (unless self-validation is allowed).
  const needsAnother =
    viewer !== "" &&
    !d.allowSelfValidation &&
    (taskStatus?.encoder === viewer || hasVerdictBy(d, row, viewer));
  return {
    key: "open",
    sub: waiting
      ? `waiting for ${workStage(locator)}`
      : needsAnother
        ? "open — needs another volunteer"
        : "open — claim to review",
    user: "",
    ts: "",
    needsAnother,
  };
}

/** What the campaign has recorded besides the tables' state. */
export interface TaskLog {
  comments: CommentRow[];
  history: HistoryRow[];
}

// Where a task the viewer can act on stands among those offered as their next
// step, the lowest first: work they hold, their own submission sent back with a
// change request, any other task, and last an open task they requested changes
// on themselves. The state table no longer names who submitted a task that was
// sent back; the history does.
function nextUpRank(
  task: string,
  viewer: string,
  { held, open }: { held: boolean; open: boolean },
  { comments, history }: TaskLog,
): number {
  if (held) return 0;
  const requests = open
    ? comments.filter(
        (c) => c.task_id === task && c.kind === "fail" && c.resolved !== "true",
      )
    : [];
  if (requests.length === 0) return 2;
  const submitted = history
    .filter(
      (h) =>
        h.task_id === task &&
        h.action === "submit_encoding" &&
        h.outcome === "accepted",
    )
    .at(-1);
  if (submitted?.user_id === viewer) return 1;
  return requests.some((c) => c.author_id === viewer) ? 3 : 2;
}

/**
 * Project the tables into one node per task, in task.csv order. `viewer` and
 * `log` are only used to pick the "next up" node: of the tasks the viewer can
 * act on, the first of the lowest nextUpRank.
 */
export function buildGraph(
  d: GraphData,
  viewer = "",
  logins: Logins = {},
  log: TaskLog = { comments: [], history: [] },
): TaskNode[] {
  const reqVal = d.validationColumns.length;
  const defs = d.taskDefs.filter((t) => t.subtask_id === "");
  const nodes: TaskNode[] = [];

  let next: { node: TaskNode; rank: number } | null = null;
  for (const def of defs) {
    const task = def.task_id;
    const statusKey = mainStatusKey(d, task);
    const subRows = subRowsOf(d, task);

    const slots: NodeSlot[] = subRows.flatMap((row) =>
      Array.from({ length: reqVal }, (_, slot) => {
        const s = slotState(d, row, slot, viewer, logins);
        return {
          sub: row.subtask_id,
          slot,
          key: s.key,
          label: `${row.subtask_id}·${slot + 1}`,
          who: s.sub,
          // The slot a claim would take, when the viewer may claim one.
          claimable:
            slot === nextUnreservedSlot(d, row) &&
            canClaim(d, viewer, row.task_id, row.subtask_id),
          needsAnother: s.needsAnother ?? false,
          user: s.user,
          ts: s.ts,
        };
      }),
    );

    const mineLock =
      viewer !== "" &&
      d.locks.some((l) => l.task_id === task && l.user_id === viewer);
    const claimableEncoding = canClaim(d, viewer, task);
    const claimableValidation = slots.some((slot) => slot.claimable);
    const node: TaskNode = {
      task,
      kind: isPreTask(def.locator) ? "pre" : "encode",
      statusKey,
      slots,
      passes: subRows.reduce((n, r) => n + passesOf(d, r), 0),
      threshold: taskThreshold(d.passThreshold, subRows.length),
      nextUp: false,
    };
    nodes.push(node);
    if (mineLock || claimableEncoding || claimableValidation) {
      const rank = nextUpRank(
        task,
        viewer,
        { held: mineLock, open: claimableEncoding },
        log,
      );
      if (!next || rank < next.rank) next = { node, rank };
    }
  }
  if (next) next.node.nextUp = true;
  return nodes;
}
