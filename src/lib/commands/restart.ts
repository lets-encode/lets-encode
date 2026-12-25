// Starting the run of a submission's pull request again, once: the app closes
// the pull request and reopens it, which GitHub answers with a new run. A
// comment of the submitting account, posted before the closing, marks the
// restart. It says who restarts when two tabs try at once, keeps a later
// visit from restarting again, and tells a pull request closed for a moment
// from a rejected one.
//
// A pull request the app closed must be opened again, also when the
// connection fails or the page is left right after the closing. The browser
// therefore keeps a note of it from before the closing until it is known to be
// open or decided. While there is a note, a wait for the pull request does not
// end for want of an answer, and the next visit of the account reopens it.

import { ApiError, isTransientError } from "../forge/github-rest.ts";
import type { PullRequestComment } from "../forge/types.ts";
import {
  localKeys,
  readLocal,
  readLocalJson,
  removeLocal,
  writeLocal,
} from "../local-store.ts";
import { sleep } from "../util.ts";
import type { CommandContext } from "./core.ts";

/** A pull request without a run for this long counts as one GitHub starts none for. */
export const RUN_MISSING_MS = 60_000;
/** How long a pull request stays closed by a restart before a follower reopens it. */
export const REOPEN_AFTER_MS = 15_000;

const RESTART_MARK = "<!-- lets-encode-restart -->";
const RESTART_COMMENT = `The app closes this pull request and reopens it, so that the campaign automation processes it. This happens once.\n\n${RESTART_MARK}`;
// The pauses before the attempts to reopen a pull request.
const REOPEN_PAUSES_MS = [0, 2_000, 4_000, 8_000, 16_000];

/** After this long a noted pull request is given up: the clean-up closes older ones. */
const NOTE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/** The campaign repository of a noted pull request. */
type Target = { repoId: number; owner: string; repo: string };
interface Note extends Target {
  pr: number;
  /** When it was closed, epoch milliseconds. */
  at: number;
}

const notePrefix = (viewer: string) => `lets-encode:reopen:${viewer}:`;
const noteKey = ({ viewer, repoId }: CommandContext, pr: number) =>
  `${notePrefix(viewer)}${repoId}/${pr}`;

/** Whether the pull request was closed by a restart and is not known to be open again. */
export function toReopen(ctx: CommandContext, pr: number): boolean {
  const note = readLocalJson(noteKey(ctx, pr)) as Note | null;
  return note !== null && Date.now() - note.at <= NOTE_MAX_AGE_MS;
}

/** The pull request is decided, or cannot be reopened. */
export const forgetReopening = (ctx: CommandContext, pr: number): void =>
  removeLocal(noteKey(ctx, pr));

/**
 * The pull request was seen open. A note younger than REOPEN_AFTER_MS stays:
 * the closing it announces may still be on its way.
 */
export function seenOpen(ctx: CommandContext, pr: number): void {
  const note = readLocalJson(noteKey(ctx, pr)) as Note | null;
  if (note && Date.now() - note.at >= REOPEN_AFTER_MS) forgetReopening(ctx, pr);
}

const isMark = (comment: PullRequestComment | undefined): boolean =>
  comment?.body.includes(RESTART_MARK) ?? false;

const ownComments = (
  { forge, owner, repo, viewer }: CommandContext,
  pr: number,
) => forge.listCommentsBy(owner, repo, pr, viewer);

/**
 * Whether a closed pull request without a decision was closed by a restart:
 * the submitting account's last comment on it is the restart's.
 */
export const closedByRestart = async (
  ctx: CommandContext,
  pr: number,
): Promise<boolean> => isMark((await ownComments(ctx, pr)).at(-1));

/**
 * Reopen a pull request, trying again for half a minute. False when GitHub
 * refuses it; null when it stays closed, or may, for want of an answer.
 */
