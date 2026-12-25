import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Runs scripts/coordinator.ts for PR #5 on o/r in a child process, against
// the GitHub of coordinator-fetch-mock.ts.
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MOCK = new URL("./coordinator-fetch-mock.ts", import.meta.url).href;

function runCoordinator(
  scenario: Record<string, boolean | string> = {},
  event = "pull_request_target",
): {
  status: number | null;
  mock: string[];
  /** The endpoints of the run's `[github-api-requests]` log. */
  logged: string[];
  stderr: string;
} {
  const run = spawnSync(
    process.execPath,
    ["--import", "tsx", "--import", MOCK, "scripts/coordinator.ts"],
    {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 30_000,
      env: {
        PATH: process.env.PATH,
        GH_TOKEN: "token",
        BASE_REPO: "o/r",
        EVENT_NAME: event,
        PR_NUMBER: "5",
        PR_AUTHOR: "42",
        PR_AUTHOR_LOGIN: "bob",
        HEAD_REPO: "bob/r",
        HEAD_SHA: "head5",
        HEAD_REF: scenario.kind === "encoding" ? "encode-T0001" : "claim-T0001",
        MOCK_SCENARIO: JSON.stringify(scenario),
      },
    },
  );
  const log = /\[github-api-requests\] (.*)/.exec(run.stdout);
  return {
    status: run.status,
    logged: log
      ? (JSON.parse(log[1]) as unknown[][]).map((r) => `${r[2]} ${r[4]}`)
      : [],
    mock: run.stdout
      .split("\n")
      .filter((line) => line.startsWith("[mock] "))
      .map((line) => line.slice("[mock] ".length)),
    stderr: run.stderr,
  };
}

const started = (mock: string[], prefix: string) =>
  mock.filter((line) => line.startsWith(`start ${prefix}`));

// The commits of a run: mutations by expected head, REST trees and commits.
const commits = (mock: string[]) =>
  mock.filter((line) => /^(mutation|tree|commit) /.test(line));

test("a claim reads the head and its tables in one query, started with the pull request read, and commits on that head in one mutation", () => {
  const { status, mock, logged } = runCoordinator();
  assert.equal(status, 0);
  assert.deepEqual(started(mock, "POST /graphql").length, 2);
  assert.deepEqual(started(mock, "GET /repos/o/r/contents"), []);
  assert.deepEqual(started(mock, "GET /repos/o/r/branches"), []);
  assert.ok(
    mock.indexOf("start POST /graphql") <
      mock.indexOf("end GET /repos/o/r/pulls/5"),
  );
  assert.deepEqual(commits(mock), ["mutation h1"]);
  assert.deepEqual(started(mock, "POST /repos/o/r/git"), []);
  assert.deepEqual(started(mock, "PATCH /repos/o/r/git"), []);
  // Reads of the tables and the pull request, the mutation, comment and close.
  assert.equal(logged.length, 7);
  assert.ok(mock.includes("end PATCH /repos/o/r/pulls/5"));
  assert.deepEqual(
    mock.filter((line) => line.startsWith("unexpected")),
    [],
  );
});

test("a claim whose commit lost the race reads the tables again and commits on the new head", () => {
  const { status, mock } = runCoordinator({ movedOnce: true });
  assert.equal(status, 0);
  assert.equal(started(mock, "POST /graphql").length, 4);
  // The list of open pull requests is read once.
  assert.equal(
    mock.filter((line) => line === "start GET /repos/o/r/pulls").length,
    1,
  );
  assert.deepEqual(commits(mock), ["mutation h1", "mutation h2"]);
});

test("a claim is refused for a submission opened just before another claim ran out, while this run decided", () => {
  const { status, mock } = runCoordinator({ movedOnce: true, ranOut: true });
  assert.equal(status, 0);
  assert.equal(
    mock.filter((line) => line === "start GET /repos/o/r/pulls").length,
    2,
  );
  const comments = mock.filter((line) => line.startsWith("comment "));
  assert.match(comments.join(), /already_locked/);
});

test("the clean-up decides every claim after one ran out against the list read since", () => {
  const { mock } = runCoordinator(
    { movedOnce: true, ranOut: true, twoClaims: true, ownRun: "completed" },
    "schedule",
  );
  const comments = mock.filter((line) => line.startsWith("comment "));
  assert.equal(comments.length, 2, comments.join("\n"));
  for (const comment of comments) assert.match(comment, /already_locked/);
});

test("the work of an expired claim is kept, that of an earlier one on the same branch is not", () => {
  for (const [expiredWork, kept] of [
    ["own", 1],
    ["earlier", 0],
  ] as const) {
    const { status, mock } = runCoordinator({ expiredWork });
    assert.equal(status, 0);
    assert.equal(
      started(mock, "PATCH /repos/o/r/git/refs/heads/wip-T0001").length,
      kept,
      expiredWork,
    );
    assert.deepEqual(
      mock.filter((line) => line.startsWith("unexpected")),
      [],
    );
  }
});

test("a refused mutation commits through the Git Data API with a warning", () => {
  const { status, mock, stderr } = runCoordinator({ mutationRefused: true });
  assert.equal(status, 0);
  assert.deepEqual(commits(mock), ["mutation h1", "tree t1", "commit h1"]);
  assert.match(
    stderr,
    /The one-request commit failed; committing through the Git Data API: FORBIDDEN: Resource not accessible by integration/,
  );
  assert.ok(mock.includes("end PATCH /repos/o/r/pulls/5"));
});

