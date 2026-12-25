// The commands a task's own page runs: claiming and deciding its review,
// giving back a claim, and its comments. Each runs through the page's command
// runner, which shows the busy overlay and its result, and reads again what
// the page shows afterwards.

import { goto } from "$app/navigation";
import { forge } from "./auth.svelte.ts";
import type { CommandRunner } from "./command-runner.svelte.ts";
import type { ForgeClient } from "./forge/types.ts";
import { commands, invoke, commentInput } from "./commands.ts";
import type {
  CommandContext,
  CommentAnchorInput,
  FailComment,
  Result,
} from "./commands.ts";

export interface TaskCommandHooks {
  campaign: () => string;
  task: () => string;
  ctx: (f: ForgeClient) => CommandContext;
  /** Read again what a command changed. */
  reload: () => Promise<void>;
  /** Read the comments again. */
  reloadComments: () => Promise<void>;
  /** The page is left for the campaign after a command; `submitted` when its
      submission is still being processed in the background. */
  leaving?: (submitted: boolean) => Promise<void> | void;
}

export class TaskCommands {
  #runner: CommandRunner;
  #h: TaskCommandHooks;

  constructor(runner: CommandRunner, h: TaskCommandHooks) {
    this.#runner = runner;
    this.#h = h;
  }

  /**
   * Run a command behind the overlay, then reload. `overviewOnSuccess`
   * returns to the campaign once the command is through instead. `quiet`
   * leaves no notice when it worked: the panel's first line says so.
   */
  run = async (
    command: (c: CommandContext) => Promise<Result>,
    opts: { overviewOnSuccess?: boolean; quiet?: boolean } = {},
  ) => {
    const f = forge();
    if (!f) return null;
    return this.#runner.run(
      () => command(this.#h.ctx(f)),
      async (result) => {
        // A rejected command changed nothing worth reloading for — and a
        // reload would discard the work the volunteer may retry from.
        if (result.error) return;
        if (opts.overviewOnSuccess) {
          // Still processing: the page and its work stay as they are.
          if (!result.ok || result.outcome === "pending") return;
          await this.#h.leaving?.(result.background === true);
          await goto(`/${this.#h.campaign()}`);
          return;
        }
        // A background command changed nothing yet: the page reloads when its
        // verdict lands.
        if (result.background) return;
        await this.#h.reload();
        if (opts.quiet) this.#runner.clearSuccess();
      },
    );
  };

  /** Give back the viewer's claim: the task's ('' subtask) or its review. */
  abandon = (subtask_id: string) =>
    this.run(
      (c) =>
        invoke(commands.abandon, { task_id: this.#h.task(), subtask_id }, c),
      { overviewOnSuccess: true },
    );

  claimReview = (subtask_id: string) =>
    this.run(
      (c) =>
        invoke(
          commands.claimValidation,
          { task_id: this.#h.task(), subtask_id },
          c,
        ),
      { quiet: true },
    );

  validate = (subtask_id: string, verdict: string, comments?: FailComment[]) =>
    this.run(
      (c) =>
        invoke(
          commands.submitValidation,
          {
            task_id: this.#h.task(),
            subtask_id,
            verdict,
            ...(comments ? { comments } : {}),
          },
          c,
        ),
      { overviewOnSuccess: true },
    );

  postComment = (
    task_id: string,
    kind: string,
    body: string,
    parent_id: string,
    at?: CommentAnchorInput,
  ) =>
    this.#comment((c) =>
      invoke(
        commands.submitComment,
        commentInput(task_id, kind, body, parent_id, at),
        c,
      ),
    );

  resolveComment = (comment_id: string) =>
    this.#comment((c) => invoke(commands.resolveComment, { comment_id }, c));

  async #comment(command: (c: CommandContext) => Promise<Result>) {
    const f = forge();
    if (!f) return null;
    return this.#runner.run(
      () => command(this.#h.ctx(f)),
      async (result) => {
        if (!result.error && !result.background) await this.#h.reloadComments();
      },
    );
  }
}