export async function reopen(
  ctx: CommandContext,
  pr: number,
): Promise<boolean | null> {
  const { forge: f, owner, repo } = ctx;
  let refused = false;
  for (const pause of REOPEN_PAUSES_MS) {
    if (pause) await sleep(pause);
    try {
      await f.reopenPullRequest(owner, repo, pr);
      forgetReopening(ctx, pr);
      return true;
    } catch (e) {
      // 401: the session ended, which says nothing about the pull request.
      refused =
        e instanceof ApiError && e.status !== 401 && !isTransientError(e);
      console.warn("[pr] could not reopen PR", pr, (e as Error).message);
    }
  }
  // The answer to a request that reached GitHub can be lost.
  try {
    if ((await f.getPullRequestState(owner, repo, pr)) === "open") {
      forgetReopening(ctx, pr);
      return true;
    }
  } catch {
    return null;
  }
  return refused ? false : null;
}

/**
 * Restart a pull request's run unless that has happened before.
 * `at`: when the one restart began, by this call or an earlier one (epoch
 * milliseconds, GitHub's clock); the pull request may still be closed where
 * reopening it failed. "failed": nothing was restarted, and it is open.
 */
export async function restartOnce(
  ctx: CommandContext,
  pr: number,
): Promise<{ at: number } | "failed"> {
  const { forge: f, owner, repo } = ctx;
  let mark: PullRequestComment;
  try {
    const earlier = (await ownComments(ctx, pr)).find(isMark);
    if (earlier) return { at: Date.parse(earlier.created_at) };
    mark = await f.commentOnPullRequest(owner, repo, pr, RESTART_COMMENT);
    // Another tab may have marked it at the same time: the first mark counts.
    const first = (await ownComments(ctx, pr)).find(isMark);
    if (first && first.id !== mark.id)
      return { at: Date.parse(first.created_at) };
  } catch (e) {
    console.warn("[pr] could not mark the restart:", (e as Error).message);
    return "failed";
  }
  console.log("[pr] closing and reopening PR", pr, "to start its run again");
  const note: Note = {
    repoId: ctx.repoId,
    owner,
    repo,
    pr,
    at: Date.now(),
  };
  writeLocal(noteKey(ctx, pr), JSON.stringify(note));
  let closed = true;
  try {
    await f.closePullRequest(owner, repo, pr);
  } catch (e) {
    // The request may have reached GitHub, so the pull request is reopened
    // all the same.
    console.warn("[pr] could not close PR", pr, (e as Error).message);
    closed = false;
  }
  const open = await reopen(ctx, pr);
  return open && !closed ? "failed" : { at: Date.parse(mark.created_at) };
}

/**
 * Reopen the pull requests `viewer` left closed in this browser: the page was
 * left, or the connection failed, between closing and reopening. One that is
 * open or that the automation has answered needs nothing. `contextFor` builds
 * a command context for a campaign repository. What cannot be read stays
 * noted for the next visit.
 */
export async function reopenLeftClosed(
  viewer: string,
  contextFor: (target: Target) => CommandContext,
): Promise<void> {
  for (const key of localKeys(notePrefix(viewer))) {
    const note = readLocalJson(key) as Note | null;
    if (!note || Date.now() - note.at > NOTE_MAX_AGE_MS) {
      removeLocal(key);
      continue;
    }
    // Another tab may be about to reopen it.
    const pause = REOPEN_AFTER_MS - (Date.now() - note.at);
    if (pause > 0) await sleep(pause);
    if (readLocal(key) === null) continue;
    const { repoId, owner, repo, pr } = note;
    const ctx = contextFor({ repoId, owner, repo });
    try {
      if (
        (await ctx.forge.getPullRequestState(owner, repo, pr)) === "open" ||
        (await ctx.forge.getLastIssueComment(owner, repo, pr)) !== null ||
        (await reopen(ctx, pr)) === false
      )
        removeLocal(key);
    } catch (e) {
      console.warn("[pr] could not look at PR", pr, (e as Error).message);
    }
  }
}
