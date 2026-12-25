import { test, before, type TestContext } from "node:test";
import assert from "node:assert/strict";

import {
  SESSION,
  routeSessionVia,
  getRepoAccess,
  getRepoFile,
  getRepoFilesBatch,
  getRepoHeadFiles,
  getPullRequest,
  getPullRequestState,
  getPullRequestDetails,
  getPullRequestFiles,
  getLastIssueComment,
  searchReposByTopic,
  commentAndClosePr,
  commitFiles,
  commitToBranch,
  BranchMovedError,
  MAX_ONE_REQUEST_COMMIT_BYTES,
  ApiError,
  ensureFork,
  ForkDivergedError,
  isTransientError,
  fastForwardBranch,
  deleteBranch,
  openChangePr,
  RateLimitError,
  getGitHubRequestTelemetry,
  getAuthenticatedUser,
  brokerFetch,
  onSessionRejected,
  clearRequestCaches,
} from "../forge/github-rest.ts";

before(() => routeSessionVia("/auth/proxy/api.github.com"));

const file = (index: number) => ({
  filename: `sources/${index}.mei`,
  status: "modified",
});

type Call = { url: string; method: string; body: any; headers: Headers };

// Answer every fetch with `answer`; returns the requests made so far.
function mockFetch(
  t: TestContext,
  answer: (call: Call) => Response | Promise<Response>,
): Call[] {
  const calls: Call[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : null,
        headers: new Headers(init?.headers),
      };
      calls.push(call);
      return answer(call);
    },
  );
  return calls;
}

// Mock fetch with the Git Data API routes a commit goes through: the base
// commit lookup, blob, tree and commit creation, and the ref update. `extra`
// answers a request before those routes.
const gitDataMock = (
  t: TestContext,
  extra?: (url: string, method: string) => Response | undefined,
): Call[] =>
  mockFetch(t, ({ url, method }) => {
    const answered = extra?.(url, method);
    if (answered) return answered;
    if (url.endsWith("/git/commits/base-sha"))
      return Response.json({ tree: { sha: "base-tree" } });
    if (url.endsWith("/git/blobs"))
      return Response.json({ sha: "binary-blob" });
    if (url.endsWith("/git/trees")) return Response.json({ sha: "new-tree" });
    if (url.endsWith("/git/commits"))
      return Response.json({ sha: "new-commit" });
    if (url.includes("/git/refs/heads/") && method === "PATCH")
      return Response.json({});
    throw new Error(`Unexpected request: ${method} ${url}`);
  });

const urlsOf = (calls: Call[]) => calls.map((c) => c.url);
// The requests of a commit as "METHOD path", the API root left out.
const writesOf = (calls: Call[]) =>
  calls.map(
    (c) =>
      `${c.method} ${new URL(c.url).pathname.replace(/^\/repos\/owner\/repo/, "")}`,
  );
/** The page each request asked for; null for none. */
const pagesOf = (calls: Call[]) =>
  calls.map((c) => new URL(c.url).searchParams.get("page"));

test("getPullRequestFiles reads every page before returning the PR boundary", async (t) => {
  const calls = mockFetch(t, () => Response.json([file(100)]));

  const files = await getPullRequestFiles(
    "token",
    "owner",
    "repo",
    7,
    101,
    Array.from({ length: 100 }, (_, i) => file(i)),
  );
  assert.equal(files.length, 101);
  assert.deepEqual(pagesOf(calls), ["2"]);
});

test("getPullRequestFiles fails closed when GitHub returns a partial list", async (t) => {
  mockFetch(t, () => Response.json([]));
  await assert.rejects(
    getPullRequestFiles("token", "owner", "repo", 7, 101, [file(0)]),
    /Incomplete pull-request file list: expected 101, received 1/,
  );
});

test("getRepoFile with maxBytes skips a larger file before downloading it", async (t) => {
  const calls = mockFetch(t, () =>
    Response.json({ size: 2_000_000, encoding: "none", content: "" }),
  );
  assert.equal(
    await getRepoFile(
      "token",
      "owner",
      "repo",
      "sources/p/score.mei",
      undefined,
      1_000_000,
    ),
    null,
  );
  assert.equal(calls.length, 1);
});

test("getPullRequestFiles rejects PRs beyond GitHub’s inspection limit without fetching", async (t) => {
  const calls = mockFetch(t, () => Response.json([]));
  await assert.rejects(
    getPullRequestFiles("token", "owner", "repo", 7, -1, []),
    /invalid changed-file count/,
  );
  await assert.rejects(
    getPullRequestFiles("token", "owner", "repo", 7, 1.5, []),
    /invalid changed-file count/,
  );
  await assert.rejects(
    getPullRequestFiles("token", "owner", "repo", 7, 3001, []),
    /3,000-file inspection limit/,
  );
  assert.equal(calls.length, 0);
});

const bot = { login: "github-actions[bot]" };

test("getLastIssueComment skips comments by other accounts", async (t) => {
  mockFetch(t, () =>
    Response.json([
      { body: "✅ Claim accepted.", user: bot },
      { body: "❌ forged", user: { login: "someone" } },
    ]),
  );
  assert.equal(
    await getLastIssueComment("token", "owner", "repo", 7),
    "✅ Claim accepted.",
  );
});

test("getLastIssueComment follows the Link header to the newest comment", async (t) => {
  const calls = mockFetch(t, ({ url }) => {
    const page = new URL(url).searchParams.get("page");
    if (page === "3")
      return Response.json([{ body: "newest verdict", user: bot }]);
    return Response.json([{ body: "oldest comment", user: bot }], {
      headers: {
        Link: '<https://api.github.com/repos/owner/paged/issues/7/comments?per_page=100&page=2>; rel="next", <https://api.github.com/repos/owner/paged/issues/7/comments?per_page=100&page=3>; rel="last"',
      },
    });
  });
  assert.equal(
    await getLastIssueComment("token", "owner", "paged", 7),
    "newest verdict",
  );
  assert.deepEqual(pagesOf(calls), [null, "3"]);
});

