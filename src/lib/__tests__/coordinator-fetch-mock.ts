// Loaded with `--import` before scripts/coordinator.ts by coordinator-run.test.ts:
// replaces fetch with a GitHub that holds campaign o/r with PR #5 from the
// fork bob/r. Each request is printed to stdout as `[mock] start|end METHOD
// path`, a commit's parents and base tree as `[mock] commit ...`/`[mock] tree
// ...`, a createCommitOnBranch mutation's expected head as `[mock] mutation
// ...`, and the first line of a pull request comment as `[mock] comment ...`.
// Each answer comes 20 ms after its request. A file of o/r is answered only at
// the head last read. MOCK_SCENARIO (JSON) varies the answers:
// - kind: the operation PR #5 carries, "claim" (default), "validation" (a
//   pass on T0001/S0001) or "encoding" (task T0001, claimed by the author).
// - graphqlError: the GraphQL read answers with an `errors` array and no data.
// - tablesFail: also the repository read through REST fails.
// - movedOnce: the first commit to main is refused because main moved.
// - mutationRefused: every mutation is refused as not permitted.
// - mutationLost: the first mutation commits its files, which later reads
//   return, and its answer is lost.
// - mutationEmpty: as mutationLost, but the answer is an empty object.
// - movedAlways: every mutation is refused because main moved; the pauses
//   between attempts are zero (Math.random returns 0).
// - prMissing: the pull request read answers 404.
// - prClosed: the pull request is closed.
// - slowGraphql: GraphQL answers after 300 ms.
// - ownRun: PR #5 was opened ten minutes ago and is in the list of open pull
//   requests; its own run, a run of caller.yml, has this status.
// - ranOut: with movedOnce, user 77's claim on T0001 runs out while the first
//   commit is refused; their submission, opened just before, is in the list of
//   open pull requests from its second read on.
// - twoClaims: with ranOut, the scheduled pass finds the claim #5 and, with the
//   same change, #6.
// - expiredWork: user 77's claim on T0001 ran out, and their task branch was
//   made under it ("own") or under an earlier claim ("earlier").
// - lapsed: with kind "encoding", the author's claim ran out and an earlier run
//   dropped it, without work or with work kept; "in lock.csv": none has yet.
//   With movedOnce, user 77 claims the task while the first commit is refused.
// - claimed: user 77 claimed the task since.
// - unchanged: PR #5 holds only the app's commit, made after the claim was
//   dropped; pushedBefore: its commit is older than that.
// - setupHead: PR #5 comes from a branch of its own, which starts from main.
// - copyFails: the branch wip-T0001 cannot be written.
// - oldBranches: the campaign has four claim branches with commits of
//   2026-01-01: `a` whose pull request was closed an hour ago, `b` whose was
//   closed eight days ago, `c` that never had one, `d` whose was reopened
//   after the open ones were listed.

const scenario: {
  kind?: "claim" | "validation" | "encoding";
  graphqlError?: boolean;
  tablesFail?: boolean;
  movedOnce?: boolean;
  /** The task's locator; absent: a segment's. */
  locator?: string;
  mutationRefused?: boolean;
  mutationLost?: boolean;
  mutationEmpty?: boolean;
  movedAlways?: boolean;
  prMissing?: boolean;
  prClosed?: boolean;
  slowGraphql?: boolean;
  oldBranches?: boolean;
  ranOut?: boolean;
  twoClaims?: boolean;
  expiredWork?: "own" | "earlier";
  lapsed?: "released" | "released_with_work" | "in lock.csv";
  claimed?: boolean;
  unchanged?: boolean;
  copyFails?: boolean;
  pushedBefore?: boolean;
  setupHead?: boolean;
  ownRun?: "queued" | "in_progress" | "completed";
} = JSON.parse(process.env.MOCK_SCENARIO ?? "{}");

if (scenario.movedAlways) Math.random = () => 0;

const STATE_HEADER =
  "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n";
