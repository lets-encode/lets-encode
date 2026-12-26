// Background verdicts for PR commands that return before the campaign
// automation has processed their PR. Each optimistic command registers an
// entry when its PR opens; the entry settles when the automation's verdict
// lands. The entries render task-anchored (TaskRunState.svelte); rejections
// additionally take the viewport over (PendingVerdicts.svelte, in the
// layout); pages hook their table refresh into onSettled. Processing entries
// are kept in sessionStorage, so the tab goes on following them after a
// reload (resume). Loading this module
// plugs the store into the command layer's verdict sink — the command modules
// stay free of runes so the Node test runner can import them.

import {
  resumeFollowing,
  sameKey,
  setVerdictSink,
} from "./commands/change-request.ts";
import type {
  FollowedPr,
  PendingKey,
  SentComment,
} from "./commands/change-request.ts";
import type { CommandContext } from "./commands/core.ts";
import type { CommentRow } from "./campaign-tables.ts";
import { readLocalJson, removeLocal, writeLocal } from "./local-store.ts";
import { storeRefusedComment } from "./unsent-text.ts";
import { shortId } from "./util.ts";

export type PendingState =
  | "opening"
  | "processing"
  | "accepted"
  | "rejected"
  | "timeout";

export interface PendingVerdict {
  id: string;
  /** What was submitted, e.g. "Encoding of T0002". */
  label: string;
  /** 0 while the PR is still being opened in the background. */
  prNumber: number;
  prUrl: string;
  /** What the submission acts on. */
  key: PendingKey;
  /** The campaign repo the submission acts on. */
  repoId: number;
  owner: string;
  repo: string;
  /** The account the submission was made with. */
  viewer: string;
  state: PendingState;
  /** The verdict or error text once settled; '' while processing. */
  message: string;
  /** The automation run itself failed, so no verdict was reached. */
  runFailed: boolean;
}

/** The campaign repo a background command acts on. */
type Target = { repoId: number; owner: string; repo: string };

/** A processing entry as sessionStorage keeps it across a reload. */
interface StoredVerdict {
  id: string;
  label: string;
  key: PendingKey;
  target: Target;
  pr: FollowedPr;
  /** When the PR was opened, epoch milliseconds. */
  openedAt: number;
  viewer: string;
}

/** How long an accepted entry stays visible before it removes itself, and one with a note. */
const ACCEPTED_LINGER_MS = 6_000;
const NOTE_LINGER_MS = 60_000;

/** What an acceptance says besides that the submission is accepted; "" for nothing. */
export const acceptedNote = (message: string): string =>
  /^\S*\s*Submission accepted \([^)]*\)\.\s+(.+)$/s.exec(message)?.[1] ?? "";

/** How long a task stays highlighted on the board after an accepted submission. */
const FINISHED_HIGHLIGHT_MS = 60_000;

/** Submission kinds that finish work on a task, as the board understands it. */
const FINISH_KINDS = new Set<PendingKey["kind"]>(["encode", "validate"]);

/** Discussion kinds: their run state renders at the comment or composer they
 * act on (CommentCard, CommentComposer), never on the task. */
const DISCUSSION_KINDS = new Set<PendingKey["kind"]>(["comment", "resolve"]);

const STORAGE_KEY = "lets-encode:pending-verdicts";

function readStored(): StoredVerdict[] {
  try {
    const parsed: unknown = JSON.parse(
      sessionStorage.getItem(STORAGE_KEY) ?? "[]",
    );
    return Array.isArray(parsed) ? (parsed as StoredVerdict[]) : [];
  } catch {
    return [];
  }
}

function writeStored(records: StoredVerdict[]): void {
  try {
    if (records.length)
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(records));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* without storage a reload forgets the entries */
  }
}

/** Where the browser keeps why the viewer's last submission of a task was not
    made (PendingVerdictStore.notSubmitted). */
const notSubmittedKey = (viewer: string, repoId: number, task: string) =>
  `lets-encode:not-submitted:${viewer}:${repoId}/${task}`;

class PendingVerdictStore {
  entries = $state<PendingVerdict[]>([]);
  /** Tasks an accepted encoding or validation of the viewer's just
   * moved on the board, per repo — each highlighted for a short while. Raw
   * state: the expiry timeout removes its mark by identity, which the deep
   * proxy of plain $state would break. */
  recentlyFinished = $state.raw<{ repoId: number; task: string }[]>([]);
  /** Counts the changes to what notSubmitted reads. */
  private notSubmittedChanges = $state(0);
  /** Called on every settle with the settled entry; pages refresh their tables
   * when it acts on their campaign. */
  private settledListeners = new Set<(entry: PendingVerdict) => void>();
  /** The account whose stored entries were resumed; '' until resume. */
  private resumedFor = "";

  /** Register a settle listener. Returns the unsubscribe. */
  onSettled(listener: (entry: PendingVerdict) => void): () => void {
    this.settledListeners.add(listener);
    return () => {
      this.settledListeners.delete(listener);
    };
  }

