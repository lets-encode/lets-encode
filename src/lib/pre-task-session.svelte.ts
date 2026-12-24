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
import { commands, invoke, commentInput } from "./commands.ts";
import type {
  CampaignTables,
  CommandContext,
  CommentAnchorInput,
  DraftInput,
  FacsimileTaskData,
  FailComment,
  Result,
} from "./commands.ts";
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
import { liveLocks } from "./campaign-reaper.ts";
import { canClaim } from "./campaign-graph.ts";
import { CampaignResolution } from "./campaign-resolution.svelte.ts";
import { CommandRunner, viewerId } from "./command-runner.svelte.ts";
import { pendingVerdicts } from "./pending-verdicts.svelte.ts";
import { startAutoRefresh } from "./auto-refresh.ts";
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

  loading = $state(false);
  loadError = $state<string | null>(null);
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
  // The task branch commit the editor's state was loaded from or last saved
  // as, and the save in progress; saves run one after another, each on top
  // of the one before.
  #draftBase: string | null = null;
  // The commit of a save whose outcome is unknown (DraftResult).
  #draftTried: string | null = null;
  // The editor is gone: a failed save is not tried again.
  #closed = false;
  #saving: Promise<void> = Promise.resolve();

  // Whether a load has been attempted for the current params; a failed load
  // stays on its error banner instead of retrying.
  #attempted = $state(false);
  #autoClaimedFor = $state<string | null>(null);
  #name: () => string;
  #taskId: () => string;
  #hooks: PreTaskHooks;

  /** The acting user's stable numeric id; login is display-only. */
  viewer = $derived(viewerId());
  /** The clock claim expiries count against, a minute at a time. */
  now = $state(Date.now());
  /** The viewer's encoding claim ran out while the editor was open. */
  claimRanOut = $derived(
    Boolean(this.data?.holdsLock) &&
      this.#past(this.data?.encodingLockExpires ?? ""),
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
      neither. */
  claimable = $derived.by((): string | null => {
    const { data: d, card } = this;
    if (!d || !card) return null;
    if (d.status === "encoding_required")
      return !this.holds &&
        (this.claimRanOut || (!d.blockedBy && !d.encodingLockUser))
        ? ""
        : null;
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
    this.#name = name;
    this.#taskId = taskId;
    this.#hooks = hooks;
    this.campaign = new CampaignResolution(name);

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
    // preview, so reaching the editor means intent to edit. Fire once per
    // task, and only when the campaign automation would grant the claim and
    // no submission on the task is still being processed — any other claim
    // would only come back rejected.
    $effect(() => {
      const d = this.data;
      const t = this.tables;
      if (
        d &&
        t &&
        !this.busy &&
        this.#autoClaimedFor !== taskId() &&
        !d.holdsLock &&
        canClaim({ ...t, locks: liveLocks(t.locks) }, this.viewer, taskId())
      ) {
        this.#autoClaimedFor = taskId();
        this.claim();
      }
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

    // A settled background verdict on this campaign changed the tables;
    // reload the read-only view so it shows the recorded state. An edit
    // session only refreshes the tables — a reload would discard the
    // volunteer's unsubmitted work — except when the task's own submission was
    // accepted: its claim has ended.
    $effect(() =>
      pendingVerdicts.onSettled((entry) => {
        if (entry.repoId !== this.campaign.repoId || this.runner.busy) return;
        const submitted =
          entry.state === "accepted" &&
          entry.key.kind === "encode" &&
          entry.key.task === this.#taskId();
        if (!this.canEdit || submitted) {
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

  async #saveDraft(f: ForgeClient, input: DraftInput) {
    const { task_id: _, ...state } = input;
    this.draftState = "saving";
    const result = await invoke(
      commands.saveDraft,
      { ...input, base: this.#draftBase, tried: this.#draftTried },
      { ...this.ctx(f), progress: () => {} },
    );
    if (result.sha) this.#draftBase = result.sha;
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
    return this.runner.context(f, { repoId, owner, repo });
  }

  async load() {
    const f = forge();
    if (!f) return;
    const task = this.#taskId();
    this.loading = true;
    this.loadError = null;
    try {
      const [d, t] = await Promise.all([
        invoke(commands.readFacsimile, { task_id: task }, this.ctx(f)),
        invoke(commands.readTables, {}, this.ctx(f)),
      ]);
      this.data = d;
      this.tables = t;
      this.#cancelDraft();
      this.draftState = "idle";
      this.leaveUnsaved = null;
      this.#draftKey = null;
      this.#edited = false;
      this.#draftBase = d.draftBase;
      this.#draftTried = null;
      this.#hooks.loaded(d);
    } catch (e) {
      this.loadError =
        e instanceof RateLimitError
          ? campaignLoadFailure(e)
          : `Could not load ${task}: ${(e as Error).message}`;
    } finally {
      this.loading = false;
    }
  }

  /**
   * Run a command behind the overlay, then reload. `overviewOnSuccess`
   * returns to the campaign once the command is through instead. `quiet`
   * leaves no notice when it worked: the panel's first line says so.
   */
  async run(
    command: (c: CommandContext) => Promise<Result>,
    opts: { overviewOnSuccess?: boolean; quiet?: boolean } = {},
  ) {
    const f = forge();
    if (!f) return null;
    return this.runner.run(
      () => command(this.ctx(f)),
      async (result) => {
        // A rejected command changed nothing worth reloading for — and a
        // reload would discard the work the volunteer may retry from.
        if (result.error) return;
        if (opts.overviewOnSuccess) {
          if (result.ok && result.outcome !== "pending") {
            // The submission carried the editor's state; no draft is due.
            this.#cancelDraft();
            await goto(`/${this.#name()}`);
          }
          // Still processing: keep the editor and its work as they are.
          return;
        }
        // A background command changed nothing yet — the settle listener
        // reloads when its verdict lands.
        if (result.background) return;
        this.runner.log.step("Reloading…");
        this.data = null;
        await this.load();
        if (opts.quiet) this.runner.clearSuccess();
      },
    );
  }

  /** Claim what can be claimed: the task, or a review of it. */
  claimOpen = () => {
    const sub = this.claimable;
    if (sub === "") void this.claim();
    else if (sub !== null) void this.claimValidation(sub);
  };

  async claim() {
    const f = forge();
    if (!f) return;
    await this.runner.run(async () => {
      const result = await invoke(
        commands.claimTask,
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
   * Abandon the viewer's claim: the task's encoding ('' subtask), which
   * returns to the campaign, or its review slot, which reloads in place.
   */
  abandon(subtask_id: string) {
    return this.run(
      (c) =>
        invoke(commands.abandon, { task_id: this.#taskId(), subtask_id }, c),
      { overviewOnSuccess: subtask_id === "" },
    );
  }

  claimValidation(subtask_id: string) {
    return this.run(
      (c) =>
        invoke(
          commands.claimValidation,
          { task_id: this.#taskId(), subtask_id },
          c,
        ),
      { quiet: true },
    );
  }

  validate(subtask_id: string, verdict: string, comments?: FailComment[]) {
    return this.run(
      (c) =>
        invoke(
          commands.submitValidation,
          {
            task_id: this.#taskId(),
            subtask_id,
            verdict,
            ...(comments ? { comments } : {}),
          },
          c,
        ),
      { overviewOnSuccess: true },
    );
  }

  /**
   * Switch the viewer's review to editing: a fail with the note and a
   * send-back in one step, after which the viewer holds the task and the
   * reload makes the editor editable.
   */
  reviewEdit(subtask_id: string, comment: FailComment) {
    return this.run(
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

  #afterComment = async (result: Result) => {
    if (result.error || result.background) return;
    this.runner.log.step("Refreshing comments…");
    await this.refreshTables();
  };

  async postComment(
    task_id: string,
    kind: string,
    body: string,
    parent_id: string,
    at?: CommentAnchorInput,
  ) {
    const f = forge();
    if (!f) return null;
    return this.runner.run(
      () =>
        invoke(
          commands.submitComment,
          commentInput(task_id, kind, body, parent_id, at),
          this.ctx(f),
        ),
      this.#afterComment,
    );
  }

  async resolveComment(comment_id: string) {
    const f = forge();
    if (!f) return;
    await this.runner.run(
      () => invoke(commands.resolveComment, { comment_id }, this.ctx(f)),
      this.#afterComment,
    );
  }
}