test("a refused mutation that lost the race reads the tables again", () => {
  const { status, mock } = runCoordinator({
    mutationRefused: true,
    movedOnce: true,
  });
  assert.equal(status, 0);
  assert.deepEqual(commits(mock), [
    "mutation h1",
    "tree t1",
    "commit h1",
    "mutation h2",
    "tree t2",
    "commit h2",
  ]);
});

for (const [answer, scenario] of [
  ["was lost", { mutationLost: true }],
  ["was empty", { mutationEmpty: true }],
] as const)
  test(`a mutation whose answer ${answer} after it committed is not committed again, and the committed decision is posted`, () => {
    const { status, mock } = runCoordinator(scenario);
    assert.equal(status, 0);
    assert.deepEqual(commits(mock), ["mutation h1"]);
    assert.equal(started(mock, "POST /graphql").length, 3);
    const comments = mock.filter((line) => line.startsWith("comment "));
    assert.equal(comments.length, 1);
    assert.match(comments[0], /Claim accepted/);
    assert.ok(mock.includes("end PATCH /repos/o/r/pulls/5"));
  });

test("a claim whose every commit finds main moved is closed as not recorded", () => {
  const { status, mock } = runCoordinator({ movedAlways: true });
  assert.equal(status, 0);
  assert.equal(commits(mock).length, 10);
  assert.deepEqual(
    mock.filter((line) => line.startsWith("comment ")),
    [mock.find((line) => line.startsWith("comment ❌ Not recorded"))],
  );
  assert.ok(mock.includes("end PATCH /repos/o/r/pulls/5"));
});

test("a GraphQL error leaves the table read to REST at the head it reads", () => {
  const { status, mock } = runCoordinator({ graphqlError: true });
  assert.equal(status, 0);
  assert.equal(started(mock, "GET /repos/o/r/branches/main").length, 1);
  assert.equal(started(mock, "GET /repos/o/r/contents").length, 6);
  assert.deepEqual(commits(mock), ["mutation rest1"]);
});

test("a failed pull request read fails the run while the table read fails after it", () => {
  const { status, mock, stderr } = runCoordinator({
    prMissing: true,
    tablesFail: true,
  });
  assert.equal(status, 1);
  assert.match(stderr, /Not Found \(404 GET \/repos\/o\/r\/pulls\/5\)/);
  // The table read's rejection is handled, not reported as unhandled.
  assert.ok(mock.includes("end GET /repos/o/r"));
  assert.doesNotMatch(stderr, /Repo gone/);
  assert.equal(started(mock, "POST /repos/o/r/git").length, 0);
});

test("a closed pull request is left as is although the table read failed", () => {
  const { status, mock, stderr } = runCoordinator({
    prClosed: true,
    tablesFail: true,
  });
  assert.equal(status, 0);
  assert.doesNotMatch(stderr, /Repo gone/);
  assert.equal(started(mock, "POST /repos/o/r/issues").length, 0);
});

test("a failed table read fails the run as the decision's error", () => {
  const { status, stderr } = runCoordinator({ tablesFail: true });
  assert.equal(status, 1);
  assert.match(stderr, /Repo gone \(404 GET repo\)/);
});

test("the table read of a pull request left alone is in the run's request log", () => {
  const { status, logged } = runCoordinator({
    prClosed: true,
    slowGraphql: true,
  });
  assert.equal(status, 0);
  assert.ok(logged.includes("POST /graphql"));
});

// The clean-up starts from maintenance.yml or caller.yml; the runs it looks
// for are the pull requests' own, which only caller.yml has.
test("the clean-up leaves a pull request to its own run in caller.yml and decides it once that has ended", () => {
  for (const event of ["schedule", "workflow_dispatch"])
    for (const ownRun of ["queued", "in_progress", "completed"]) {
      const { mock } = runCoordinator({ ownRun }, event);
      assert.deepEqual(started(mock, "GET /repos/o/r/actions"), [
        "start GET /repos/o/r/actions/workflows/caller.yml/runs",
      ]);
      assert.equal(
        mock.filter((line) => line.startsWith("comment ✅")).length,
        ownRun === "completed" ? 1 : 0,
        `${event} ${ownRun}`,
      );
    }
});

test("the clean-up keeps the branch of a pull request closed within a week", () => {
  const { mock } = runCoordinator({ oldBranches: true }, "schedule");
  assert.deepEqual(started(mock, "DELETE"), [
    "start DELETE /repos/o/r/git/refs/heads/claim-b-0123abcd",
    "start DELETE /repos/o/r/git/refs/heads/claim-c-0123abcd",
  ]);
});

test("a review verdict takes config and comments from the table read", () => {
  const { status, mock } = runCoordinator({ kind: "validation" });
  assert.equal(status, 0);
  assert.equal(started(mock, "POST /graphql").length, 2);
  assert.deepEqual(started(mock, "GET /repos/o/r/contents"), []);
  assert.deepEqual(commits(mock), ["mutation h1"]);
});

for (const locator of ["segment-mdiv-1", "scoredef"])
  test(`a submission of ${locator} reads the two scores and takes the rest from the table read`, () => {
    const { status, mock } = runCoordinator({ kind: "encoding", locator });
    assert.equal(status, 0);
    assert.deepEqual(started(mock, "GET /repos/o/r/contents"), [
      "start GET /repos/o/r/contents/sources/score.mei",
    ]);
    assert.ok(
      mock.includes("start GET /repos/bob/r/contents/sources/score.mei"),
    );
    assert.deepEqual(
      mock.filter((line) => line.startsWith("unexpected")),
      [],
    );
  });