const LOCK_HEADER = "task_id,subtask_id,user_id,timestamp,kind,expires\n";
const REVIEW_ROW = "T0001,S0001,validation_required,,,";

const TABLES: Record<string, string> = {
  "tracking/task.csv":
    "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n" +
    `T0001,,sources/score.mei,${scenario.locator ?? "segment-mdiv-1"},,,\nT0001,S0001,sources/score.mei,,,,\n`,
  "tracking/state.csv":
    STATE_HEADER +
    (scenario.kind === "validation"
      ? `T0001,,validation_required,99,2026-11-17T10:00:00Z,\n${REVIEW_ROW}\n`
      : "T0001,,encoding_required,,,\nT0001,S0001,pending,,,\n"),
  "tracking/lock.csv":
    LOCK_HEADER +
    (scenario.kind === "encoding"
      ? "T0001,,42,2026-11-18T09:00:00Z,encoding,2099-01-01T00:00:00Z\n"
      : ""),
  "tracking/history.csv":
    "timestamp,task_id,subtask_id,user_id,action,outcome,detail,command,version,input,pr\n",
  "tracking/comment.csv":
    "comment_id,task_id,subtask_id,kind,page,measure_start,measure_end,author_id,timestamp,resolved,parent_id,body,fragment\n",
  "config.yaml": "campaign:\n  title: Test\n",
};

// The changed files of PR #5.
const PR_FILES = {
  claim: [
    {
      filename: "tracking/lock.csv",
      status: "modified",
      patch: `@@ -1 +1,2 @@\n ${LOCK_HEADER}+T0001,,42,2026-11-18T10:00:00Z,encoding,`,
    },
  ],
  validation: [
    {
      filename: "tracking/state.csv",
      status: "modified",
      patch: `@@ -1,3 +1,3 @@\n ${STATE_HEADER} T0001,,validation_required,99,2026-11-17T10:00:00Z,\n-${REVIEW_ROW}\n+${REVIEW_ROW}pass`,
    },
  ],
  encoding: [
    { filename: "sources/score.mei", status: "modified", patch: "@@ -1 +1 @@" },
  ],
}[scenario.kind ?? "claim"];

const openedAt = scenario.ownRun
  ? new Date(Date.now() - 10 * 60_000).toISOString()
  : "2026-11-18T10:00:00Z";

const lockTable = (granted: string, expires: string) =>
  `${LOCK_HEADER}T0001,,77,${granted},encoding,${expires}\n`;
const EXPIRED = lockTable("2026-11-16T09:00:00Z", "2026-11-17T09:00:00Z");
if (scenario.expiredWork) {
  TABLES["tracking/lock.csv"] = EXPIRED;
  TABLES["tracking/history.csv"] +=
    "2026-11-16T09:00:00Z,T0001,,77,claim_encoding,accepted,,,,,3\n";
}
const CLAIMS = [5, 6].map((number) => ({
  number,
  created_at: openedAt,
  draft: false,
  user: { id: 42, login: "bob", type: "User" },
  head: { sha: "head5", ref: "claim-T0001", repo: { full_name: "bob/r" } },
  body: null,
}));
let ranOutAt = "";
let pullLists = 0;
const LAPSED = "T0001,,42,2026-11-16T09:00:00Z,encoding,2026-11-17T09:00:00Z\n";
if (scenario.lapsed) {
  const held = scenario.lapsed === "in lock.csv";
  TABLES["tracking/lock.csv"] = scenario.claimed
    ? lockTable("2026-11-18T09:00:00Z", "2099-01-01T00:00:00Z")
    : LOCK_HEADER + (held ? LAPSED : "");
  TABLES["tracking/history.csv"] +=
    "2026-11-16T09:00:00Z,T0001,,42,claim_encoding,accepted,,,,,3\n" +
    (held
      ? ""
      : `2026-11-17T09:10:00Z,T0001,,42,reap,${scenario.lapsed},encoding,,,,\n`) +
    (scenario.claimed
      ? "2026-11-18T09:00:00Z,T0001,,77,claim_encoding,accepted,,,,,4\n"
      : "");
}

