// Resolve a campaign URL (which carries only the campaign NAME) to the repo it
// addresses, and register/look up names in the slug registry.
//
// The registry (see broker/registry.py) is the authoritative — and sole — name →
// repo-id map: the repo id is stable across renames/transfers, so resolving a
// name to its id and then to the repo's current owner/name (getRepoById)
// survives a rename that a bare name→search never could. The registry is reached
// same-origin via the /registry mount, so no CORS is involved. A
// name without a campaign is a registry answer (status `free`); an unreachable
// registry is a failure, never a miss. There is no name-search fallback.

import { provider, registryUrl } from "./forge/config.ts";
import {
  brokerFetch,
  RateLimitError,
  RATE_LIMIT_HEADLINE,
} from "./forge/github-rest.ts";
import type { ForgeClient } from "./forge/types.ts";
import { readLocal, removeLocal, writeLocal } from "./local-store.ts";

/** A campaign name resolved to its repo's stable id and current owner/name. */
export interface ResolvedCampaign {
  repoId: number;
  owner: string;
  repo: string;
}

/** A slug's state in the registry. */
export interface SlugInfo {
  name: string;
  status: "free" | "pending" | "active" | "reserved" | "tombstoned";
  /** Which forge repo_id belongs to (e.g. 'github'); null unless active. */
  forge: string | null;
  repo_id: number | null;
}

// Whether the registry holds `name` for repo id `repoId`, per id and name.
const registrations = new Map<string, Promise<boolean>>();

/**
 * Whether the registry holds `name` as the live campaign of repo `repoId` on
 * this deployment's forge. Answers are kept for the session; an unreachable
 * registry answers true and is asked again next time.
 */
export function registeredAs(repoId: number, name: string): Promise<boolean> {
  const key = `${repoId}/${name}`;
  let known = registrations.get(key);
  if (!known) {
    known = lookupSlug(name).then(
      (info) =>
        info?.status === "active" &&
        info.repo_id === repoId &&
        (info.forge ?? provider.id) === provider.id,
      () => {
        registrations.delete(key);
        return true;
      },
    );
    registrations.set(key, known);
  }
  return known;
}

/**
 * Look up a name in the registry, or null for a malformed name (400), which no
 * campaign can have. Throws when the registry cannot be reached or does not
 * answer with the name's state.
 */
export async function lookupSlug(name: string): Promise<SlugInfo | null> {
  let res: Response;
  try {
    res = await brokerFetch(
      `${registryUrl}/api/slug/${encodeURIComponent(name)}`,
      {
        headers: { Accept: "application/json" },
        cache: "no-store",
      },
    );
  } catch {
    throw new Error("The campaign registry could not be reached.");
  }
  if (res.status === 400) return null;
  if (!res.ok)
    throw new Error(
      `The campaign registry answered with status ${res.status}.`,
    );
  const info = (await res.json().catch(() => null)) as SlugInfo | null;
  if (!info?.status)
    throw new Error("The campaign registry did not report the name’s state.");
  return info;
}

/** A held name's token, or why the name could not be held. */
export type ClaimResult =
  | { token: string; expiresAt: string }
  | { error: "taken" | "invalid" | "limit" }
  /** `detail` is the registry's answer when it gave one. */
  | { error: "unreachable"; detail?: string };

/**
 * The registry's answer to a failed request: its error text, or the message of
 * a GitHub answer it passed on, and the status.
 */
async function registryRefusal(res: Response): Promise<string> {
  const { error, message } = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
  };
  return `${error || message || "no reason given"} (${res.status})`;
}

/** A new token to claim a name under. */
export const newClaimToken = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/**
 * Hold a name in the registry before the repo it will belong to exists, so the
 * rest of a campaign's setup cannot lose it. The token is the right to register
 * the name later, or to give it back. Claiming again with the same token
 * extends the hold, also when the first answer never arrived. The hold itself
 * runs out (see the registry's CLAIM_TTL_MINUTES), which only means someone else
 * may take the name from then on — the token keeps working until they do.
 */