  begin(entry: {
    label: string;
    key: PendingKey;
    target: Target & { viewer: string };
    pr?: FollowedPr;
  }): string {
    const id = shortId();
    const { repoId, owner, repo, viewer } = entry.target;
    this.entries = [
      ...this.entries,
      {
        id,
        label: entry.label,
        prNumber: entry.pr?.number ?? 0,
        prUrl: entry.pr?.html_url ?? "",
        key: entry.key,
        repoId,
        owner,
        repo,
        viewer,
        state: entry.pr ? "processing" : "opening",
        message: "",
        runFailed: false,
      },
    ];
    if (entry.pr) this.#store(id, entry.pr);
    // A new submission takes the place of the one that was not made.
    if (entry.key.kind === "encode") {
      removeLocal(notSubmittedKey(viewer, repoId, entry.key.task));
      this.notSubmittedChanges++;
    }
    return id;
  }

  /** Why the last submission of the task's work by `viewer` was not made, with
   * what to do; "" when it was, or when it belongs to a claim before the one
   * granted at `claimedAt` (ISO). Kept in the browser until the next
   * submission. `rejected`, the latest submission under the claim when it was
   * rejected, takes its place when it was decided later or is the one the
   * refusal waited for. */
  notSubmitted(
    task: string,
    repoId: number,
    viewer: string,
    claimedAt: string,
    rejected: { pr: string; at: string } | null = null,
  ): string {
    void this.notSubmittedChanges;
    const kept = readLocalJson(notSubmittedKey(viewer, repoId, task)) as {
      message?: unknown;
      at?: unknown;
      waitsFor?: unknown;
    } | null;
    if (
      typeof kept?.message !== "string" ||
      !(Number(kept.at) >= Date.parse(claimedAt)) ||
      (rejected &&
        (Date.parse(rejected.at) >= Number(kept.at) ||
          Number(rejected.pr) === kept.waitsFor))
    )
      return "";
    return kept.message;
  }

  /** The background-opened PR exists now; the entry moves to 'processing'. */
  attachPr(id: string, pr: FollowedPr): void {
    this.entries = this.entries.map((e) =>
      e.id === id
        ? {
            ...e,
            prNumber: pr.number,
            prUrl: pr.html_url,
            state: "processing" as const,
          }
        : e,
    );
    this.#store(id, pr);
  }

  /** The entry acting on `taskId` — processing first, else the latest
   * settled one still on screen; null when the task has none. Drives the
   * task-anchored run state (TaskRunState.svelte). Task ids repeat across
   * campaigns, so the lookup names the campaign's `repoId`. */
  forTask(taskId: string, repoId: number): PendingVerdict | null {
    if (!taskId) return null;
    const mine = this.entries.filter(
      (e) =>
        e.key.task === taskId &&
        e.repoId === repoId &&
        !DISCUSSION_KINDS.has(e.key.kind),
    );
    return (
      mine.find((e) => e.state === "opening" || e.state === "processing") ??
      mine[mine.length - 1] ??
      null
    );
  }

  /** Whether a submission for `key` is still being processed — its controls
   * should hold until the verdict lands (a repeat would only be rejected).
   * The check is limited to the campaign `repoId`. */
  isProcessing(key: PendingKey, repoId: number): boolean {
    return this.entries.some(
      (e) =>
        sameKey(e.key, key) &&
        e.repoId === repoId &&
        (e.state === "processing" || e.state === "opening"),
    );
  }

  /** The comments on `task` ('' for the campaign) sent from this tab that are
   * not yet in `log`, the campaign's comments, oldest first. The clocks of
   * this browser and of GitHub may differ by a minute. */
  sentComments(
    task: string,
    repoId: number,
    log: CommentRow[],
  ): { entry: PendingVerdict; sent: SentComment }[] {
    return this.entries.flatMap((entry) => {
      const { kind, sent } = entry.key;
      if (
        kind !== "comment" ||
        !sent ||
        entry.key.task !== task ||
        entry.repoId !== repoId ||
        entry.state === "rejected" ||
        log.some(
          (c) =>
            c.task_id === task &&
            c.author_id === entry.viewer &&
            c.kind === sent.kind &&
            c.parent_id === sent.parent_id &&
            c.body === sent.body &&
            Date.parse(c.timestamp) > Date.parse(sent.timestamp) - 60_000,
        )
      )
        return [];
      return [{ entry, sent }];
    });
  }

  /** The entry for `key` in campaign `repoId` whose wait ran out before its
   * verdict landed, if any. */
  timedOut(key: PendingKey, repoId: number): PendingVerdict | undefined {
    return this.entries.find(
      (e) =>
        sameKey(e.key, key) && e.repoId === repoId && e.state === "timeout",
    );
  }

  /** Whether any submission acting on `taskId` itself (claim, encoding,
   * verdict — not a discussion) is still being processed; the
   * task's controls hold until it lands. The check is limited to the
   * campaign `repoId`. */
  taskProcessing(taskId: string, repoId: number): boolean {
    return this.reposProcessing(taskId).includes(repoId);
  }