// The commits of PR #5, and the lock table its branch starts from.
const COMMITS = [
  {
    commit: {
      message: scenario.unchanged
        ? "Let's Encode: T0001 completed without changes"
        : "Work",
      committer: {
        date: scenario.pushedBefore
          ? "2026-11-16T12:00:00Z"
          : "2026-11-17T12:00:00Z",
      },
    },
  },
];
const branchLocks = scenario.setupHead
  ? TABLES["tracking/lock.csv"]
  : LOCK_HEADER + LAPSED;

let graphqlReads = 0;
let branchReads = 0;
let refUpdates = 0;
let mutations = 0;
// The head commit the last read of the branch head returned.
let lastHead = "";

// A thrown TypeError is a request that got no answer.
function answer(method: string, url: URL, body: unknown): Response {
  const path = scenario.twoClaims
    ? url.pathname.replace(/^(\/repos\/o\/r\/(?:pulls|issues))\/6/, "$1/5")
    : url.pathname;
  if (
    method === "POST" &&
    path === "/graphql" &&
    (body as { query: string }).query.startsWith("mutation")
  ) {
    const { input } = (
      body as {
        variables: {
          input: {
            expectedHeadOid: string;
            fileChanges: { additions: { path: string; contents: string }[] };
          };
        };
      }
    ).variables;
    console.log(`[mock] mutation ${input.expectedHeadOid}`);
    if (scenario.lapsed)
      for (const { path, contents } of input.fileChanges.additions)
        if (path === "tracking/history.csv")
          console.log(
            `[mock] recorded ${atob(contents)
              .match(/,reap,\w+/g)
              ?.join(" ")}`,
          );
    const n = ++mutations;
    if (scenario.mutationRefused)
      return Response.json({
        data: { createCommitOnBranch: null },
        errors: [
          {
            type: "FORBIDDEN",
            path: ["createCommitOnBranch"],
            message: "Resource not accessible by integration",
          },
        ],
      });
    if (
      input.expectedHeadOid !== lastHead ||
      scenario.movedAlways ||
      (scenario.movedOnce && n === 1)
    ) {
      if (scenario.lapsed) {
        TABLES["tracking/lock.csv"] = lockTable(
          "2026-11-18T09:00:00Z",
          "2099-01-01T00:00:00Z",
        );
        TABLES["tracking/history.csv"] +=
          "2026-11-18T09:00:00Z,T0001,,77,claim_encoding,accepted,,,,,4\n";
      }
      if (scenario.ranOut) {
        ranOutAt = new Date().toISOString();
        TABLES["tracking/lock.csv"] = lockTable(
          "2026-11-16T09:00:00Z",
          ranOutAt,
        );
      }
      return Response.json({
        data: { createCommitOnBranch: null },
        errors: [
          {
            type: "STALE_DATA",
            path: ["createCommitOnBranch"],
            message: `Expected branch to point to "${input.expectedHeadOid}" but it did not.  Pull and try again.`,
          },
        ],
      });
    }
    if ((scenario.mutationLost || scenario.mutationEmpty) && n === 1) {
      for (const { path, contents } of input.fileChanges.additions)
        TABLES[path] = new TextDecoder().decode(
          Uint8Array.from(atob(contents), (c) => c.charCodeAt(0)),
        );
      if (scenario.mutationEmpty) return Response.json({});
      throw new TypeError("fetch failed");
    }
    return Response.json({
      data: { createCommitOnBranch: { commit: { oid: `m${n}` } } },
    });
  }
  if (method === "POST" && path === "/graphql") {
    if (scenario.graphqlError || scenario.tablesFail)
      return Response.json({ data: null, errors: [{ message: "Timeout" }] });
    const n = ++graphqlReads;
    lastHead = `h${n}`;
    const { variables } = body as { variables: Record<string, string> };
    const fields: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(variables))
      if (name.startsWith("p"))
        fields[`f${name.slice(1)}`] = {
          object: { text: TABLES[value], isTruncated: false },
        };
    return Response.json({
      data: {
        r0: {
          isPrivate: false,
          viewerPermission: "ADMIN",
          defaultBranchRef: {
            name: "main",
            target: { oid: `h${n}`, tree: { oid: `t${n}` }, ...fields },
          },
        },
      },
    });
  }
  if (method === "GET" && path === "/repos/o/r")
    return scenario.tablesFail
      ? Response.json({ message: "Repo gone" }, { status: 404 })
      : Response.json({ default_branch: "main", permissions: { push: true } });
  if (method === "GET" && path === "/repos/o/r/branches/main") {
    const n = ++branchReads;
    lastHead = `rest${n}`;
    return Response.json({
      commit: { sha: `rest${n}`, commit: { tree: { sha: `resttree${n}` } } },
    });
  }
  const content = path.match(/^\/repos\/o\/r\/contents\/(.+)$/);
  if (method === "GET" && content && url.searchParams.get("ref") === lastHead)
    return Response.json({
      content: btoa(
        TABLES[decodeURIComponent(content[1])] ?? "<mei>base</mei>",
      ),
      encoding: "base64",
    });
  if (
    method === "GET" &&
    path === "/repos/bob/r/contents/sources/score.mei" &&
    url.searchParams.get("ref") === "head5"
  )
    return Response.json({ content: btoa("not mei"), encoding: "base64" });
  if (method === "GET" && path === "/repos/o/r/pulls/5/commits")
    return Response.json(scenario.lapsed ? COMMITS : []);
  if (method === "GET" && path === "/repos/o/r/pulls/5")
    return scenario.prMissing
      ? Response.json({ message: "Not Found" }, { status: 404 })
      : Response.json({
          body: scenario.setupHead
            ? '<!-- lets-encode:command {"command":"campaign.submitZones","version":1,"user_id":"42","timestamp":"2026-11-18T10:00:00Z","input":{"task_id":"T0001"}} -->'
            : null,
          changed_files: 1,
          commits: 1,
          created_at: openedAt,
          state: scenario.prClosed ? "closed" : "open",
          head: { sha: "head5", repo: { full_name: "bob/r" } },
          base: { sha: "base5" },
        });
  if (method === "GET" && path === "/repos/o/r/pulls/5/files")
    return Response.json(PR_FILES);
  if (scenario.expiredWork || scenario.lapsed) {
    if (path === "/repos/o/r/pulls/3")
      return Response.json({
        state: "closed",
        head: { sha: "old", repo: { full_name: "eva/r" } },
        base: { sha: "base3" },
      });
    if (path.startsWith("/repos/o/r/compare/"))
      return Response.json({ commits: COMMITS });
    if (/^\/repos\/(eva|bob)\/r\/contents\/tracking\/lock.csv$/.test(path)) {
      if (scenario.lapsed)
        console.log(`[mock] work of ${url.searchParams.get("ref")}`);
      return Response.json({
        content: btoa(
          scenario.lapsed
            ? branchLocks
            : scenario.expiredWork === "own"
              ? EXPIRED
              : lockTable("2026-11-01T09:00:00Z", "2026-11-02T09:00:00Z"),
        ),
        encoding: "base64",
      });
    }
    if (/^\/repos\/(eva|bob)\/r\/contents\//.test(path))
      return Response.json({ content: btoa("<mei/>"), encoding: "base64" });
    if (method === "GET" && path.startsWith("/repos/o/r/git/commits/"))
      return Response.json({ sha: "h1", tree: { sha: "t1" } });
    if (method === "PATCH" && path.startsWith("/repos/o/r/git/refs/heads/wip-"))
      return scenario.copyFails
        ? Response.json({ message: "Refused" }, { status: 403 })
        : Response.json({});
  }
  if (scenario.oldBranches) {
    if (method === "GET" && path === "/repos/o/r/git/matching-refs/heads/")
      return Response.json(
        ["a", "b", "c", "d"].map((id) => ({
          ref: `refs/heads/claim-${id}-0123abcd`,
          object: { sha: id },
        })),
      );
    if (method === "GET" && /^\/repos\/o\/r\/git\/commits\/[abcd]$/.test(path))
      return Response.json({ committer: { date: "2026-01-01T00:00:00Z" } });
    const branch = /^o:claim-(.)-/.exec(
      url.searchParams.get("head") ?? "",
    )?.[1];
    if (branch) {
      const closed = (hours: number) => [
        {
          state: "closed",
          closed_at: new Date(Date.now() - hours * 3.6e6).toISOString(),
        },
      ];
      return Response.json(
        {
          a: closed(1),
          b: closed(8 * 24),
          d: [{ state: "open", closed_at: null }],
        }[branch] ?? [],
      );
    }
    if (method === "DELETE") return new Response(null, { status: 204 });
  }
  if (
    method === "GET" &&
    path === "/repos/o/r/pulls" &&
    scenario.ranOut &&
    ++pullLists > 1
  )
    return Response.json([
      ...(scenario.twoClaims ? CLAIMS : []),
      {
        number: 4,
        created_at: ranOutAt,
        draft: false,
        user: { id: 77, login: "eva", type: "User" },
        head: {
          sha: "head4",
          ref: "encode-T0001",
          repo: { full_name: "eva/r" },
        },
        body: null,
      },
    ]);
  if (method === "GET" && path === "/repos/o/r/pulls")
    return Response.json(
      scenario.twoClaims
        ? CLAIMS
        : scenario.ownRun
          ? [
              {
                number: 5,
                created_at: openedAt,
                draft: false,
                user: { id: 42, login: "bob", type: "User" },
                head: {
                  sha: "head5",
                  ref: "claim-T0001",
                  repo: { full_name: "bob/r" },
                },
                body: null,
              },
            ]
          : [],
    );
  if (
    method === "GET" &&
    path === "/repos/o/r/actions/workflows/caller.yml/runs" &&
    url.searchParams.get("head_sha") === "head5"
  )
    return Response.json({
      workflow_runs: [
        {
          id: 1,
          status: scenario.ownRun,
          conclusion: scenario.ownRun === "completed" ? "failure" : null,
          created_at: openedAt,
          html_url: "",
        },
      ],
    });
  if (method === "POST" && path === "/repos/o/r/git/trees") {
    console.log(`[mock] tree ${(body as { base_tree: string }).base_tree}`);
    return Response.json({ sha: "newtree" });
  }
  if (method === "POST" && path === "/repos/o/r/git/commits") {
    console.log(`[mock] commit ${(body as { parents: string[] }).parents}`);
    return Response.json({ sha: "newcommit" });
  }
  if (method === "PATCH" && path === "/repos/o/r/git/refs/heads/main")
    return scenario.movedOnce && ++refUpdates === 1
      ? Response.json(
          { message: "Update is not a fast forward" },
          { status: 422 },
        )
      : Response.json({});
  if (method === "POST" && path === "/repos/o/r/issues/5/comments") {
    console.log(
      `[mock] comment ${scenario.twoClaims ? `${url.pathname} ` : ""}${(body as { body: string }).body.split("\n", 1)[0]}`,
    );
    return Response.json({ id: 1 });
  }
  if (method === "PATCH" && path === "/repos/o/r/pulls/5")
    return Response.json({ state: "closed" });
  console.log(`[mock] unexpected ${method} ${path}`);
  return Response.json({ message: "Unexpected" }, { status: 400 });
}

globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const method = (init?.method ?? "GET").toUpperCase();
  console.log(`[mock] start ${method} ${url.pathname}`);
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  const slow = scenario.slowGraphql && url.pathname === "/graphql";
  await new Promise((resolve) => setTimeout(resolve, slow ? 300 : 20));
  console.log(`[mock] end ${method} ${url.pathname}`);
  return answer(method, url, body);
};
