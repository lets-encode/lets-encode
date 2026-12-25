import type { ForgeClient } from "./forge/types.ts";

/** Resolve a relative MEI graphic target to its repository path. */
export function resolveRepoRelativeTarget(
  fragment: string,
  target: string,
): string | null {
  if (
    !target ||
    target.startsWith("/") ||
    /^[a-z][a-z0-9+.-]*:/i.test(target) ||
    target.startsWith("//")
  ) {
    return null;
  }
  const parts = [...fragment.split("/").slice(0, -1), ...target.split("/")];
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!resolved.length) return null;
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join("/") || null;
}

/** Resolve MEI graphic targets and fetch their download URLs per directory, in parallel. */
export async function resolveFacsimileImageUrls(
  forge: Pick<ForgeClient, "getDirDownloadUrls">,
  owner: string,
  repo: string,
  fragment: string,
  targets: string[],
  ref?: string,
): Promise<string[]> {
  const paths = targets.map((target) =>
    resolveRepoRelativeTarget(fragment, target),
  );
  const directories = [
    ...new Set(
      paths.filter((path): path is string => path !== null).map(dirname),
    ),
  ];
  const listings = new Map(
    await Promise.all(
      directories.map(
        async (directory) =>
          [
            directory,
            await forge.getDirDownloadUrls(owner, repo, directory, ref),
          ] as const,
      ),
    ),
  );
  return paths.map((path) => {
    if (!path) return "";
    return listings.get(dirname(path))?.[basename(path)] ?? "";
  });
}

/** Addresses fetched less than this ago are not fetched again. */
const RENEW_AFTER_MS = 60_000;

/**
 * Keeps the image addresses last found while they are asked for under the
 * same `key`, so that another state of a score is shown without a request; an
 * answer with an address missing is asked for again. The addresses of a
 * private repository run out within minutes: `renew` fetches those last found
 * again, and gives null when they were fetched less than a minute ago.
 */
export function keptImageUrls(now: () => number = Date.now) {
  type Find = () => Promise<string[]>;
  let kept: { key: string; find: Find; at: number; whole: boolean } | null =
    null;
  let urls: Promise<string[]>;
  let renewing: Promise<string[]> | null = null;
  function fetchUrls(key: string, find: Find): Promise<string[]> {
    const entry = { key, find, at: now(), whole: true };
    kept = entry;
    urls = find();
    urls.then(
      (found) => (entry.whole = found.every(Boolean)),
      () => (entry.whole = false),
    );
    return urls;
  }
  return {
    get: (key: string, find: Find): Promise<string[]> =>
      kept?.whole && kept.key === key ? urls : fetchUrls(key, find),
    renew: async (): Promise<string[] | null> => {
      if (!renewing && kept && now() - kept.at >= RENEW_AFTER_MS)
        renewing = fetchUrls(kept.key, kept.find).finally(
          () => (renewing = null),
        );
      return renewing;
    },
  };
}

function dirname(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

function basename(path: string): string {
  const slash = path.lastIndexOf("/");
  return path.slice(slash + 1);
}