  /** The campaigns, by repository id, in which taskProcessing holds for a task
   * of this id. */
  reposProcessing(taskId: string): number[] {
    return this.entries
      .filter(
        (e) =>
          e.key.task === taskId &&
          !DISCUSSION_KINDS.has(e.key.kind) &&
          (e.state === "processing" || e.state === "opening"),
      )
      .map((e) => e.repoId);
  }

  settle(
    id: string,
    state: Exclude<PendingState, "opening" | "processing">,
    message: string,
    runFailed = false,
    waitsFor?: number,
  ): void {
    this.entries = this.entries.map((e) =>
      e.id === id ? { ...e, state, message, runFailed } : e,
    );
    this.#unstore(id);
    const entry = this.entries.find((e) => e.id === id);
    if (entry?.key.kind === "encode" && state !== "timeout" && !runFailed) {
      const key = notSubmittedKey(entry.viewer, entry.repoId, entry.key.task);
      if (state === "rejected" && !entry.prNumber)
        writeLocal(key, JSON.stringify({ message, at: Date.now(), waitsFor }));
      // The decision a refusal waited for.
      else if (
        (readLocalJson(key) as { waitsFor?: unknown } | null)?.waitsFor ===
        entry.prNumber
      )
        removeLocal(key);
      this.notSubmittedChanges++;
    }
    // A refused comment goes back into the field it was written in.
    if (state === "rejected" && !runFailed && entry?.key.sent)
      storeRefusedComment(entry.repoId, entry.key.task, entry.viewer, {
        text: entry.key.sent.body,
        parent: entry.key.sent.parent_id,
      });
    if (state === "accepted" && entry && FINISH_KINDS.has(entry.key.kind)) {
      const mark = { repoId: entry.repoId, task: entry.key.task };
      this.recentlyFinished = [...this.recentlyFinished, mark];
      setTimeout(() => {
        this.recentlyFinished = this.recentlyFinished.filter((m) => m !== mark);
      }, FINISHED_HIGHLIGHT_MS);
    }
    if (entry) for (const listener of this.settledListeners) listener(entry);
    if (state === "accepted")
      setTimeout(
        () => this.dismiss(id),
        // A sent comment shows from its entry until the log holds it.
        acceptedNote(message) || entry?.key.sent
          ? NOTE_LINGER_MS
          : ACCEPTED_LINGER_MS,
      );
  }

  dismiss(id: string): void {
    this.entries = this.entries.filter((e) => e.id !== id);
  }

  /** Entries still being processed when their wait ran out are dropped once
   * the campaign's tables record their PR's decision: the tables show it. */
  recorded(repoId: number, prs: Set<number>): void {
    if (
      !this.entries.some(
        (e) =>
          e.state === "timeout" && e.repoId === repoId && prs.has(e.prNumber),
      )
    )
      return;
    this.entries = this.entries.filter(
      (e) =>
        !(e.state === "timeout" && e.repoId === repoId && prs.has(e.prNumber)),
    );
  }

  /**
   * Go on following the submissions `viewer` left processing in this tab
   * before a reload. `contextFor` builds a command context for a campaign
   * repo, or null without a session. Once per tab and account.
   */
  resume(
    viewer: string,
    contextFor: (target: Target) => CommandContext | null,
  ): void {
    if (!viewer || this.resumedFor === viewer) return;
    this.resumedFor = viewer;
    for (const record of readStored()) {
      if (
        record.viewer !== viewer ||
        this.entries.some((e) => e.id === record.id)
      )
        continue;
      const ctx = contextFor(record.target);
      if (!ctx) continue;
      const { repoId, owner, repo } = record.target;
      this.entries = [
        ...this.entries,
        {
          id: record.id,
          label: record.label,
          prNumber: record.pr.number,
          prUrl: record.pr.html_url,
          key: record.key,
          repoId,
          owner,
          repo,
          viewer,
          state: "processing",
          message: "",
          runFailed: false,
        },
      ];
      resumeFollowing(
        ctx,
        record.label,
        record.key,
        record.id,
        record.pr,
        record.openedAt,
      );
    }
  }

  // Keep a processing entry in sessionStorage, for resume after a reload.
  #store(id: string, pr: FollowedPr): void {
    const e = this.entries.find((x) => x.id === id);
    if (!e?.viewer) return;
    writeStored([
      ...readStored().filter((r) => r.id !== id),
      {
        id,
        label: e.label,
        key: e.key,
        target: { repoId: e.repoId, owner: e.owner, repo: e.repo },
        pr,
        openedAt: pr.openedAt ?? Date.now(),
        viewer: e.viewer,
      },
    ]);
  }

  #unstore(id: string): void {
    writeStored(readStored().filter((r) => r.id !== id));
  }
}

export const pendingVerdicts = new PendingVerdictStore();
setVerdictSink(pendingVerdicts);
