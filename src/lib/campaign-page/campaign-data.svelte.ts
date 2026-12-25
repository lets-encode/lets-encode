// The tracking tables of the campaign page and the review page: the read of
// the tables with its sequence guard (CampaignData), and keeping them current
// — the first read, the polling refresh, the read again for a new viewer and
// after a background verdict (TableSync).
//
// Both are constructed during a component's initialisation: their effects
// run for the component's lifetime.

import { auth } from "../auth.svelte.ts";
import { readForge, type CommandRunner } from "../command-runner.svelte.ts";
import type { ForgeClient } from "../forge/types.ts";
import { recordCampaignTitle } from "../campaign-title.svelte.ts";
import { campaignLoadFailure } from "../campaign-resolve.ts";
import { commands, invoke } from "../commands.ts";
import type { CommandContext } from "../commands.ts";
import type {
  TaskRow,
  StateRow,
  LockRow,
  HistoryRow,
  CommentRow,
  PieceRef,
} from "../campaign-tables.ts";
import { liveLocks } from "../campaign-reaper.ts";
import { REFRESH_OK, startAutoRefresh } from "../auto-refresh.ts";
import {
  pendingVerdicts,
  type PendingVerdict,
} from "../pending-verdicts.svelte.ts";

// A table read again replaces the shown one only when its content differs,
// so an unchanged table keeps its identity and nothing derived from it
// recomputes.
const changed = <T>(shown: T, read: T): T =>
  JSON.stringify(shown) === JSON.stringify(read) ? shown : read;

export class CampaignData {
  loading = $state(false);
  loaded = $state(false);
  loadError = $state<string | null>(null);
  notInitialised = $state(false);
  isPrivate = $state(false);
  canPush = $state(false);
  // The login the shown tables were read as; null when read logged out.
  readAs: string | null = null;
  taskDefs = $state<TaskRow[]>([]);
  rows = $state<StateRow[]>([]);
  validationColumns = $state<string[]>([]);
  tableLocks = $state<LockRow[]>([]);
  history = $state<HistoryRow[]>([]);
  comments = $state<CommentRow[]>([]);
  pieces = $state<PieceRef[]>([]);
  // Numeric user id → login, for displaying the people the tables reference.
  logins = $state<Record<string, string>>({});
  title = $state("");
  description = $state("");
  license = $state("");
  passThreshold = $state(1);
  /** Whether the campaign's tasks get reviews. */
  reviewed = $derived(this.validationColumns.length > 0);
  allowSelfValidation = $state(false);
  /** How long a claim holds, in minutes. */
  claimMinutes = $state<number>();

  // The clock the board's claim expiries count against, a minute at a time.
  now = $state(Date.now());
  // A lock past its `expires` stops holding its task on the next tick.
  locks = $derived(liveLocks(this.tableLocks, this.now));

  // The default branch's head commit the shown tables were read at; null when
  // it could not be read.
  headSha: string | null = null;

  #loadSeq = 0;
  #campaign: () => string;
  #ctx: (f: ForgeClient) => CommandContext;

  constructor(campaign: () => string, ctx: (f: ForgeClient) => CommandContext) {
    this.#campaign = campaign;
    this.#ctx = ctx;
    $effect(() => {
      const timer = setInterval(() => (this.now = Date.now()), 60_000);
      return () => clearInterval(timer);
    });
  }

