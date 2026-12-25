// Creating the campaign repository, which the wizard's final step does before
// it commits the campaign. Creation is idempotent —
// a repository left behind by an attempt whose response never arrived (a
// network drop after GitHub created it) is adopted on the next try instead of
// failing on the name, and a transient network error is retried once before
// being surfaced.

import type { ForgeClient, RepoData } from "./forge/types.ts";
import { provider } from "./forge/config.ts";
import type { WizardClaim, WizardRepo } from "./wizard.svelte.ts";
import { claimName } from "./campaign-resolve.ts";
import type { ProgressUpdate } from "./run-watch.ts";
import { CONFIG_PATH } from "./campaign-tables.ts";
import { sleep } from "./util.ts";

/** A file of the campaign template: a generated repository has contents once it is there. */
const TEMPLATE_MARKER = ".github/workflows/caller.yml";

// A fetch that never reached the server (connection drop, DNS, CORS block)
// surfaces as a TypeError with a browser-worded message, not an API error.
const isNetworkError = (err: unknown): boolean =>
  err instanceof TypeError ||
  /networkerror|failed to fetch|load failed/i.test(
    (err as Error)?.message ?? "",
  );

async function createOrAdoptRepo(
  f: ForgeClient,
  owner: string,
  name: string,
  description: string,
): Promise<RepoData> {
  const create = () =>
    f.createRepoFromTemplate({
      templateOwner: provider.template.owner,
      templateRepo: provider.template.repo,
      owner,
      name,
      description,
      isPrivate: false,
    });
  let error: Error;
  try {
    return await create();
  } catch (err) {
    error = err as Error;
    // The request may have failed on the way back after the repository was
    // created; fall through to look for it. A transient network error with
    // no repository behind it gets one more try below.
  }

  // A lookup that fails says nothing about the repository, so its error is
  // reported rather than taken for "no repository".
  const existing = await f.getRepoInfo(owner, name);
  if (existing) {
    // Adopt it only if GitHub reports it generated from the campaign
    // template; an unrelated repository of the same name must not be
    // committed into.
    const template = `${provider.template.owner}/${provider.template.repo}`;
    if (
      existing.template_repository?.full_name.toLowerCase() ===
      template.toLowerCase()
    ) {
      // Only the final step writes config.yaml, so a repository that has one
      // holds a finished campaign, which a new setup must not take over.
      if ((await f.getRepoFile(owner, name, CONFIG_PATH)) !== null) {
        throw new Error(
          `A campaign already exists in ${owner}/${name}. ` +
            `Restart the setup under another name, or remove or rename that repository.`,
        );
      }
      return existing;
    }
    throw new Error(
      `A repository called ${owner}/${name} already exists but is not this campaign's. ` +
        `Remove or rename it, or restart the setup under another name.`,
    );
  }

  if (isNetworkError(error)) {
    await sleep(1500);
    return create();
  }
  throw error;
}

/**
 * The setup's hold of its name, extended for another day; the hold as it is
 * when the registry cannot extend it and it has not run out. Throws, for the
 * user to read, when it ran out and the name is gone or the registry does not
 * answer. `repo` is the repository made under the name, if there is one.
 */
export async function renewedClaim(
  claim: WizardClaim,
  repo: WizardRepo | null,
): Promise<WizardClaim> {
  const renewed = await claimName(claim.name, claim.token);
  if ("token" in renewed)
    return {
      name: claim.name,
      token: renewed.token,
      expiresAt: renewed.expiresAt,
    };
  if (renewed.error === "taken")
    throw new Error(
      `The reservation of “${claim.name}” ran out and the name was taken by another campaign. ${
        repo
          ? `Nothing was saved to ${repo.full_name}. Discard this setup and start again under another name.`
          : "Go back to the first step and choose another name."
      }`,
    );
  if (Date.parse(claim.expiresAt) > Date.now()) return claim;
  throw new Error(
    `The reservation of “${claim.name}” ran out and could not be renewed${"detail" in renewed && renewed.detail ? `: ${renewed.detail}` : ""}. Try again.`,
  );
}

/**
 * Ensure the repository `name` of `setup` exists and is ready to be
 * committed to, and hand it to `made` as soon as it does. Reuses the repository
 * a retry or a continued setup already created. Throws with a user-readable
 * message; progress goes to `log`.
 */
export async function ensureCampaignRepo(
  f: ForgeClient,
  userLogin: string,
  name: string,
  setup: { title: string; description: string; repo: WizardRepo | null },
  made: (repo: WizardRepo) => void,
  log: (update: ProgressUpdate) => void,
): Promise<WizardRepo> {
  // The repository may already exist from an earlier attempt that failed
  // after creating it; reuse it rather than creating a second one.
  let { repo } = setup;
  if (!repo) {
    // The repository's "About" carries the campaign's title and description
    // together. GitHub rejects a description longer than 350 characters.
    const about = [setup.title.trim(), setup.description.trim()]
      .filter(Boolean)
      .join(" — ")
      .slice(0, 350);
    log({ step: "Creating the repository" });
    const created = await createOrAdoptRepo(f, userLogin, name, about);
    repo = {
      owner: created.owner.login,
      name: created.name,
      full_name: created.full_name,
      html_url: created.html_url,
      id: created.id,
    };
    // Recorded at once: a setup continued without it would try to create a
    // second repository under a name this one already has.
    made(repo);

    // The listing topic is not stamped here: it marks a campaign, and this
    // repository is not one until the final step has set it up.
  }

  // Generating from a template is asynchronous — wait until the repo has
  // contents before anything commits onto it.
  log({ step: "Waiting for the repository" });
  await f.waitForRepoContents(repo.owner, repo.name, TEMPLATE_MARKER);
  // Without this setting GitHub does not start the campaign workflow for a
  // pull request, so no claim or submission would be processed.
  log({ step: "Allowing the campaign automation to run" });
  try {
    await f.ensureAutomationPolicy(repo.owner, repo.name);
  } catch (err) {
    throw new Error(
      `${repo.full_name} could not be set to let the campaign automation run: ${(err as Error).message}`,
    );
  }
  return repo;
}
