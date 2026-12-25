// Starting the campaign's clean-up run for submissions left open: their own
// run failed or never started, and nobody follows them. The scheduled run
// processes them as well, but GitHub can delay it by hours.

import { isCampaignOperation } from "./coordinator-policy.ts";
import type { ForgeClient } from "./forge/types.ts";

/** A submission open for longer than this is left over. */
export const LEFT_OPEN_MS = 10 * 60_000;
/** The clean-up is started at most once in this time, whoever starts it. */
export const CLEAN_UP_PAUSE_MS = 30 * 60_000;

// The workflow files that start the clean-up on workflow_dispatch, in the
// order they are tried. A campaign without maintenance.yml has the schedule in
// caller.yml; and GitHub starts nothing from maintenance.yml while it has the
// file disabled, which it does after 60 days without activity.
const CLEAN_UP_WORKFLOWS = ["maintenance.yml", "caller.yml"];

/**
 * Start the clean-up when a submission of the campaign is left open and none
 * was started within CLEAN_UP_PAUSE_MS. Needs push access. Returns the
 * workflow file started, or null; throws when the open submissions cannot be
 * read or no file could be started.
 */
export async function startCleanUp(
  f: ForgeClient,
  owner: string,
  repo: string,
): Promise<string | null> {
  const now = Date.now();
  const open = await f.listOpenChangeRequests(owner, repo);
  const left = open.some(
    (pr) =>
      !pr.draft &&
      pr.user.type === "User" &&
      now - Date.parse(pr.created_at) > LEFT_OPEN_MS &&
      isCampaignOperation([], pr.body, pr.head.ref),
  );
  if (!left) return null;
  const { branch } = await f.getRepoHead(owner, repo);
  let failure: unknown;
  for (const workflow of CLEAN_UP_WORKFLOWS) {
    try {
      const started = await f.listWorkflowRuns(owner, repo, workflow, {
        event: "workflow_dispatch",
      });
      if (
        started.some(
          (run) => now - Date.parse(run.created_at) < CLEAN_UP_PAUSE_MS,
        )
      )
        return null;
      await f.dispatchWorkflow(owner, repo, workflow, branch);
      return workflow;
    } catch (e) {
      console.warn("[clean-up]", workflow, (e as Error).message);
      failure = e;
    }
  }
  throw failure;
}