test("getLastIssueComment without pagination returns the only comment, or null", async (t) => {
  const calls = mockFetch(t, () =>
    Response.json([{ body: "only comment", user: bot }]),
  );
  assert.equal(
    await getLastIssueComment("token", "owner", "single", 7),
    "only comment",
  );
  assert.equal(calls.length, 1);
  mockFetch(t, () => Response.json([]));
  assert.equal(
    await getLastIssueComment("token", "owner", "no-comments", 7),
    null,
  );
});

test("getRepoFile falls back to the raw media type when inline content is unavailable", async (t) => {
  const calls = mockFetch(t, ({ headers }) =>
    headers.get("Accept") === "application/vnd.github.raw"
      ? new Response("large file text")
      : Response.json({ content: "", encoding: "none", sha: "blob-sha" }),
  );
  assert.equal(
    await getRepoFile("token", "owner", "large", "big.mei"),
    "large file text",
  );
  assert.equal(
    calls.at(-1)?.headers.get("Accept"),
    "application/vnd.github.raw",
  );
});

/** Answers for a large file; `raw` is the version its download carries. */
function mockLargeFile(
  t: TestContext,
  file: () => { sha: string; raw?: string },
) {
  const calls = mockFetch(t, ({ headers }) => {
    const { sha, raw = sha } = file();
    return isDownload(headers)
      ? new Response(`text of ${raw}`, { headers: { ETag: `"${raw}"` } })
      : Response.json({ content: "", encoding: "none", sha });
  });
  return { downloads: () => calls.filter((c) => isDownload(c.headers)).length };
}
const isDownload = (headers: Headers) =>
  headers.get("Accept") === "application/vnd.github.raw";

test("getRepoFile downloads a large file again only when its content changed", async (t) => {
  clearRequestCaches();
  let sha = "v1";
  const { downloads } = mockLargeFile(t, () => ({ sha }));
  const read = (ref: string) =>
    getRepoFile("token", "owner", "kept", "big.mei", ref);
  assert.equal(await read("main"), "text of v1");
  assert.equal(await read("main"), "text of v1");
  // The same content on another branch.
  assert.equal(await read("task"), "text of v1");
  assert.equal(downloads(), 1);
  sha = "v2";
  assert.equal(await read("main"), "text of v2");
  assert.equal(downloads(), 2);
  clearRequestCaches();
  assert.equal(await read("main"), "text of v2");
  assert.equal(downloads(), 3);
});

test("getRepoFile does not keep a large file that changed between its two requests", async (t) => {
  clearRequestCaches();
  let file: { sha: string; raw?: string } = { sha: "v1", raw: "v2" };
  const { downloads } = mockLargeFile(t, () => file);
  const read = () => getRepoFile("token", "owner", "raced", "big.mei");
  assert.equal(await read(), "text of v2");
  file = { sha: "v1" };
  assert.equal(await read(), "text of v1");
  assert.equal(downloads(), 2);
});

test("getRepoFile encodes each path segment and keeps the separators", async (t) => {
  const calls = mockFetch(t, () =>
    Response.json({ content: btoa("text"), encoding: "base64" }),
  );
  await getRepoFile("token", "owner", "repo", "sources/a%b?c#d e.mei", "main");
  assert.equal(
    calls[0].url,
    "https://api.github.com/repos/owner/repo/contents/sources/a%25b%3Fc%23d%20e.mei?ref=main",
  );
});

test("getRepoFile rejects a directory path instead of returning empty content", async (t) => {
  mockFetch(t, () => Response.json([{ name: "a.mei" }]));
  await assert.rejects(
    getRepoFile("token", "owner", "dir", "sources"),
    /sources: the path is a directory/,
  );
});

test("searchReposByTopic reads every search page", async (t) => {
  const item = (i: number) => ({
    id: i,
    full_name: `owner/repo-${i}`,
    name: `repo-${i}`,
    owner: { login: "owner" },
    html_url: `https://example.test/repo-${i}`,
    private: false,
    description: null,
    updated_at: "2026-08-14T00:00:00Z",
    created_at: "2026-08-01T00:00:00Z",
  });
  const calls = mockFetch(t, ({ url }) => {
    const page = new URL(url).searchParams.get("page");
    return Response.json({
      items:
        page === "1"
          ? Array.from({ length: 100 }, (_, i) => item(i))
          : [item(100)],
      incomplete_results: page === "2",
    });
  });
  const { repos, incomplete } = await searchReposByTopic(
    "paged-topic",
    "token",
  );
  assert.equal(repos.length, 101);
  // A page GitHub stopped searching for marks the whole listing.
  assert.equal(incomplete, true);
  assert.deepEqual(pagesOf(calls), ["1", "2"]);
});

