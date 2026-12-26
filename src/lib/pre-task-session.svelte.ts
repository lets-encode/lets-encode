// The state and commands a pre-task editor (the score definition, the
// alignment and the zone editor) shares: the campaign and task it is on, the
// loaded task and tables, the claim that opening the editor makes, the review
// of a submitted task, and the piece's comments. The editor keeps its own
// working copy and fills it through the hooks.
//
// Constructed during a component's initialisation: the effects run for the
// component's lifetime, which is one campaign and task
// (routes/[campaign]/+layout.svelte).

import { beforeNavigate, goto } from "$app/navigation";
import { auth, forge } from "./auth.svelte.ts";
import type { ForgeClient } from "./forge/types.ts";
import { RateLimitError } from "./forge/github-rest.ts";
import { campaignLoadFailure } from "./campaign-resolve.ts";
import { commands, hasSavedWork, invoke } from "./commands.ts";
import type {
  CampaignTables,
  CommandContext,
  FailComment,
  Result,
} from "./commands.ts";
import {
  setupCommands,
  type DraftInput,
  type FacsimileTaskData,
} from "./setup-commands.ts";
import {
  buildBoard,
  buildRecord,
  cardAction,
  fragmentPieceName,
} from "./campaign-board.ts";
import {
  findRow,
  pieceNamesOf,
  piecePreparationsOf,
} from "./campaign-tables.ts";
import { encodingClaimOf } from "./campaign-claim.ts";
import { liveLocks } from "./campaign-reaper.ts";
import { canClaim } from "./campaign-graph.ts";
import { CampaignResolution } from "./campaign-resolution.svelte.ts";
import { CommandRunner, viewerId } from "./command-runner.svelte.ts";
import { pendingVerdicts } from "./pending-verdicts.svelte.ts";
import { startAutoRefresh } from "./auto-refresh.ts";
import { TaskCommands } from "./task-commands.ts";
import { workMode } from "./work-mode.ts";

export interface PreTaskHooks {
  /** Fill the editor's working copy from a fresh load. */
  loaded(d: FacsimileTaskData): void;
  /**
   * Continue a granted claim in the same overlay (one step list, one
   * Continue); null when there is nothing to continue with.
   */
  afterClaim?(f: ForgeClient, d: FacsimileTaskData): Promise<Result> | null;
}

/** How long after a failed draft save it is tried again. */
const DRAFT_RETRY_MS = 15_000;

export class PreTaskSession {
  readonly campaign: CampaignResolution;
  readonly runner = new CommandRunner();
  /** Submissions, verdicts and comments. */
  readonly commands: TaskCommands;

  loading = $state(false);
  loadError = $state<string | null>(null);
  /** The campaign has no such task. */
  missing = $state(false);
  data = $state<FacsimileTaskData | null>(null);
  /** The campaign tables behind the side panel, refreshed on their own. */
  tables = $state<CampaignTables | null>(null);
  /** The last draft save; after "failed" its input waits to be saved again. */
  draftState = $state<"idle" | "saving" | "saved" | "failed">("idle");
  /** Why the last draft save failed. */
  draftError = $state("");
  /** Leaves the editor without the draft that could not be saved; null
      unless a navigation waits for that decision. */
  leaveUnsaved = $state<(() => void) | null>(null);

  // The editor state loaded or last handed to a save ("" once that save has
  // failed), and the input waiting to be saved: for a pause in editing, or
  // after a failed save to be tried again.
  #draftKey: string | null = null;
  // The state as loaded, and whether the editor's differs from it.
  #loadedKey: string | null = null;
  #edited = false;
  #draftTimer: ReturnType<typeof setTimeout> | null = null;
  #draftInput: DraftInput | null = null;
  // Whether saving the last state again would fail the same way.
  #draftRefused = false;
  // The task branch commit the editor's state was loaded from or last saved
  // as, and the save in progress; saves run one after another, each on top
  // of the one before.
  #draftBase: string | null = null;
  // When the claim was granted that the editor was loaded under.
  #loadedUnder: string | undefined;
  // The commit of a save whose outcome is unknown (DraftResult).
  #draftTried: string | null = null;
  // The editor is gone: a failed save is not tried again.
  #closed = false;
  #saving: Promise<void> = Promise.resolve();