export async function claimName(
  name: string,
  token: string,
): Promise<ClaimResult> {
  try {
    const res = await brokerFetch(`${registryUrl}/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, claim_token: token }),
    });
    if (res.ok) {
      const held = (await res.json()) as {
        claim_token: string;
        expires_at: string;
      };
      return { token: held.claim_token, expiresAt: held.expires_at };
    }
    if (res.status === 409) return { error: "taken" };
    if (res.status === 422) return { error: "invalid" };
    // The login holds the registry's limit of claims (MAX_PENDING_CLAIMS).
    if (res.status === 429) {
      const { reason } = (await res
        .clone()
        .json()
        .catch(() => ({}))) as {
        reason?: string;
      };
      if (reason === "too_many_claims") return { error: "limit" };
    }
    return { error: "unreachable", detail: await registryRefusal(res) };
  } catch {
    return { error: "unreachable" };
  }
}

/** Whether `name` is registered as the campaign of repo `repoId`, asked of the
    registry anew; throws when it does not answer. */
export async function isRegistered(
  name: string,
  repoId: number,
): Promise<boolean> {
  const info = await lookupSlug(name);
  return info?.status === "active" && info.repo_id === repoId;
}

// The tokens names were asked for under, by account and name, kept in the
// browser until the name is registered, given back or refused: a name whose
// claim was not answered, or which could not be given back, can be claimed
// again under its token.
const heldKey = (owner: string, name: string) =>
  `lets-encode:held-name:${owner}/${name}`;

/** The token this browser holds `name` under, or may hold it; null for none. */
export const heldToken = (owner: string, name: string): string | null =>
  readLocal(heldKey(owner, name));

export const forgetHeldName = (owner: string, name: string): void =>
  removeLocal(heldKey(owner, name));

// The names being given back.
const releases = new Map<string, Promise<boolean>>();

/** Hold `name` for `owner` (claimName), under the token kept for it if any. A
    release of it under way is waited for, since it could end the new hold. */
export async function reserveName(
  owner: string,
  name: string,
): Promise<ClaimResult> {
  await releases.get(heldKey(owner, name));
  const token = heldToken(owner, name) ?? newClaimToken();
  writeLocal(heldKey(owner, name), token);
  const result = await claimName(name, token);
  if ("error" in result && result.error !== "unreachable")
    forgetHeldName(owner, name);
  return result;
}

/** Give `owner`'s hold of a name back (releaseClaim). Not given back, its token
    stays kept. */
export async function giveNameBack(
  owner: string,
  { name, token }: { name: string; token: string },
): Promise<boolean> {
  const key = heldKey(owner, name);
  writeLocal(key, token);
  const release = releaseClaim(name, token);
  releases.set(key, release);
  const released = await release;
  releases.delete(key);
  if (released) forgetHeldName(owner, name);
  return released;
}

/**
 * Give a held name back, so a campaign renamed before its repo exists does not
 * leave its first name held. True also when the name is not held under this
 * token any more. Best-effort: false means the name stays held until the
 * registry's hold runs out, which frees it without anyone acting.
 */
export async function releaseClaim(
  name: string,
  token: string,
): Promise<boolean> {
  try {
    const res = await brokerFetch(
      `${registryUrl}/claim/${encodeURIComponent(name)}`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ claim_token: token }),
      },
    );
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

/** What a failed releaseClaim of `name` means for the name. */
export const releaseFailedNote = (name: string): string =>
  `“${name}” could not be given back, so it stays reserved for up to 24 hours before it is free again.`;

/** The outcome of registering a name against a repo id. */
export type RegisterResult =
  | "ok"
  | "conflict"
  | "renamed"
  | "repo_taken"
  | "invalid"
  /** `error` is the registry's answer, "" when it gave none. */
  | { error: string };

/**
 * Register a campaign name against its repo id on `forge`, after the repo has
 * been created, presenting the token the name was held under. Idempotent for the
 * same (forge, repo id). 'conflict' means the name now belongs to a different
 * repo; 'renamed' that the repo no longer has the campaign's name;
 * 'repo_taken' that the repo is registered under another name; 'invalid' that
 * the name isn't a valid slug.
 */
export async function registerCampaign(
  name: string,
  repoId: number,
  forge: string,
  claimToken: string,
): Promise<RegisterResult> {
  try {
    const res = await brokerFetch(`${registryUrl}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        repo_id: repoId,
        forge,
        claim_token: claimToken,
      }),
    });
    if (res.ok) return "ok";
    if (res.status === 409) {
      const { reason } = (await res.json().catch(() => ({}))) as {
        reason?: string;
      };
      if (reason === "repo_name") return "renamed";
      if (reason === "repo_taken") return "repo_taken";
      return "conflict";
    }
    if (res.status === 422) return "invalid";
    return { error: await registryRefusal(res) };
  } catch {
    return { error: "" };
  }
}

/**
 * Message for a campaign that could not be loaded: its resolution FAILED
 * (resolveCampaign threw — the forge request errored, e.g. the API rate limit)
 * as opposed to a genuine miss (resolveCampaign returned null), or its tables
 * could not be read. A failed resolution must never be presented as "campaign
 * not found". A reached request limit gets RATE_LIMIT_HEADLINE as its headline.
 */
export function campaignLoadFailure(e: unknown): string {
  if (e instanceof RateLimitError)
    return `${RATE_LIMIT_HEADLINE}: ${e.message}`;
  return `The campaign could not be loaded: ${e instanceof Error ? e.message : String(e)}`;
}

/**
 * Resolve a campaign name to its repo via the registry (name → stable repo id →
 * current owner/name). Returns null when no campaign of that name can be found.
 * Throws when the registry lookup or the forge lookup of the registry's repo id
 * (getRepoById) fails — a failure, not a miss. A caller
 * that has already looked the name up passes its `SlugInfo` to save the second
 * registry round trip.
 */
export async function resolveCampaign(
  f: ForgeClient,
  campaign: string,
  info?: SlugInfo | null,
): Promise<ResolvedCampaign | null> {
  if (info === undefined) info = await lookupSlug(campaign);
  // Only resolve a registry hit whose forge matches this deployment's — a repo
  // id is only meaningful on its own forge, so a foreign-forge entry is not
  // reachable here (and its id must never be fed to this forge's client). The
  // registry is the sole source of truth: a miss is a genuine "not found",
  // never a silent name-search fallback.
  if (
    info?.status === "active" &&
    info.repo_id != null &&
    (info.forge ?? provider.id) === provider.id
  ) {
    const ref = await f.getRepoById(info.repo_id);
    if (ref) return { repoId: ref.id, owner: ref.owner, repo: ref.repo };
  }
  return null;
}