test("SESSION routes through the broker without exposing an Authorization header", async (t) => {
  const calls = mockFetch(t, () =>
    Response.json({ private: true, permissions: { push: true } }),
  );
  assert.deepEqual(await getRepoAccess(SESSION, "owner", "repo"), {
    isPrivate: true,
    canPush: true,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/auth/proxy/api.github.com/repos/owner/repo");
  assert.equal(calls[0].headers.get("Authorization"), null);
});

test("JSON reads reuse a cached ETag body after a 304 response", async (t) => {
  const calls = mockFetch(t, ({ headers }) =>
    headers.get("If-None-Match") === null
      ? Response.json(
          { private: false, permissions: { push: true } },
          { headers: { ETag: '"repo-v1"' } },
        )
      : new Response(null, { status: 304 }),
  );
  const first = await getRepoAccess("token", "etag-owner", "etag-repo");
  const second = await getRepoAccess("token", "etag-owner", "etag-repo");
  assert.deepEqual(second, first);
  assert.deepEqual(
    calls.map((c) => c.headers.get("If-None-Match")),
    [null, '"repo-v1"'],
  );
});

test("concurrent reads of one URL share a single request", async (t) => {
  const calls = mockFetch(t, () =>
    Response.json({ content: btoa("text"), encoding: "base64" }),
  );
  const reads = await Promise.all([
    getRepoFile("token", "shared-owner", "repo", "a.csv"),
    getRepoFile("token", "shared-owner", "repo", "a.csv"),
    getRepoFile("token", "shared-owner", "repo", "b.csv"),
  ]);
  assert.deepEqual(reads, ["text", "text", "text"]);
  assert.equal(calls.length, 2);
  await getRepoFile("token", "shared-owner", "repo", "a.csv");
  assert.equal(calls.length, 3);
});

test("getRepoFilesBatch reads every repo's files in one GraphQL query", async (t) => {
  const calls = mockFetch(t, () =>
    Response.json({
      data: {
        r0: {
          isPrivate: true,
          viewerPermission: "WRITE",
          defaultBranchRef: {
            name: "main",
            target: {
              oid: "sha0",
              tree: { oid: "tree0" },
              f0: { object: { text: "tasks", isTruncated: false } },
              f1: null,
            },
          },
        },
        r1: null,
        r2: {
          isPrivate: false,
          viewerPermission: "READ",
          defaultBranchRef: null,
        },
      },
      errors: [
        { type: "NOT_FOUND", message: "Could not resolve", path: ["r1"] },
        // An organisation's access restriction hides that repository only.
        { type: "FORBIDDEN", message: "Restricted", path: ["r1"] },
      ],
    }),
  );
  const read = await getRepoFilesBatch(
    "token",
    [
      { owner: "o", repo: "a" },
      { owner: "o", repo: "gone" },
      { owner: "o", repo: "empty" },
    ],
    ["tracking/task.csv", "tracking/lock.csv"],
  );
  assert.deepEqual(read, [
    {
      headSha: "sha0",
      treeSha: "tree0",
      branch: "main",
      isPrivate: true,
      canPush: true,
      files: { "tracking/task.csv": "tasks", "tracking/lock.csv": null },
    },
    null,
    {
      headSha: "",
      treeSha: "",
      branch: "",
      isPrivate: false,
      canPush: false,
      files: { "tracking/task.csv": null, "tracking/lock.csv": null },
    },
  ]);
  assert.deepEqual(
    calls.map((c) => [c.method, c.url]),
    [["POST", "https://api.github.com/graphql"]],
  );
  const { query, variables } = calls[0].body;
  // Names and paths travel as variables, not inside the document.
  assert.equal(variables.n1, "gone");
  assert.equal(variables.p0, "tracking/task.csv");
  assert.doesNotMatch(query, /gone|tracking/);
});

test("getRepoFilesBatch fails on a field error instead of reading a missing file", async (t) => {
  mockFetch(t, () =>
    Response.json({
      data: {
        r0: {
          isPrivate: false,
          viewerPermission: "READ",
          defaultBranchRef: { target: { oid: "sha0", f0: null } },
        },
      },
      errors: [
        {
          message: "Timeout on blob",
          path: ["r0", "defaultBranchRef", "target", "f0"],
        },
      ],
    }),
  );
  await assert.rejects(
    getRepoFilesBatch(
      "token",
      [{ owner: "o", repo: "a" }],
      ["tracking/task.csv"],
    ),
    /Timeout on blob/,
  );
});

test("getRepoFilesBatch returns null without a token", async (t) => {
  const calls = mockFetch(t, () => Response.json({}));
  assert.equal(
    await getRepoFilesBatch("", [{ owner: "o", repo: "a" }], []),
    null,
  );
  assert.equal(calls.length, 0);
});

// One GraphQL answer for getRepoHeadFiles: head sha0 on main, tree tree0, and
// the given file fields.
const headFilesAnswer = (
  fields: Record<string, unknown>,
  errors?: unknown[],
): Response =>
  Response.json({
    data: {
      r0: {
        isPrivate: false,
        viewerPermission: "WRITE",
        defaultBranchRef: {
          name: "main",
          target: { oid: "sha0", tree: { oid: "tree0" }, ...fields },
        },
      },
    },
    ...(errors ? { errors } : {}),
  });

test("getRepoHeadFiles reads the head and the files in one GraphQL query", async (t) => {
  const calls = mockFetch(t, () =>
    headFilesAnswer({
      f0: { object: { text: "locks", isTruncated: false } },
      f1: { object: { text: "", isTruncated: false } },
    }),
  );
  assert.deepEqual(
    await getRepoHeadFiles("token", "o", "head-files-one", [
      "tracking/lock.csv",
      "tracking/comment.csv",
    ]),
    {
      branch: "main",
      sha: "sha0",
      treeSha: "tree0",
      files: { "tracking/lock.csv": "locks", "tracking/comment.csv": "" },
    },
  );
  assert.deepEqual(urlsOf(calls), ["https://api.github.com/graphql"]);
});

test("getRepoHeadFiles reads a binary or truncated file through REST at the head it read", async (t) => {
  const calls = mockFetch(t, ({ url }) => {
    if (url.endsWith("/graphql"))
      return headFilesAnswer({
        f0: { object: { text: null, isTruncated: false } },
        f1: { object: { text: "partial", isTruncated: true } },
        f2: { object: { text: "tasks", isTruncated: false } },
      });
    const path = decodeURIComponent(new URL(url).pathname.split("/").pop()!);
    return Response.json({ content: btoa(`rest ${path}`), encoding: "base64" });
  });
  const read = await getRepoHeadFiles("token", "o", "head-files-large", [
    "a.bin",
    "big.csv",
    "tracking/task.csv",
  ]);
  assert.equal(read.sha, "sha0");
  assert.deepEqual(read.files, {
    "a.bin": "rest a.bin",
    "big.csv": "rest big.csv",
    "tracking/task.csv": "tasks",
  });
  assert.deepEqual(urlsOf(calls).slice(1).sort(), [
    "https://api.github.com/repos/o/head-files-large/contents/a.bin?ref=sha0",
    "https://api.github.com/repos/o/head-files-large/contents/big.csv?ref=sha0",
  ]);
});

// REST answers for getRepoHeadFiles' fallback: head rest-sha with tree
// rest-tree on main; tracking/lock.csv exists, any other file is missing.
function restHeadFiles(url: string): Response {
  const { pathname, search } = new URL(url);
  if (/^\/repos\/o\/[^/]+$/.test(pathname))
    return Response.json({ default_branch: "main", permissions: {} });
  if (pathname.endsWith("/branches/main"))
    return Response.json({
      commit: { sha: "rest-sha", commit: { tree: { sha: "rest-tree" } } },
    });
  assert.equal(search, "?ref=rest-sha");
  if (pathname.endsWith("/contents/tracking/lock.csv"))
    return Response.json({ content: btoa("rest locks"), encoding: "base64" });
  return Response.json({ message: "Not Found" }, { status: 404 });
}

test("getRepoHeadFiles reads through REST when GraphQL reports an error, and a missing file stays missing", async (t) => {
  const graphql: string[] = [];
  mockFetch(t, ({ url }) => {
    if (!url.endsWith("/graphql")) return restHeadFiles(url);
    graphql.push(url);
    // GitHub reports a missing file as an error on its field, with status 200.
    return headFilesAnswer(
      {
        f0: { object: { text: "graphql locks", isTruncated: false } },
        f1: null,
      },
      [
        {
          type: "NOT_FOUND",
          message: "Could not resolve file for path 'tracking/comment.csv'.",
          path: ["r0", "defaultBranchRef", "target", "f1"],
        },
      ],
    );
  });
  t.mock.method(console, "warn", () => {});
  assert.deepEqual(
    await getRepoHeadFiles("token", "o", "head-files-error", [
      "tracking/lock.csv",
      "tracking/comment.csv",
    ]),
    {
      branch: "main",
      sha: "rest-sha",
      treeSha: "rest-tree",
      files: {
        "tracking/lock.csv": "rest locks",
        "tracking/comment.csv": null,
      },
    },
  );
  assert.equal(graphql.length, 1);
});

test("getRepoHeadFiles fails when a file cannot be read, rather than report it missing", async (t) => {
  mockFetch(t, ({ url }) => {
    if (url.endsWith("/graphql"))
      return Response.json({ data: null, errors: [{ message: "Timeout" }] });
    if (url.includes("/contents/tracking/comment.csv"))
      return Response.json({ message: "Forbidden" }, { status: 403 });
    return restHeadFiles(url);
  });
  t.mock.method(console, "warn", () => {});
  await assert.rejects(
    getRepoHeadFiles("token", "o", "head-files-failed", [
      "tracking/lock.csv",
      "tracking/comment.csv",
    ]),
    /Forbidden/,
  );
});

test("commitFiles builds one tree and advances the requested branch from the supplied base", async (t) => {
  const calls = gitDataMock(t);

  const sha = await commitFiles(
    "token",
    "owner",
    "repo",
    [
      { path: "tracking/state.csv", content: "state" },
      { path: "sources/page.jpg", contentBase64: "aW1hZ2U=" },
    ],
    "Update campaign",
    { baseSha: "base-sha", branch: "work" },
  );
  assert.equal(sha, "new-commit");
  assert.equal(calls[0].headers.get("Authorization"), "Bearer token");
  assert.deepEqual(
    calls.find((call) => call.url.endsWith("/git/trees"))?.body,
    {
      base_tree: "base-tree",
      tree: [
        {
          path: "tracking/state.csv",
          mode: "100644",
          type: "blob",
          content: "state",
        },
        {
          path: "sources/page.jpg",
          mode: "100644",
          type: "blob",
          sha: "binary-blob",
        },
      ],
    },
  );
  assert.deepEqual(
    calls.find((call) => call.url.endsWith("/git/commits"))?.body,
    {
      message: "Update campaign",
      tree: "new-tree",
      parents: ["base-sha"],
    },
  );
  assert.deepEqual(calls.at(-1)?.body, { sha: "new-commit" });
});

test("commitFiles with replaceBranch moves an existing branch, or creates a missing one, after the commit", async (t) => {
  for (const exists of [true, false]) {
    const calls = gitDataMock(t, (url, method) =>
      !exists && method === "PATCH"
        ? Response.json(
            { message: "Reference does not exist" },
            { status: 422 },
          )
        : url.endsWith("/git/refs") && method === "POST"
          ? Response.json({})
          : undefined,
    );
    await commitFiles(
      "token",
      "owner",
      "repo",
      [{ path: "sources/score.mei", content: "work" }],
      "Keep work",
      { baseSha: "base-sha", newBranch: "wip-T0001", replaceBranch: true },
    );
    assert.deepEqual(
      writesOf(calls.filter((c) => c.method !== "GET")),
      [
        "POST /git/trees",
        "POST /git/commits",
        "PATCH /git/refs/heads/wip-T0001",
        ...(exists ? [] : ["POST /git/refs"]),
      ],
      exists ? "existing branch" : "missing branch",
    );
    assert.deepEqual(calls.find((c) => c.method === "PATCH")?.body, {
      sha: "new-commit",
      force: true,
    });
    t.mock.restoreAll();
  }
});

test("commitFiles removes the paths it is told to delete in the same commit", async (t) => {
  const calls = gitDataMock(t);

  await commitFiles(
    "token",
    "owner",
    "repo",
    [{ path: "sources/img/01.jpg", content: "kept" }],
    "Update source images",
    {
      baseSha: "base-sha",
      branch: "main",
      deletePaths: ["sources/img/02.jpg"],
    },
  );
  assert.deepEqual(
    calls.find((call) => call.url.endsWith("/git/trees"))?.body,
    {
      base_tree: "base-tree",
      tree: [
        {
          path: "sources/img/01.jpg",
          mode: "100644",
          type: "blob",
          content: "kept",
        },
        { path: "sources/img/02.jpg", mode: "100644", type: "blob", sha: null },
      ],
    },
  );
});

test("commitFiles reports each binary upload against the number of them", async (t) => {
  gitDataMock(t);

  const progress: Array<[number, number]> = [];
  await commitFiles(
    "token",
    "owner",
    "repo",
    [
      { path: "sources/img/01.jpg", contentBase64: "aW1hZ2U=" },
      { path: "campaign.json", content: "{}" },
      { path: "sources/img/02.jpg", contentBase64: "aW1hZ2U=" },
    ],
    "Add source images",
    {
      baseSha: "base-sha",
      branch: "main",
      onUpload: (uploaded, total) => progress.push([uploaded, total]),
    },
  );
  assert.deepEqual(progress, [
    [1, 2],
    [2, 2],
  ]);
});

test("commitFiles rejects ambiguous file content before making a request", async (t) => {
  const calls = mockFetch(t, () => Response.json({}));
  const commit = (file: {
    path: string;
    content?: string;
    contentBase64?: string;
  }) =>
    commitFiles("token", "owner", "repo", [file], "Invalid update", {
      baseSha: "base-sha",
      branch: "work",
    });
  await assert.rejects(
    commit({ path: "empty.txt" }),
    /exactly one of content or contentBase64/,
  );
  await assert.rejects(
    commit({
      path: "ambiguous.txt",
      content: "text",
      contentBase64: "dGV4dA==",
    }),
    /exactly one of content or contentBase64/,
  );
  assert.equal(calls.length, 0);
});

const branchCommit = {
  baseSha: "base-sha",
  baseTreeSha: "base-tree",
  branch: "main",
};

// Mock the Git Data API and answer the one-request commit with `answer`.
const mutationMock = (t: TestContext, answer: () => Response): Call[] =>
  gitDataMock(t, (url) => (url.endsWith("/graphql") ? answer() : undefined));

const commitOneFile = () =>
  commitToBranch(
    "token",
    "owner",
    "repo",
    [{ path: "a.csv", content: "a" }],
    "Update",
    branchCommit,
  );

test("commitToBranch commits in one mutation on the expected head, every value a variable", async (t) => {
  const calls = mutationMock(t, () =>
    Response.json({
      data: { createCommitOnBranch: { commit: { oid: "one-commit" } } },
    }),
  );
  const sha = await commitToBranch(
    "token",
    "owner",
    "repo",
    [
      { path: "tracking/lock.csv", content: "locks ✓\n" },
      { path: "tracking/history.csv", content: "" },
    ],
    "Lock T0001 for bob\n\nCo-authored-by: bob <42+bob@users.noreply.github.com>",
    branchCommit,
  );
  assert.equal(sha, "one-commit");
  assert.deepEqual(writesOf(calls), ["POST /graphql"]);
  const { query, variables } = calls[0].body as {
    query: string;
    variables: unknown;
  };
  assert.match(query, /^mutation\(\$input: CreateCommitOnBranchInput!\)/);
  assert.doesNotMatch(query, /owner|repo|main|base-sha|tracking|Lock/);
  assert.deepEqual(variables, {
    input: {
      branch: { repositoryNameWithOwner: "owner/repo", branchName: "main" },
      expectedHeadOid: "base-sha",
      message: {
        headline: "Lock T0001 for bob",
        body: "Co-authored-by: bob <42+bob@users.noreply.github.com>",
      },
      fileChanges: {
        additions: [
          {
            path: "tracking/lock.csv",
            contents: Buffer.from("locks ✓\n").toString("base64"),
          },
          { path: "tracking/history.csv", contents: "" },
        ],
      },
    },
  });
});

test("commitToBranch reports a moved branch as BranchMovedError without another request", async (t) => {
  const calls = mutationMock(t, () =>
    Response.json({
      data: { createCommitOnBranch: null },
      errors: [
        {
          type: "STALE_DATA",
          path: ["createCommitOnBranch"],
          message:
            'Expected branch to point to "base-sha" but it did not.  Pull and try again.',
        },
      ],
    }),
  );
  await assert.rejects(
    commitOneFile(),
    (e) =>
      e instanceof BranchMovedError &&
      /Expected branch to point to "base-sha"/.test(e.message),
  );
  assert.deepEqual(writesOf(calls), ["POST /graphql"]);
});

test("commitToBranch commits through the Git Data API on the same parent when GitHub refuses the mutation", async (t) => {
  const refusals = [
    () =>
      Response.json({
        data: { createCommitOnBranch: null },
        errors: [
          {
            type: "FORBIDDEN",
            message: "Resource not accessible by integration",
          },
        ],
      }),
    () =>
      Response.json({
        data: { createCommitOnBranch: null },
        errors: [{ type: "NOT_FOUND", message: "Branch not found" }],
      }),
    () => Response.json({ message: "Forbidden" }, { status: 403 }),
    () =>
      Response.json(
        { message: "API rate limit exceeded" },
        { status: 403, headers: { "X-RateLimit-Remaining": "0" } },
      ),
  ];
  for (const refusal of refusals) {
    const calls = mutationMock(t, refusal);
    const warn = t.mock.method(console, "warn", () => {});
    const sha = await commitOneFile();
    assert.equal(sha, "new-commit");
    assert.deepEqual(writesOf(calls), [
      "POST /graphql",
      "POST /git/trees",
      "POST /git/commits",
      "PATCH /git/refs/heads/main",
    ]);
    assert.deepEqual(calls[2].body, {
      message: "Update",
      tree: "new-tree",
      parents: ["base-sha"],
    });
    assert.match(
      String(warn.mock.calls[0].arguments[0]),
      /^The one-request commit failed/,
    );
    t.mock.restoreAll();
  }
});

test("commitToBranch throws when the mutation's outcome is unknown, without committing through REST", async (t) => {
  for (const [lost, expected] of [
    [
      () => {
        throw new TypeError("fetch failed");
      },
      TypeError,
    ],
    [
      () => Response.json({ message: "Bad gateway" }, { status: 502 }),
      ApiError,
    ],
    [() => Response.json({}), TypeError],
    [() => new Response("<html>", { status: 200 }), TypeError],
    [
      () =>
        Response.json({
          data: null,
          errors: [
            { message: "Something went wrong while executing your query." },
          ],
        }),
      TypeError,
    ],
    [
      () =>
        Response.json({
          data: { createCommitOnBranch: null },
          errors: [
            { type: "FORBIDDEN", message: "Forbidden" },
            { message: "Something went wrong" },
          ],
        }),
      TypeError,
    ],
  ] as const) {
    const calls = mutationMock(t, lost);
    await assert.rejects(commitOneFile(), expected);
    assert.deepEqual(writesOf(calls), ["POST /graphql"]);
    t.mock.restoreAll();
  }
});

test("commitToBranch returns the commit oid also beside errors, and sends exactly MAX_ONE_REQUEST_COMMIT_BYTES", async (t) => {
  const calls = mutationMock(t, () =>
    Response.json({
      data: { createCommitOnBranch: { commit: { oid: "one-commit" } } },
      errors: [{ message: "Something went wrong" }],
    }),
  );
  const sha = await commitToBranch(
    "token",
    "owner",
    "repo",
    [
      { path: "a.mei", content: "x".repeat(MAX_ONE_REQUEST_COMMIT_BYTES - 1) },
      { path: "a.csv", content: "y" },
    ],
    "Update",
    branchCommit,
  );
  assert.equal(sha, "one-commit");
  assert.deepEqual(writesOf(calls), ["POST /graphql"]);
});

test("commitToBranch commits through the Git Data API what the mutation cannot carry", async (t) => {
  const cases: Array<
    [string, Parameters<typeof commitToBranch>[3], string, string]
  > = [
    [
      "binary",
      [{ path: "a.jpg", contentBase64: "aW1hZ2U=" }],
      "Update",
      "token",
    ],
    [
      "oversized",
      [
        { path: "a.mei", content: "x".repeat(MAX_ONE_REQUEST_COMMIT_BYTES) },
        { path: "a.csv", content: "y" },
      ],
      "Update",
      "token",
    ],
    ["one newline", [{ path: "a.csv", content: "a" }], "Update\nbody", "token"],
    ["empty headline", [{ path: "a.csv", content: "a" }], "\n\nbody", "token"],
    ["empty rest", [{ path: "a.csv", content: "a" }], "Update\n\n", "token"],
  ];
  for (const [name, files, message, token] of cases) {
    const calls = gitDataMock(t);
    await commitToBranch(token, "owner", "repo", files, message, branchCommit);
    assert.ok(
      !calls.some((c) => c.url.endsWith("/graphql")),
      `${name}: no mutation`,
    );
    assert.ok(
      calls.some((c) => c.url.endsWith("/git/commits")),
      `${name}: a REST commit`,
    );
    t.mock.restoreAll();
  }
});

test("ensureFork waits for readiness and syncs its default branch with upstream", async (t) => {
  const calls = mockFetch(t, ({ url, method }) => {
    if (url.endsWith("/repos/upstream-owner/score/forks")) {
      return Response.json(
        { full_name: "volunteer/score", default_branch: "main" },
        { status: 202 },
      );
    }
    if (url.endsWith("/repos/volunteer/score/git/ref/heads/main"))
      return Response.json({ object: { sha: "fork-sha" } });
    if (url.endsWith("/repos/volunteer/score/merge-upstream"))
      return Response.json({ merge_type: "fast-forward" });
    throw new Error(`Unexpected request: ${method} ${url}`);
  });

  assert.deepEqual(await ensureFork("token", "upstream-owner", "score"), {
    owner: "volunteer",
    repo: "score",
  });
  const { url, method, body } = calls.at(-1)!;
  assert.deepEqual(
    [method, url, body],
    [
      "POST",
      "https://api.github.com/repos/volunteer/score/merge-upstream",
      { branch: "main" },
    ],
  );
});

test("ensureFork names a fork whose default branch has commits of its own", async (t) => {
  t.mock.method(console, "info", () => {});
  mockFetch(t, ({ url }) => {
    if (url.endsWith("/repos/upstream-owner/diverged/forks"))
      return Response.json(
        { full_name: "volunteer/diverged", default_branch: "main" },
        { status: 202 },
      );
    if (url.endsWith("/repos/volunteer/diverged/git/ref/heads/main"))
      return Response.json({ object: { sha: "fork-sha" } });
    if (url.endsWith("/repos/volunteer/diverged/merge-upstream"))
      return Response.json(
        { message: "There are merge conflicts" },
        { status: 409 },
      );
    throw new Error(`Unexpected request: ${url}`);
  });

  await assert.rejects(
    ensureFork("token", "upstream-owner", "diverged"),
    (err: Error) =>
      err instanceof ForkDivergedError &&
      /volunteer\/diverged has commits of its own on main/.test(err.message) &&
      /"Sync fork"/.test(err.message),
  );
});

test("isTransientError takes 5xx answers and failed fetches, not refusals", async (t) => {
  t.mock.method(console, "info", () => {});
  mockFetch(t, ({ url }) => {
    if (url.endsWith("/owner/unavailable"))
      return Response.json({ message: "Server Error" }, { status: 502 });
    if (url.endsWith("/owner/offline")) throw new TypeError("fetch failed");
    return Response.json({ message: "Not Found" }, { status: 404 });
  });
  const failure = (repo: string) =>
    getRepoAccess("token", "owner", repo).then(
      () => assert.fail("expected a failure"),
      (e: unknown) => e,
    );
  const unavailable = await failure("unavailable");
  assert.match((unavailable as Error).message, /Server Error \(502 GET /);
  assert.equal(isTransientError(unavailable), true);
  assert.equal(isTransientError(await failure("offline")), true);
  assert.equal(isTransientError(await failure("missing")), false);
  await assert.rejects(
    commentAndClosePr("token", "owner", "missing", 1, "body"),
    (e: unknown) => !isTransientError(e),
  );
});

test("fastForwardBranch distinguishes non-fast-forward conflicts from API failures", async (t) => {
  mockFetch(t, ({ url }) => {
    if (url.includes("/conflict/")) {
      return Response.json(
        { message: "Update is not a fast forward" },
        { status: 422 },
      );
    }
    return Response.json(
      { message: "Resource not accessible by integration" },
      { status: 403 },
    );
  });

  assert.equal(
    await fastForwardBranch("token", "owner", "conflict", "work", "sha"),
    false,
  );
  await assert.rejects(
    fastForwardBranch("token", "owner", "forbidden", "work", "sha"),
    /Resource not accessible by integration/,
  );
});

test("deleteBranch does not hide arbitrary 422 responses", async (t) => {
  mockFetch(t, ({ url }) => {
    if (url.includes("/missing/")) {
      return Response.json(
        { message: "Reference does not exist" },
        { status: 422 },
      );
    }
    return Response.json(
      { message: "Cannot delete the default branch" },
      { status: 422 },
    );
  });

  await deleteBranch("token", "owner", "missing", "work");
  await assert.rejects(
    deleteBranch("token", "owner", "protected", "main"),
    /Cannot delete the default branch/,
  );
});

test("deleteBranch keeps a crafted branch name inside the ref path", async (t) => {
  const calls = mockFetch(t, () => {
    return new Response(null, { status: 204 });
  });

  await deleteBranch(
    SESSION,
    "owner",
    "repo",
    "encode-x/%2e%2e/%2e%2e/%2e%2e/%2e%2e/repos/org/proj/git/refs/tags/v1",
  );
  assert.equal(
    calls[0].url,
    "/auth/proxy/api.github.com/repos/owner/repo/git/refs/heads/encode-x/%252e%252e/%252e%252e/%252e%252e/%252e%252e/repos/org/proj/git/refs/tags/v1",
  );
  await assert.rejects(
    deleteBranch(SESSION, "owner", "repo", "encode-x/../../tags/v1"),
    /dot segment/,
  );
  await assert.rejects(
    getPullRequestState(SESSION, "owner", "repo/.\t./.\n./x", 1),
    /dot segment/,
  );
  assert.equal(calls.length, 1);
});

// A change PR on lifecycle-owner/score whose creation request fails with
// `failure`; `open` is what GitHub lists as open PRs from the branch.
async function failedChangePr(
  t: TestContext,
  failure: Response,
  open: unknown[],
) {
  let deleted = false;
  gitDataMock(t, (url, method) => {
    if (url.endsWith("/repos/lifecycle-owner/score") && method === "GET") {
      return Response.json({
        default_branch: "main",
        permissions: { push: true },
      });
    }
    if (url.endsWith("/branches/main")) {
      return Response.json({
        commit: { sha: "base-sha", commit: { tree: { sha: "base-tree" } } },
      });
    }
    if (url.endsWith("/git/refs") && method === "POST")
      return Response.json({}, { status: 201 });
    if (url.endsWith("/pulls") && method === "POST") return failure;
    if (url.includes("/pulls?state=open&head=") && method === "GET")
      return Response.json(open);
    if (url.endsWith("/git/refs/heads/work") && method === "DELETE") {
      deleted = true;
      return new Response(null, { status: 204 });
    }
    return undefined;
  });
  const result = openChangePr("token", "lifecycle-owner", "score", {
    branch: "work",
    files: [{ path: "tracking/lock.csv", content: "lock" }],
    message: "Prepare claim",
    title: "Claim",
    body: "Claim body",
  });
  return { result, deleted: () => deleted };
}

test("openChangePr removes its prepared branch when PR creation fails", async (t) => {
  const { result, deleted } = await failedChangePr(
    t,
    Response.json(
      {
        message: "Validation Failed",
        errors: [{ message: "No commits between main and work" }],
      },
      { status: 422 },
    ),
    [],
  );
  await assert.rejects(result, /No commits between main and work/);
  assert.equal(deleted(), true);
});

test("openChangePr returns the PR whose creation response was lost and keeps its branch", async (t) => {
  const { result, deleted } = await failedChangePr(
    t,
    new Response("", { status: 502 }),
    [{ number: 7, html_url: "https://example.test/pr/7", head: { sha: "s1" } }],
  );
  const pr = await result;
  assert.equal(pr.number, 7);
  assert.equal(pr.headSha, "s1");
  assert.equal(deleted(), false);
});

test("openChangePr given the base commit and its tree reads neither", async (t) => {
  const record = gitDataMock(t, (url, method) => {
    if (url.endsWith("/repos/given-base/score") && method === "GET")
      return Response.json({
        default_branch: "main",
        permissions: { push: true },
      });
    if (url.endsWith("/git/refs") && method === "POST")
      return Response.json({}, { status: 201 });
    if (url.endsWith("/pulls") && method === "POST")
      return Response.json({ number: 3, html_url: "u", head: { sha: "s" } });
    return undefined;
  });
  const pr = await openChangePr("token", "given-base", "score", {
    branch: "work",
    files: [{ path: "tracking/lock.csv", content: "lock" }],
    message: "Prepare claim",
    title: "Claim",
    body: "Claim body",
    baseSha: "read-sha",
    baseTreeSha: "read-tree",
  });
  assert.equal(pr.number, 3);
  assert.deepEqual(
    record.map((call) => `${call.method} ${call.url.split("/score")[1]}`),
    [
      "GET ",
      "POST /git/trees",
      "POST /git/commits",
      "POST /git/refs",
      "POST /pulls",
    ],
  );
  const tree = record[1].body as { base_tree: string };
  const commit = record[2].body as { parents: string[] };
  assert.equal(tree.base_tree, "read-tree");
  assert.deepEqual(commit.parents, ["read-sha"]);
});

test("403 and 429 responses are rate limits only when GitHub or the broker reports one", async (t) => {
  t.mock.method(console, "info", () => {});
  const cases: Array<{
    label: string;
    status: number;
    headers?: Record<string, string>;
    body: unknown;
    request: () => Promise<unknown>;
    expect: (error: unknown) => boolean;
    rateLimited?: number;
  }> = [
    {
      label: "secondary rate limit with primary quota remaining",
      status: 403,
      headers: { "X-RateLimit-Remaining": "42", "Retry-After": "30" },
      body: { message: "You have exceeded a secondary rate limit." },
      request: () => getPullRequestDetails("token", "owner", "repo", 7),
      expect: (error) =>
        error instanceof RateLimitError &&
        error.source === "github" &&
        error.retryAfterSeconds === 30,
    },
    {
      label: "broker throttling",
      status: 429,
      headers: { "X-Lets-Encode-Upstream": "broker" },
      body: {
        error: "OAuth broker request rate limit exceeded",
        source: "broker",
      },
      request: () => getPullRequestDetails(SESSION, "owner", "repo", 7),
      expect: (error) =>
        error instanceof RateLimitError &&
        error.source === "broker" &&
        /Too many requests were sent in a short time/.test(error.message),
      rateLimited: 1,
    },
    {
      label: "broker origin rejection",
      status: 403,
      headers: { "X-Lets-Encode-Upstream": "broker" },
      body: { error: "cross-origin request rejected" },
      request: () => commentAndClosePr(SESSION, "owner", "repo", 7, "verdict"),
      expect: (error) =>
        error instanceof Error &&
        !(error instanceof RateLimitError) &&
        /cross-origin request rejected/.test(error.message),
    },
    {
      label: "ordinary permission failure",
      status: 403,
      body: { message: "Resource not accessible by integration" },
      request: () => getPullRequestDetails("token", "owner", "repo", 7),
      expect: (error) =>
        error instanceof Error &&
        !(error instanceof RateLimitError) &&
        /Resource not accessible/.test(error.message),
    },
  ];
  for (const row of cases) {
    const before = getGitHubRequestTelemetry().rateLimited;
    mockFetch(t, () =>
      Response.json(row.body, { status: row.status, headers: row.headers }),
    );
    await assert.rejects(row.request, row.expect, row.label);
    if (row.rateLimited !== undefined)
      assert.equal(
        getGitHubRequestTelemetry().rateLimited - before,
        row.rateLimited,
        row.label,
      );
  }
});

test("a rate-limit message suggests logging in only when the request was logged out", async (t) => {
  t.mock.method(console, "info", () => {});
  // 2_000_000_000 is 20 seconds into a minute; the message rounds up to the next.
  const at = new Date(2_000_000_040_000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  mockFetch(t, () =>
    Response.json(
      { message: "API rate limit exceeded" },
      {
        status: 403,
        headers: {
          "X-RateLimit-Remaining": "0",
          "X-RateLimit-Reset": "2000000000",
        },
      },
    ),
  );

  await assert.rejects(
    searchReposByTopic("topic"),
    (e: unknown) =>
      e instanceof RateLimitError &&
      e.anonymous &&
      e.message ===
        `GitHub allows only a limited number of requests without logging in, and that limit has been reached. Try again at ${at}, or log in with GitHub to continue now.`,
  );
  await assert.rejects(
    searchReposByTopic("topic", "token"),
    (e: unknown) =>
      e instanceof RateLimitError &&
      !e.anonymous &&
      e.message ===
        `GitHub's request limit has been reached. Try again at ${at}.`,
  );
});

test("request telemetry records rate headers without query strings", async (t) => {
  const before = getGitHubRequestTelemetry();
  t.mock.method(console, "info", () => {});
  mockFetch(t, () =>
    Response.json(
      { private: false, permissions: { push: true } },
      {
        headers: {
          "X-RateLimit-Resource": "core",
          "X-RateLimit-Limit": "5000",
          "X-RateLimit-Remaining": "4998",
          "X-RateLimit-Used": "2",
          "X-RateLimit-Reset": "2000000000",
        },
      },
    ),
  );

  await getRepoAccess("token", "telemetry-owner", "telemetry-repo");
  const telemetry = getGitHubRequestTelemetry();
  assert.equal(telemetry.total - before.total, 1);
  assert.equal(telemetry.byMethod.GET - (before.byMethod.GET ?? 0), 1);
  assert.equal(telemetry.byResource.core - (before.byResource.core ?? 0), 1);
  assert.equal(
    telemetry.last?.endpoint,
    "/repos/telemetry-owner/telemetry-repo",
  );
  assert.equal(telemetry.last?.remaining, 4998);
  assert.equal(telemetry.last?.limit, 5000);
  assert.equal(telemetry.last?.used, 2);
});

test("a GET failing with a 5xx is retried", async (t) => {
  const calls = mockFetch(t, () =>
    calls.length === 1
      ? Response.json({ message: "Server Error" }, { status: 502 })
      : Response.json({
          body: "b",
          changed_files: 1,
          state: "open",
          head: { sha: "h" },
        }),
  );
  const details = await getPullRequestDetails("token", "owner", "repo", 7);
  assert.equal(details.headSha, "h");
  assert.equal(calls.length, 2);
});

const unavailableDiff = () =>
  Response.json(
    {
      message:
        "Sorry, this diff is temporarily unavailable due to heavy server load.",
    },
    { status: 500 },
  );
const oneCommitPr = {
  changed_files: 1,
  commits: 1,
  state: "open",
  head: { sha: "head" },
  base: { sha: "base" },
};

test("getPullRequest takes a one-commit PR’s files from its commit when the diff is unavailable", async (t) => {
  mockFetch(t, ({ url }) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/pulls/7/files")) return unavailableDiff();
    if (path.endsWith("/commits/head"))
      return Response.json({
        parents: [{ sha: "base" }],
        files: [{ ...file(1), patch: "@@" }],
      });
    return Response.json(oneCommitPr);
  });
  const pr = await getPullRequest("token", "owner", "repo", 7);
  assert.deepEqual(pr.files, [
    { filename: "sources/1.mei", status: "modified", patch: "@@" },
  ]);
});

test("getPullRequest keeps the diff error when the commit does not sit on the base", async (t) => {
  mockFetch(t, ({ url }) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/pulls/7/files")) return unavailableDiff();
    if (path.endsWith("/commits/head"))
      return Response.json({ parents: [{ sha: "older" }], files: [file(1)] });
    return Response.json(oneCommitPr);
  });
  await assert.rejects(
    getPullRequest("token", "owner", "repo", 7),
    /diff is temporarily unavailable/,
  );
});

test("the login check is null only for a 401 and throws for any other failure", async (t) => {
  let status = 401;
  mockFetch(t, () => new Response("{}", { status }));
  assert.equal(await getAuthenticatedUser(SESSION), null);
  status = 502;
  await assert.rejects(getAuthenticatedUser(SESSION), /answered 502/);
});

test("a 401 from a broker endpoint reports the session as rejected", async (t) => {
  let rejected = 0;
  onSessionRejected(() => rejected++);
  mockFetch(
    t,
    ({ url }) =>
      new Response("{}", { status: url.endsWith("/claim") ? 401 : 200 }),
  );
  await brokerFetch("/registry/api/slug/x");
  assert.equal(rejected, 0);
  await brokerFetch("/registry/claim", { method: "POST" });
  assert.equal(rejected, 1);
});

test("a 401 a relay passes on from a source does not end the session", async (t) => {
  let rejected = 0;
  onSessionRejected(() => rejected++);
  mockFetch(
    t,
    () =>
      new Response("{}", {
        status: 401,
        headers: { "X-Lets-Encode-Upstream": "iiif" },
      }),
  );
  await brokerFetch("/iiif?url=https://ex.test/page");
  assert.equal(rejected, 0);
});