  // Whether a load has been attempted for the current params; a failed load
  // stays on its error banner instead of retrying.
  #attempted = $state(false);
  // The campaigns in which a submission on a task of this id was processed
  // since the page opened, noted before the page knows its campaign's
  // repository.
  #seenProcessing = new Set<number>();
  // The task whose claim on opening was decided (constructor).
  #openedFor = $state<string | null>(null);
  #taskId: () => string;
  #hooks: PreTaskHooks;

  /** The acting user's stable numeric id; login is display-only. */
  viewer = $derived(viewerId());
  /** The clock claim expiries count against, a minute at a time. */
  now = $state(Date.now());
  // The tables hold a later claim of the viewer's than the one the editor was
  // loaded under: the task may have been changed by others in between.
  #claimedAnew = $derived.by(() => {
    const claim = encodingClaimOf(
      this.tables?.locks ?? [],
      this.#taskId(),
      this.viewer,
    );
    return (
      claim !== undefined &&
      Date.parse(claim.timestamp) >
        Date.parse(this.data?.encodingLockGranted ?? "")
    );
  });
  /** The encoding claim the editor was loaded under ran out or ended while it
      was open. */
  claimRanOut = $derived(
    Boolean(this.data?.holdsLock) &&
      (this.#past(this.data?.encodingLockExpires ?? "") || this.#claimedAnew),
  );
  // The loaded task was submitted from another tab since: the tables, read
  // again while the editor is open, say so.
  #submittedElsewhere = $derived.by(() => {
    const status = findRow(this.tables?.rows ?? [], this.#taskId(), "")?.status;
    return (
      this.data?.status === "encoding_required" &&
      (status === "validation_required" || status === "completed")
    );
  });
  holds = $derived(
    Boolean(this.data?.holdsLock) &&
      this.data?.status === "encoding_required" &&
      !this.#submittedElsewhere &&
      !this.claimRanOut,
  );
  // The submission runs in the background; the editor holds until its
  // verdict lands, since a repeat would only be rejected.
  submitting = $derived.by(() =>
    pendingVerdicts.isProcessing(
      { kind: "encode", task: this.#taskId() },
      this.campaign.repoId,
    ),
  );
  canEdit = $derived(this.holds && !this.submitting);
  // Any submission on the task still being processed (claim, encoding,
  // verdict) holds the editor's actions until it lands.
  busy = $derived.by(
    () =>
      this.runner.busy ||
      pendingVerdicts.taskProcessing(this.#taskId(), this.campaign.repoId),
  );
  /** The display name of the task's piece; '' until the tables load. */
  pieceName = $derived.by(() => {
    const t = this.tables;
    const fragment = t
      ? (findRow(t.taskDefs, this.#taskId(), "")?.fragment ?? "")
      : "";
    return fragment ? fragmentPieceName(fragment, pieceNamesOf(t!.pieces)) : "";
  });

  /** The claims in the tables, without those past their expiry. */
  locks = $derived(liveLocks(this.tables?.locks ?? [], this.now));
  /** The task's card on the campaign board, for the task box; null until
      the tables load. */
  card = $derived.by(() => {
    const t = this.tables;
    if (!t) return null;
    const board = buildBoard(
      { ...t, locks: this.locks },
      t.comments,
      t.history,
      this.viewer,
      t.logins,
      pieceNamesOf(t.pieces),
      undefined,
      piecePreparationsOf(t.pieces),
    );
    const task = this.#taskId();
    return (
      board.columns.flatMap((c) => c.cards).find((c) => c.task === task) ?? null
    );
  });
  /** The review slot the viewer holds on the task, if any. */
  reviewSub = $derived(
    this.card
      ? buildRecord(this.card, this.viewer).find((r) => r.mine)?.sub
      : undefined,
  );
  /** What the viewer does here, for the page's colour and the side panel's
      first line; null until the tables load. */
  mode = $derived.by(() =>
    this.card
      ? workMode(this.card, {
          viewer: this.viewer,
          logins: this.tables!.logins,
          encoder: findRow(this.tables!.rows, this.#taskId(), "")?.encoder,
          editing: this.canEdit,
          submitting: this.submitting,
          claimRanOut: this.claimRanOut,
        })
      : null,
  );
  /** The review slot the viewer can claim, '' for the task itself; null for
      neither. Read from the tables, which are read again while the page is
      open: the editor's data may be from before another person's claim or
      release, or before a claim of the viewer's own, which claiming again
      loads. */
  claimable = $derived.by((): string | null => {
    const { data: d, card } = this;
    if (!d || !card || this.holds) return null;
    if (card.claimable || card.worker?.mine) return "";
    return cardAction(card, this.viewer) === "claim-review"
      ? (card.slots.find((s) => s.claimable)?.sub ?? null)
      : null;
  });
  /** What the side panel's footer holds: the editor's actions while the viewer
      holds the task, their verdict while they hold its review, else the
      button that claims either. */
  footerMode = $derived<"edit" | "review" | "claim" | null>(
    this.holds
      ? "edit"
      : this.data?.status !== "encoding_required" &&
          this.reviewSub !== undefined
        ? "review"
        : this.claimable !== null
          ? "claim"
          : null,
  );

  /** The notes of the change request the task was sent back with; empty
      while it is in review or done. */
  openRequests = $derived.by(() =>
    this.data?.status === "encoding_required"
      ? (this.tables?.comments ?? []).filter(
          (c) =>
            c.task_id === this.#taskId() &&
            c.kind === "fail" &&
            c.resolved !== "true",
        )
      : [],
  );

  /** Where the browser keeps which steps of the task the viewer opened
      (SegmentSteps), and the claim or submission they belong to; no key
      while the viewer neither edits nor reviews the task. */
  stepsRecord(): { key: string | null; stamp: string } {
    const task = this.#taskId();
    const stamp = this.holds
      ? `edit:${this.data?.encodingLockExpires}`
      : this.reviewSub !== undefined
        ? `review:${findRow(this.tables?.rows ?? [], task, "")?.encoded_at}`
        : "";
    return {
      key: stamp
        ? `steps:${this.campaign.repoId}/${task}/${this.viewer}`
        : null,
      stamp,
    };
  }

  constructor(name: () => string, taskId: () => string, hooks: PreTaskHooks) {
    this.#taskId = taskId;
    this.#hooks = hooks;
    this.campaign = new CampaignResolution(name);
    this.commands = new TaskCommands(this.runner, {
      campaign: name,
      task: taskId,
      ctx: (f) => this.ctx(f),
      reload: async () => {
        this.runner.log.step("Reloading…");
        this.data = null;
        await this.load();
      },
      reloadComments: async () => {
        this.runner.log.step("Refreshing comments…");
        await this.refreshTables();
      },
      // A submission can still be refused, and the task is then opened again
      // from its draft. A draft that cannot be saved over another tab's does
      // not hold back the submission made. Given back, the task needs none.
      leaving: async (submitted) => {
        if (submitted) {
          await this.flushDraft();
          await this.#saving;
        }
        if (!submitted || this.#draftRefused) this.#cancelDraft();
      },
    });

    $effect(() => {
      const timer = setInterval(() => (this.now = Date.now()), 60_000);
      return () => clearInterval(timer);
    });

    // Closing the tab asks first while a draft is waiting, failed or being
    // saved: a save started as the tab closes may not complete.
    $effect(() => {
      const ask = (e: BeforeUnloadEvent) => {
        if (this.#draftInput || this.draftState === "saving")
          e.preventDefault();
      };
      addEventListener("beforeunload", ask);
      return () => removeEventListener("beforeunload", ask);
    });

    // Leaving the editor within the app waits for a waiting draft to be
    // saved; a save that fails keeps the editor open with its error and
    // offers to leave without it.
    beforeNavigate((nav) => {
      if (nav.willUnload || !nav.to) return;
      if (!this.#draftInput && this.draftState !== "saving") return;
      nav.cancel();
      const to = nav.to.url;
      const delta = nav.type === "popstate" ? nav.delta : undefined;
      const leave = () => {
        if (delta) history.go(delta);
        else void goto(to);
      };
      void this.flushDraft()
        .then(() => this.#saving)
        .then(() => {
          if (this.draftState === "saved") leave();
          else
            this.leaveUnsaved = () => {
              this.#cancelDraft();
              leave();
            };
        });
    });

    // A pending draft is saved when the page is hidden or left.
    $effect(() => {
      const flush = () => {
        if (document.visibilityState === "hidden") void this.flushDraft();
      };
      document.addEventListener("visibilitychange", flush);
      return () => {
        document.removeEventListener("visibilitychange", flush);
        this.#closed = true;
        void this.flushDraft();
      };
    });

    // One load per param set, once the campaign is resolved: a failed attempt
    // renders the error banner (with its manual retry) instead of looping.
    $effect(() => {
      if (
        auth.status === "authenticated" &&
        this.campaign.owner &&
        this.campaign.repo &&
        taskId() &&
        !this.#attempted
      ) {
        this.#attempted = true;
        this.load();
      }
    });

    // Opening the editor claims the task, the same way opening a score in
    // mei-friend does — a read-only look is served by the app's score
    // preview, so reaching the editor means intent to edit. Decided once per
    // task, as its page opens, and only when the campaign automation would
    // grant the claim — any other would only come back rejected. A page opened
    // while a submission of the viewer's on the task is being processed (a
    // change request, giving it back) claims nothing, also when that is decided
    // before the page has loaded. A task that others give back, send back or
    // unblock while its page is open is claimed with the footer's button.
    $effect(() => {
      const task = taskId();
      if (this.#openedFor === task) return;
      const d = this.data;
      const t = this.tables;
      for (const repo of pendingVerdicts.reposProcessing(task))
        this.#seenProcessing.add(repo);
      const processing = this.#seenProcessing.has(this.campaign.repoId);
      if (!processing && (!d || !t || this.runner.busy)) return;
      this.#openedFor = task;
      if (
        !processing &&
        !d!.holdsLock &&
        canClaim({ ...t!, locks: liveLocks(t!.locks) }, this.viewer, task)
      )
        this.claim();
    });

    // Work on a task that was submitted from another tab can no longer be
    // submitted; the read-only view shows what was.
    $effect(() => {
      if (!this.#submittedElsewhere || this.busy || this.loading) return;
      if (this.#edited)
        this.runner.result = {
          ok: true,
          outcome: "partial",
          message:
            "The task was submitted from another tab. Changes made only in this tab were not submitted.",
        };
      this.#edited = false;
      this.#cancelDraft();
      this.data = null;
      this.#attempted = false;
    });

    $effect(() => this.runner.settle(this.tables?.history ?? []));

    // A settled background verdict on this campaign changed the tables, which
    // are read again. One on the task itself, or on the one it waits for,
    // reloads the read-only view, so it shows the recorded state. An edit
    // session only refreshes the tables — a reload would discard the
    // volunteer's unsubmitted work — except when the task's own submission was
    // accepted: its claim has ended.
    $effect(() =>
      pendingVerdicts.onSettled((entry) => {
        if (entry.repoId !== this.campaign.repoId || this.runner.busy) return;
        const { kind, task } = entry.key;
        const own =
          task === this.#taskId() && kind !== "comment" && kind !== "resolve";
        const submitted =
          own && entry.state === "accepted" && kind === "encode";
        const shown =
          own || (task !== "" && task === this.data?.blockedBy) || !this.data;
        if ((!this.canEdit && shown) || submitted) {
          this.data = null;
          this.#attempted = false;
        } else {
          this.refreshTables();
        }
      }),
    );

    // Other people's claims, verdicts and comments: the tables are read again
    // whenever the default branch has moved since the last read. The
    // read-only view reloads when the task's own state row changed; an edit
    // session only takes the new tables, as above.
    $effect(() => {
      const { owner, repo } = this.campaign;
      if (auth.status !== "authenticated" || !owner || !repo) return;
      return startAutoRefresh({
        interval: () => 10_000,
        held: () => !this.tables || this.loading || this.busy,
        poll: async () => {
          const f = forge();
          const shown = this.tables;
          if (!f || !shown) return;
          const { sha } = await f.getRepoHead(owner, repo);
          if (sha === shown.headSha) return;
          const read = await invoke(commands.readTables, {}, this.ctx(f));
          // A load that ran meanwhile has newer tables.
          if (this.tables !== shown) return;
          this.tables = read;
          const task = this.#taskId();
          // A submission from another tab is the effect's above, which says so.
          if (
            !this.canEdit &&
            !this.#submittedElsewhere &&
            JSON.stringify(findRow(shown.rows, task, "")) !==
              JSON.stringify(findRow(read.rows, task, ""))
          ) {
            this.data = null;
            this.#attempted = false;
          }
        },
      });
    });
  }

  /**
   * Save the editor's state as a draft once editing pauses. The first state
   * after a load is the loaded one and is not saved; the state last saved or
   * being saved is not saved again, and a return to it drops a waiting save.
   */
  draft(input: Omit<DraftInput, "task_id">) {
    const key = JSON.stringify(input);
    if (this.#draftKey === null) {
      this.#draftKey = this.#loadedKey = key;
      return;
    }
    this.#edited = key !== this.#loadedKey;
    if (key === this.#draftKey) {
      this.#cancelDraft();
      return;
    }
    this.#cancelDraft();
    this.#draftInput = { task_id: this.#taskId(), ...input };
    this.#draftTimer = setTimeout(() => void this.flushDraft(), 5000);
  }

  /** Save the waiting draft now, if there is one. */
  async flushDraft() {
    const input = this.#draftInput;
    if (!input) return;
    const f = forge();
    if (!f) {
      this.draftState = "failed";
      this.draftError = "The draft was not saved: you are not logged in.";
      return;
    }
    this.#cancelDraft();
    const { task_id: _, ...state } = input;
    this.#draftKey = JSON.stringify(state);
    const save = this.#saving.then(() => this.#saveDraft(f, input));
    this.#saving = save;
    await save;
  }

  /** Whether giving the task back deletes unsubmitted changes: made here, or
      saved from here or another tab. */
  unsubmitted = async (): Promise<boolean> => {
    const f = forge();
    const here = () => this.#edited || this.draftState !== "idle";
    if (!f || here()) return true;
    // An edit can be made while GitHub answers.
    return (await hasSavedWork(this.ctx(f), this.#taskId())) || here();
  };

  async #saveDraft(f: ForgeClient, input: DraftInput) {
    const { task_id: _, ...state } = input;
    this.draftState = "saving";
    const result = await invoke(
      setupCommands.saveDraft,
      { ...input, base: this.#draftBase, tried: this.#draftTried },
      { ...this.ctx(f), progress: () => {} },
    );
    if (result.sha) this.#draftBase = result.sha;
    this.#draftRefused = result.refused === true;
    if (result.error) {
      this.#draftTried = result.tried ?? this.#draftTried;
      this.draftState = "failed";
      this.draftError = result.error;
      if (this.#closed) return;
      // A newer state already waiting or handed to a save takes the place of
      // this one.
      if (this.#draftKey !== JSON.stringify(state)) return;
      this.#draftKey = "";
      if (this.#draftInput) return;
      this.#draftInput = input;
      if (!result.refused)
        this.#draftTimer = setTimeout(
          () => void this.flushDraft(),
          DRAFT_RETRY_MS,
        );
      return;
    }
    this.#draftTried = null;
    this.draftState = "saved";
    this.leaveUnsaved = null;
  }

  #cancelDraft() {
    if (this.#draftTimer) clearTimeout(this.#draftTimer);
    this.#draftTimer = null;
    this.#draftInput = null;
  }

  /** Whether an ISO time lies before the clock; false when unreadable. */
  #past(iso: string): boolean {
    const t = Date.parse(iso);
    return Number.isFinite(t) && this.now > t;
  }

  ctx(f: ForgeClient): CommandContext {
    const { repoId, owner, repo } = this.campaign;
    return {
      ...this.runner.context(f, { repoId, owner, repo }),
      claim: this.#loadedUnder,
    };
  }

  async load() {
    const f = forge();
    if (!f) return;
    const task = this.#taskId();
    this.loading = true;
    this.loadError = null;
    this.missing = false;
    const tables = invoke(commands.readTables, {}, this.ctx(f));
    try {
      const [d, t] = await Promise.all([
        invoke(setupCommands.readFacsimile, { task_id: task }, this.ctx(f)),
        tables,
      ]);
      this.data = d;
      this.tables = t;
      this.#cancelDraft();
      this.draftState = "idle";
      this.leaveUnsaved = null;
      this.#draftKey = null;
      this.#edited = false;
      this.#draftBase = d.draftBase;
      this.#loadedUnder = d.encodingLockGranted;
      this.#draftTried = null;
      this.#hooks.loaded(d);
    } catch (e) {
      const read = await tables.catch(() => null);
      this.missing =
        !!read && !read.notInitialised && !findRow(read.taskDefs, task, "");
      this.loadError =
        e instanceof RateLimitError
          ? campaignLoadFailure(e)
          : `Could not load ${task}: ${(e as Error).message}`;
    } finally {
      this.loading = false;
    }
  }

  /** Claim what can be claimed: the task, or a review of it. */
  claimOpen = () => {
    const sub = this.claimable;
    if (sub === "") void this.claim();
    else if (sub !== null) void this.commands.claimReview(sub);
  };

  async claim() {
    const f = forge();
    if (!f) return;
    await this.runner.run(async () => {
      const result = await invoke(
        setupCommands.claimTask,
        { task_id: this.#taskId() },
        this.ctx(f),
      );
      // A claim still being processed is not confirmed yet: the after-claim
      // step waits for it, and its warning stays.
      if (result.error || result.outcome === "pending") return result;
      this.runner.log.step("Reloading…");
      await this.load();
      if (!this.data) return result;
      return this.#hooks.afterClaim?.(f, this.data) ?? result;
    });
    this.runner.clearSuccess();
  }

  /**
   * Switch the viewer's review to editing: a fail with the note and a
   * send-back in one step, after which the viewer holds the task and the
   * reload makes the editor editable.
   */
  reviewEdit(subtask_id: string, comment: FailComment) {
    return this.commands.run(
      (c) =>
        invoke(
          commands.reviewEdit,
          { task_id: this.#taskId(), subtask_id, comment },
          c,
        ),
      { quiet: true },
    );
  }

  // Posting and resolving comments refresh the tables only: a full reload
  // would discard the editor's unsubmitted work.
  async refreshTables() {
    const f = forge();
    if (!f) return;
    try {
      this.tables = await invoke(commands.readTables, {}, this.ctx(f));
    } catch {
      /* the next full load refreshes the tables */
    }
  }
}