  // Read the tracking tables (and privacy/config). Only the
  // first read shows the loading state and, when it fails, the error; refreshes
  // update the tables in place. A failed refresh keeps the shown tables: the
  // polls read them again, and a background poll's failure throws, for the
  // refresh notice. Of reads that overlap, only the latest one started is shown.
  async load(background = false) {
    const f = readForge();
    // The title is recorded under the name it was read for.
    const name = this.#campaign();
    const seq = ++this.#loadSeq;
    const login = auth.user?.login ?? null;
    if (!this.loaded) this.loading = true;
    if (!background) this.loadError = null;
    try {
      const tables = await invoke(commands.readTables, {}, this.#ctx(f));
      if (seq !== this.#loadSeq) return;
      this.readAs = login;
      this.headSha = tables.headSha;
      this.notInitialised = tables.notInitialised;
      this.isPrivate = tables.isPrivate;
      this.canPush = tables.canPush;
      this.taskDefs = changed(this.taskDefs, tables.taskDefs);
      this.rows = changed(this.rows, tables.rows);
      this.validationColumns = changed(
        this.validationColumns,
        tables.validationColumns,
      );
      this.tableLocks = changed(this.tableLocks, tables.locks);
      this.history = changed(this.history, tables.history);
      this.comments = changed(this.comments, tables.comments);
      this.pieces = changed(this.pieces, tables.pieces);
      this.logins = changed(this.logins, tables.logins);
      this.title = tables.title;
      recordCampaignTitle(name, tables.title);
      this.description = tables.description;
      this.license = tables.license;
      this.passThreshold = tables.passThreshold;
      this.allowSelfValidation = tables.allowSelfValidation;
      this.claimMinutes = tables.claimMinutes;
      this.loaded = true;
    } catch (e) {
      if (seq !== this.#loadSeq) return;
      if (background) throw e;
      if (this.loaded)
        console.warn("Refreshing the tables failed:", (e as Error).message);
      else this.loadError = campaignLoadFailure(e);
    } finally {
      if (seq === this.#loadSeq) this.loading = false;
    }
  }

  /** Whether the shown tables were read as another viewer than the present
      one. */
  readAsOther(): boolean {
    return this.loaded && (auth.user?.login ?? null) !== this.readAs;
  }

  // The push permission belongs to the viewer the tables were read as, so it
  // goes with them, as does a read still under way. The tables stay, except
  // those of a private campaign.
  dropViewer() {
    this.#loadSeq++;
    this.canPush = false;
    if (this.isPrivate) this.loaded = false;
  }
}

export interface TableSyncHooks {
  owner: () => string;
  repo: () => string;
  repoId: () => number;
  /** A background verdict on any campaign settled, before the refresh. */
  settled?: (entry: PendingVerdict) => void;
}

export class TableSync {
  refreshStatus = $state(REFRESH_OK);

  constructor(data: CampaignData, runner: CommandRunner, h: TableSyncHooks) {
    // Other people's claims, submissions, verdicts and comments: the tables are
    // read again whenever the default branch has moved since the last read.
    // Logged out, every request counts against the shared per-address limit.
    // After a logout or an expired session they are read at once as the new
    // viewer, and by every poll until that has worked.
    $effect(() => {
      const viewerChanged = data.readAsOther();
      if (viewerChanged) data.dropViewer();
      this.refreshStatus = REFRESH_OK;
      if (!h.owner() || !h.repo()) return;
      return startAutoRefresh({
        interval: () => (auth.user ? 10_000 : 300_000),
        atOnce: viewerChanged,
        held: () => !data.loaded || data.loading || runner.busy,
        poll: async () => {
          const { sha } = await readForge().getRepoHead(h.owner(), h.repo());
          if (sha !== data.headSha || data.readAsOther()) await data.load(true);
        },
        onStatus: (status) => (this.refreshStatus = status),
      });
    });

    $effect(() => {
      if (auth.status !== "loading" && h.owner() && h.repo() && !data.loaded)
        data.load();
    });

    $effect(() => runner.settle(data.history));

    // Background verdicts on this campaign refresh the tables when they land —
    // unless a command overlay is up, whose own after-refresh will catch the
    // change, or the campaign isn't resolved (nothing to refresh).
    $effect(() =>
      pendingVerdicts.onSettled((entry) => {
        h.settled?.(entry);
        if (
          entry.repoId === h.repoId() &&
          !runner.busy &&
          h.owner() &&
          h.repo()
        )
          data.load();
      }),
    );
  }
}
