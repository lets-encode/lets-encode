// Shared plumbing for pages that run campaign commands: the signed-in
// viewer's identity, the forge client fallback, and the busy/progress/result
// state every command runs behind. The pages keep their own refresh logic and
// pass it to `run` as the follow-up.

import { auth, forge } from "./auth.svelte.ts";
import { meiFriendUrl } from "./forge/config.ts";
import { createForge } from "./forge/index.ts";
import { readLocal, removeLocal, writeLocal } from "./local-store.ts";
import type { ForgeClient } from "./forge/index.ts";
import { ProgressLog } from "./progress-log.svelte.ts";
import type { ProgressStep } from "./progress-log.svelte.ts";
import type { CommandContext, Result } from "./commands.ts";
import type { HistoryRow } from "./campaign-tables.ts";

/** The viewer's stable numeric account id, as the tables store it; '' when anonymous. */
export const viewerId = (): string =>
  auth.user?.id != null ? String(auth.user.id) : "";

/** The session's authenticated forge client, or an anonymous one. */
export const readForge = (): ForgeClient => forge() ?? createForge("");

// A mei-friend hand-off made from this browser, kept per campaign and task in
// localStorage so the return reaches it from any tab. The return URL alone is
// a link anyone can build; only a recorded hand-off lets it act unasked.
const handOffKey = (campaign: string, task: string) =>
  `lets-encode:editor-hand-off:${campaign}/${task}`;
// A record older than this no longer authorises a return.
const HAND_OFF_MAX_AGE_MS = 24 * 60 * 60_000;

function recordHandOff(url: string): void {
  let params: URLSearchParams;
  try {
    params = new URL(url).searchParams;
  } catch {
    return; // without the record the return asks before acting
  }
  const campaign = params.get("le_campaignname");
  const task = params.get("le_taskid");
  if (campaign && task)
    writeLocal(handOffKey(campaign, task), String(Date.now()));
}

// Commands after which no hand-off may act unasked: the task was submitted or
// given back in the app. They remove the record of their campaign and task.
const ENDS_HAND_OFF = new Set(["campaign.submitEncoding", "campaign.abandon"]);

/**
 * True when this browser handed `task` to mei-friend within the last
 * HAND_OFF_MAX_AGE_MS; the record is removed, so one hand-off authorises one
 * return.
 */
export function takeHandOff(campaign: string, task: string): boolean {
  const key = handOffKey(campaign, task);
  const recorded = Number(readLocal(key));
  removeLocal(key);
  return recorded > 0 && Date.now() - recorded < HAND_OFF_MAX_AGE_MS;
}

/** A command that finished cleanly with a mei-friend hand-off URL. */
const handsOff = (result: Result | null): boolean =>
  Boolean(result?.ok && result.outcome !== "pending" && result.meiFriendUrl);

/**
 * Navigate this tab to mei-friend for a command that finished cleanly with a
 * hand-off URL. mei-friend returns the volunteer to the campaign in the same
 * tab. A pending result keeps the link in the result banner instead.
 */
export function openMeiFriend(result: Result | null): void {
  if (handsOff(result)) window.location.assign(result!.meiFriendUrl!);
}

/** One campaign repo as a command target. */
export interface CommandTarget {
  repoId: number;
  owner: string;
  repo: string;
  /** The campaign's name in the app's URLs, which keys its hand-off records. */
  campaign?: string;
}

/** A CommandContext against `target` for the signed-in viewer. */
export const commandContext = (
  f: ForgeClient,
  target: CommandTarget,
  progress: CommandContext["progress"] = () => {},
): CommandContext => ({
  forge: f,
  ...target,
  viewer: viewerId(),
  viewerLogin: auth.user?.login ?? "",
  meiFriendUrl,
  progress,
});

/**
 * The busy flag, progress log and result banner behind a page's commands,
 * plus the run wrapper that maintains them around one command invocation.
 */
export class CommandRunner {
  busy = $state(false);
  /** True once the command has ended with an error or a warning and the overlay
   * waits to be dismissed. */
  held = $state(false);
  /** False while a background-kind command runs: it shows no busy overlay —
   * its progress renders at the acted-on comment, composer or task instead. */
  overlay = $state(true);
  readonly log = new ProgressLog();
  result = $state<Result | null>(null);
  private release: (() => void) | null = null;
  /** Settles when the last queued command has finished. */
  private queue: Promise<void> = Promise.resolve();
  /** The running command's id, from the `command` progress update. */
  private command = "";
  /** The running command's task, from the `command` progress update. */
  private task = "";
  /** The campaign of the latest context. */
  private campaign = "";

  /** A CommandContext against `target`, its progress wired to the busy log. */
  context(
    f: ForgeClient,
    { campaign, ...target }: CommandTarget,
  ): CommandContext {
    this.campaign = campaign ?? "";
    return commandContext(f, target, (u) => {
      if (u.command) {
        this.command = u.command;
        this.task = u.task ?? "";
        this.overlay = !u.background;
      }
      if (u.step) this.log.step(u.step);
      if (u.detail) this.log.detail(u.detail);
      if (u.note !== undefined) this.log.note = u.note;
    });
  }

  /**
   * Run one command behind the busy overlay and keep its result for the
   * banner. An error, or a result still pending or partly done, holds the
   * overlay open until dismiss() — the overlay's Continue button. `after` runs
   * next, while still busy — the page's refresh (or navigation) after a
   * command lands — and the overlay closes. A clean mei-friend hand-off
   * neither holds nor runs `after`: the page is left for mei-friend right
   * away, or, with `holdHandOff`, once Continue is pressed. A command run
   * while another one is still running starts once that one has finished.
   * Resolves to the command's result.
   */
  run(
    command: () => Promise<Result>,
    after?: (result: Result) => Promise<void> | void,
  ): Promise<Result> {
    const turn = this.queue.then(() => this.#run(command, after));
    this.queue = turn.then(
      () => {},
      () => {},
    );
    return turn;
  }

  async #run(
    command: () => Promise<Result>,
    after?: (result: Result) => Promise<void> | void,
  ): Promise<Result> {
    this.busy = true;
    this.overlay = true;
    this.command = "";
    this.task = "";
    this.log.clear();
    try {
      const result = (this.result = await command());
      if (result?.meiFriendUrl) recordHandOff(result.meiFriendUrl);
      if (
        result?.ok &&
        ENDS_HAND_OFF.has(this.command) &&
        this.campaign &&
        this.task
      )
        removeLocal(handOffKey(this.campaign, this.task));
      // A command that resolved to an error stopped in its open step; mark
      // it so the log shows where, rather than closing it as got-through.
      if (result?.error) this.log.fail();
      else this.log.done();
      this.logTiming(!result?.error);
      // A background command holds nobody: no overlay stop, no banner —
      // the task's run state carries on from here. Without an overlay there
      // is no Continue button, so nothing to hold for either.
      if (handsOff(result) && !result.holdHandOff) return result;
      const warns =
        Boolean(result?.error) ||
        result?.outcome === "pending" ||
        result?.outcome === "partial";
      if (warns && !result.background && this.overlay) {
        this.held = true;
        await new Promise<void>((resolve) => (this.release = resolve));
        this.release = null;
        this.held = false;
      }
      if (handsOff(result)) return result;
      if (after) await after(result);
      return result;
    } finally {
      this.log.done();
      this.held = false;
      this.busy = false;
    }
  }

  /**
   * End a pending result once the tables' `history` records the decision on
   * its pull request: an accepted one leaves no banner, since the tables show
   * it, a rejected one an error.
   */
  settle(history: HistoryRow[]): void {
    const { result } = this;
    if (result?.outcome !== "pending" || !result.pr) return;
    const row = history.find((h) => Number(h.pr) === result.pr);
    if (!row) return;
    this.result =
      row.outcome === "rejected"
        ? {
            error: `Submission #${result.pr} was rejected. The submission gives the reason.`,
            prUrl: result.prUrl,
          }
        : null;
  }

  /** Take away the notice of a command that worked and left nothing to say;
      an error, or a result still pending or partly done, stays. */
  clearSuccess(): void {
    if (this.result?.ok && !this.result.outcome) this.result = null;
  }

  /** Close a finished command's overlay (its Continue button). */
  dismiss(): void {
    this.release?.();
  }

  // One machine-readable line per finished command, with the overlay's step
  // times, so the timings can be copied from the console or collected by
  // tooling. Durations mirror the overlay: a step's self-measured tookMs when
  // it reported one, otherwise how long the step was open.
  private logTiming(ok: boolean): void {
    const stepMs = (step: ProgressStep) =>
      step.tookMs ?? (step.endedAt ?? step.startedAt) - step.startedAt;
    const seconds = (ms: number) => Math.round(ms / 100) / 10;
    console.info(
      "[overlay-timing] " +
        JSON.stringify({
          command: this.command,
          steps: this.log.steps.map((step) => ({
            label: step.label,
            s: seconds(stepMs(step)),
          })),
          total_s: seconds(
            this.log.steps.reduce((sum, step) => sum + stepMs(step), 0),
          ),
          ok,
        }),
    );
  }
}
