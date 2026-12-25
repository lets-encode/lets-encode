// A submission whose run failed or never started: the app closes and reopens
// its pull request once. The tests run the real command layer against a small
// GitHub on a virtual clock, so minutes pass at once and in order.

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import {
  invoke,
  resumeFollowing,
  setVerdictSink,
  type CommandContext,
} from "../commands.ts";
import { waitForPrProcessed } from "../commands/change-request.ts";
import { reopenLeftClosed } from "../commands/restart.ts";
import { ApiError } from "../forge/github-rest.ts";
import { setupCommands } from "../setup-commands.ts";
import { contractMarker } from "../coordinator-policy.ts";
import { HISTORY_PATH } from "../campaign-tables.ts";
import type { ForgeClient, WorkflowRunInfo } from "../forge/types.ts";
import { fakeForge, type ForgeOverrides } from "./fake-forge.ts";
import { historyCsv, lockCsv } from "./tables-fixture.ts";

// ---------------------------------------------------------------------------
// The virtual clock: setTimeout and Date.now, advanced by `until`.

const START = Date.parse("2026-06-01T10:00:00Z");
let now = START;
let timers: { at: number; run: () => void }[] = [];
const real = { setTimeout: globalThis.setTimeout, now: Date.now };

/** The browser's localStorage, which the tabs of a test share. */
let stored = new Map<string, string>();
const storage = {
  get length() {
    return stored.size;
  },
  key: (i: number) => [...stored.keys()][i] ?? null,
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
  removeItem: (key: string) => void stored.delete(key),
};
/** The pull requests noted as still to be reopened. */
const noted = () =>
  [...stored.keys()].filter((key) => key.startsWith("lets-encode:reopen:"));

beforeEach(() => {
  now = START;
  timers = [];
  stored = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
  });
  Date.now = () => now;
  globalThis.setTimeout = ((run: () => void, ms = 0) => {
    timers.push({ at: now + ms, run });
    return 0;
  }) as unknown as typeof setTimeout;
});
afterEach(() => {
  Date.now = real.now;
  delete (globalThis as { localStorage?: unknown }).localStorage;
  globalThis.setTimeout = real.setTimeout;
});

const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Let time pass until `done` settles, or for `ms`. */
async function until<T>(done: Promise<T> | number): Promise<T | undefined> {
  const end = typeof done === "number" ? now + done : Infinity;
  let result: { value: T } | null = null;
  let error: unknown = null;
  if (typeof done !== "number")
    done.then(
      (value) => (result = { value }),
      (e) => (error = e ?? new Error("rejected")),
    );
  for (;;) {
    await settled();
    if (error) throw error;
    if (result) return (result as { value: T }).value;
    timers.sort((a, b) => a.at - b.at);
    const next = timers[0];
    if (!next || next.at > end) {
      assert.ok(end !== Infinity, "nothing left to wait for");
      now = end;
      return undefined;
    }
    timers.shift();
    now = Math.max(now, next.at);
    next.run();
  }
}

// ---------------------------------------------------------------------------
// GitHub with pull request #7, opened now. `starts` says what each opening and
// reopening leads to: a run that fails or is accepted after ten seconds, one
// that waits for a machine for `queued` minutes and is then accepted, one that
// runs that long, or none.

type Start =
  | "fails"
  | "accepted"
  | "none"
  | "startup"
  | { queued: number }
  | { runs: number }
  | { failsAfter: number };

const VIEWER = "9001";
const ANSWER_MS = 100;

function github(starts: Start[], overrides: ForgeOverrides = {}) {
  const iso = () => new Date(now).toISOString();
  const pr = { state: "open", createdAt: iso(), head: "abc" };
  const runs: WorkflowRunInfo[] = [];
  const comments: {
    id: number;
    by: string;
    body: string;
    created_at: string;
  }[] = [];
  const log: string[] = [];
  let history = historyCsv();
  let ids = 100;

  const later = (ms: number, run: () => void) => setTimeout(run, ms);
  const accept = () => {
    if (pr.state !== "open") return;
    history = historyCsv(
      `${iso()},P0001,,${VIEWER},claim_encoding,accepted,,,,,7`,
    );
    comments.push({
      id: ids++,
      by: "bot",
      body: `✅ Claim accepted.\n\n${contractMarker()}`,
      created_at: iso(),
    });
    pr.state = "closed";
    log.push("decided");
  };
  const start = () => {
    const what = starts.shift() ?? "none";
    if (what === "none") return;
    later(3_000, () => {
      const run: WorkflowRunInfo = {
        id: ids++,
        status: "queued",
        conclusion: null,
        created_at: iso(),
        html_url: `https://example.test/run/${ids}`,
      };
      runs.unshift(run);
      const end = (conclusion: string) => {
        if (conclusion === "success") accept();
        run.status = "completed";
        run.conclusion = conclusion;
      };
      if (what === "startup") return end("startup_failure");
      if (typeof what === "object" && "queued" in what)
        return later(what.queued * 60_000, () => end("success"));
      run.status = "in_progress";
      if (typeof what === "object" && "failsAfter" in what)
        return later(what.failsAfter * 60_000, () => end("failure"));
      later(typeof what === "object" ? what.runs * 60_000 : 10_000, () =>
        end(what === "fails" ? "failure" : "success"),
      );
    });
  };
  start();

  // Every answer takes ANSWER_MS, so requests of two tabs interleave.
  const answer = async <T>(read: () => T): Promise<T> => {
    await new Promise<void>((resolve) => setTimeout(resolve, ANSWER_MS));
    return read();
  };
  const forge = fakeForge({
    getRepoSubscription: async () => ({ subscribed: false, ignored: true }),
    getRepoHead: async () => ({
      sha: "head1",
      treeSha: "tree1",
      branch: "main",
      canPush: false,
    }),
    getRepoFile: (_owner, _repo, path) =>
      answer(() => (path === HISTORY_PATH ? history : lockCsv())),
    openChangePr: async () => opened(),
    ensureFork: async () => ({ owner: "volunteer", repo: "campaign" }),
    getPullRequestHeadRepo: async () => ({
      owner: "volunteer",
      repo: "campaign",
    }),
    deleteBranch: async (_owner, _repo, branch) => {
      log.push(`delete ${branch}`);
    },
    getPullRequestState: () => answer(() => pr.state),
    getPullRequestHead: () => answer(() => pr.head),
    getLastIssueComment: () =>
      answer(() => comments.findLast((c) => c.by === "bot")?.body ?? null),
    listCommentsBy: (_owner, _repo, _number, userId) =>
      answer(() => comments.filter((c) => c.by === userId)),
    commentOnPullRequest: (_owner, _repo, _number, body) =>
      answer(() => {
        const comment = { id: ids++, by: VIEWER, body, created_at: iso() };
        comments.push(comment);
        log.push("mark");
        return comment;
      }),
    closePullRequest: () =>
      answer(() => {
        pr.state = "closed";
        log.push("close");
      }),
    reopenPullRequest: () =>
      answer(() => {
        if (pr.state === "open") return;
        pr.state = "open";
        log.push("reopen");
        start();
      }),
    listWorkflowRuns: () => answer(() => runs.map((r) => ({ ...r }))),
    getWorkflowRun: (_owner, _repo, id) =>
      answer(() => ({ ...runs.find((r) => r.id === id)! })),
    getWorkflowRunJobs: () => answer(() => []),
    ...overrides,
  });
  const opened = () => ({
    number: 7,
    html_url: "https://example.test/pr/7",
    headSha: "abc",
    createdAt: pr.createdAt,
    head: { owner: "volunteer", repo: "campaign", branch: "claim-P0001-x" },
  });
  return {
    forge,
    log,
    pr,
    comments,
    opened,
    accept,
    /** What was done to the pull request, without the clean-up of branches. */
    steps: () => log.filter((l) => !l.startsWith("delete")),
  };
}

const context = (
  forge: ForgeClient,
  progress: CommandContext["progress"] = () => {},
): CommandContext => ({
  forge,
  repoId: 555,
  owner: "campaign-owner",
  repo: "campaign",
  viewer: VIEWER,
  viewerLogin: "volunteer",
  meiFriendUrl: "https://mei-friend.example",
  progress,
});

/** The verdicts that settle in the list of background decisions. */
function verdicts() {
  const seen: { state: string; message: string; runFailed?: boolean }[] = [];
  let begun = 0;
  setVerdictSink({
    begin: () => `entry-${++begun}`,
    attachPr: () => {},
    settle: (_id, state, message, runFailed) =>
      seen.push({ state, message, runFailed }),
    recorded: () => {},
  });
  return seen;
}

const claim = (
  { forge }: { forge: ForgeClient },
  progress?: CommandContext["progress"],
) =>
  invoke(
    setupCommands.claimTask,
    { task_id: "P0001" },
    context(forge, progress),
  );

/** Follow #7 in the background, as a tab does after a reload. */
const follow = (
  { forge, opened }: Pick<ReturnType<typeof github>, "forge" | "opened">,
  openedAt = now,
) =>
  resumeFollowing(
    context(forge),
    "Claim of P0001",
    { kind: "claim", task: "P0001" },
    "entry-0",
    opened(),
    openedAt,
  );

const MINUTE = 60_000;

// ---------------------------------------------------------------------------

test("a failed run is started again once, and the overlay says so", async () => {
  const seen = verdicts();
  const steps: string[] = [];
  const hub = github(["fails", "accepted"]);
  const result = await until(claim(hub, (u) => u.step && steps.push(u.step)));
  assert.equal(result?.error, undefined);
  assert.equal(result?.ok, true);
  assert.deepEqual(hub.steps(), ["mark", "close", "reopen", "decided"]);
  assert.ok(
    steps.includes(
      "The run for submission #7 failed. It is being tried again now.",
    ),
  );
  assert.deepEqual(seen, []);
});

test("a second failure is reported, and the submission is not restarted again", async () => {
  const seen = verdicts();
  const hub = github(["fails", "fails"]);
  const result = await until(claim(hub));
  assert.match(result?.error ?? "", /^Submission #7 could not be processed/);
  assert.match(result?.error ?? "", /tried again automatically/);
  await until(20 * MINUTE);
  assert.deepEqual(hub.steps(), ["mark", "close", "reopen"]);
  assert.equal(hub.pr.state, "open");
  // The scheduled run decides it, which the follow in the background sees.
  hub.accept();
  await until(5 * MINUTE);
  assert.deepEqual(
    seen.map((v) => v.state),
    ["accepted"],
  );
});

test("a run that has not appeared within a minute is started again", async () => {
  verdicts();
  const steps: [number, string][] = [];
  const hub = github(["none", "accepted"]);
  const result = await until(
    claim(hub, (u) => u.step && steps.push([now - START, u.step])),
  );
  assert.equal(result?.ok, true);
  assert.equal(result?.outcome, undefined);
  assert.deepEqual(hub.steps(), ["mark", "close", "reopen", "decided"]);
  const again = steps.find(([, step]) => step.includes("tried again now"));
  assert.equal(
    again?.[1],
    "No run has started for submission #7. It is being tried again now.",
  );
  assert.ok(again![0] >= MINUTE && again![0] < 70_000);
});

test("without a second run either the claim stays pending and is not restarted again", async () => {
  const seen = verdicts();
  const hub = github(["none", "none"]);
  const result = await until(claim(hub));
  assert.equal(result?.outcome, "pending");
  await until(30 * MINUTE);
  assert.deepEqual(hub.steps(), ["mark", "close", "reopen"]);
  assert.deepEqual(seen, []);
});

test("a run that waits for a machine or is still running is left alone", async () => {
  for (const start of [{ queued: 5 }, { runs: 5 }]) {
    const seen = verdicts();
    const hub = github([start]);
    follow(hub);
    await until(6 * MINUTE);
    assert.deepEqual(hub.steps(), ["decided"]);
    assert.deepEqual(
      seen.map((v) => v.state),
      ["accepted"],
    );
  }
});

test("nothing is restarted while the runs cannot be read", async () => {
  verdicts();
  const hub = github(["none"], {
    listWorkflowRuns: async () => {
      throw new Error("502");
    },
  });
  follow(hub);
  await until(10 * MINUTE);
  assert.deepEqual(hub.steps(), []);
});

test("nothing is restarted once a decision is recorded or the automation has answered", async () => {
  const recorded = historyCsv(
    `2026-06-01T10:00:05Z,P0001,,${VIEWER},claim_encoding,accepted,,,,,7`,
  );
  verdicts();
  const row = github(["fails"], {
    getRepoFile: async (_owner, _repo, path) =>
      path === HISTORY_PATH ? recorded : lockCsv(),
  });
  assert.equal((await until(claim(row)))?.ok, true);
  assert.deepEqual(row.steps(), []);

  const answered = github(["fails"], {
    getLastIssueComment: async () => `❌ Rejected.\n\n${contractMarker()}`,
  });
  const result = await until(claim(answered));
  assert.match(result?.error ?? "", /could not be processed/);
  assert.deepEqual(answered.steps(), []);
});

test("a submission followed in the background restarts without a verdict in between", async () => {
  for (const start of ["fails", "none"] as const) {
    const seen = verdicts();
    const hub = github([start, "accepted"]);
    follow(hub);
    await until(5 * MINUTE);
    assert.deepEqual(hub.steps(), ["mark", "close", "reopen", "decided"]);
    assert.deepEqual(
      seen.map((v) => v.state),
      ["accepted"],
    );
  }
});

test("two tabs restart once, and neither shows a rejection", async () => {
  for (const start of ["fails", "none"] as const) {
    // The second tab's looks fall on every part of the restart, the moment
    // the pull request is closed among them.
    for (let lag = 0; lag < 3_000; lag += 50) {
      const seen = verdicts();
      const hub = github([start, "accepted"]);
      follow(hub);
      await until(lag);
      follow(hub);
      await until(5 * MINUTE);
      const steps = hub.steps();
      assert.equal(steps.filter((s) => s === "close").length, 1, `${lag}`);
      assert.equal(steps.filter((s) => s === "reopen").length, 1, `${lag}`);
      assert.deepEqual(
        seen.map((v) => v.state),
        ["accepted", "accepted"],
        `${start} ${lag}`,
      );
    }
  }
});

test("a reload does not restart a second time", async () => {
  const seen = verdicts();
  const hub = github(["fails", "fails"]);
  follow(hub);
  await until(2 * MINUTE);
  assert.equal(seen[0]?.runFailed, true);
  follow(hub, START);
  await until(10 * MINUTE);
  assert.deepEqual(hub.steps(), ["mark", "close", "reopen"]);
});

test("a tab that was left between closing and reopening is made good by the next", async () => {
  const seen = verdicts();
  const hub = github(["none", "accepted"]);
  await until(MINUTE);
  // The closing tab's last two steps.
  hub.comments.push({
    id: 1,
    by: VIEWER,
    body: "…<!-- lets-encode-restart -->",
    created_at: new Date(now).toISOString(),
  });
  hub.pr.state = "closed";
  follow(hub, START);
  await until(10_000);
  assert.deepEqual(hub.steps(), []);
  assert.equal(seen.length, 0);
  await until(MINUTE);
  assert.deepEqual(hub.steps(), ["reopen", "decided"]);
  assert.deepEqual(
    seen.map((v) => v.state),
    ["accepted"],
  );
});

test("a submission decided while it was being restarted shows its decision", async () => {
  const seen = verdicts();
  // Its branch is gone once it is decided, so it cannot be reopened.
  const hub = github(["fails"], {
    closePullRequest: async () => {
      hub.accept();
    },
    reopenPullRequest: async () => {
      throw new Error("422");
    },
  });
  const result = await until(claim(hub));
  assert.equal(result?.ok, true);
  assert.equal(result?.error, undefined);
  assert.deepEqual(seen, []);
});

test("an outdated closed state after the reopening is no rejection", async () => {
  const seen = verdicts();
  const hub = github(["none", "accepted"]);
  hub.comments.push({
    id: 1,
    by: VIEWER,
    body: "<!-- lets-encode-restart -->",
    created_at: new Date(now).toISOString(),
  });
  hub.pr.state = "closed";
  let staleUntil = Infinity;
  const { getPullRequestState, reopenPullRequest } = hub.forge;
  const stale: Partial<ForgeClient> = {
    getPullRequestState: async (...args) =>
      now < staleUntil ? "closed" : getPullRequestState(...args),
    reopenPullRequest: async (...args) => {
      await reopenPullRequest(...args);
      staleUntil = now + 5_000;
    },
  };
  const forge = new Proxy(hub.forge, {
    get: (target, property) =>
      stale[property as keyof ForgeClient] ??
      target[property as keyof ForgeClient],
  });
  follow({ forge, opened: hub.opened });
  await until(2 * MINUTE);
  assert.deepEqual(hub.steps(), ["reopen", "decided"]);
  assert.deepEqual(
    seen.map((v) => v.state),
    ["accepted"],
  );
});

test("a submission closed again by hand is not reopened a second time", async () => {
  const seen = verdicts();
  const hub = github(["none", "none"]);
  follow(hub);
  await until(2 * MINUTE);
  for (let i = 0; i < 3; i++) {
    hub.pr.state = "closed";
    await until(2 * MINUTE);
  }
  assert.equal(hub.steps().filter((s) => s === "reopen").length, 2);
  assert.equal(seen.length, 1);
});

test("a run that fails after more than a minute is not also called missing", async () => {
  verdicts();
  const steps: string[] = [];
  const hub = github([{ failsAfter: 2 }, "accepted"]);
  await until(
    (async () => {
      const ctx = context(
        hub.forge,
        (u) => u.step?.includes("tried again now") && steps.push(u.step),
      );
      return waitForPrProcessed(ctx, hub.opened(), { waitMs: 10 * MINUTE });
    })(),
  );
  assert.deepEqual(steps, [
    "The run for submission #7 failed. It is being tried again now.",
  ]);
});

test("a history that stays unreadable ends the follow as still being processed", async () => {
  const seen = verdicts();
  let reads = 0;
  const hub = github(["fails"], {
    getRepoFile: async () => {
      reads++;
      throw new Error("502");
    },
  });
  follow(hub);
  await until(5 * MINUTE);
  assert.equal(reads, 3);
  assert.deepEqual(hub.steps(), []);
  assert.deepEqual(
    seen.map((v) => v.state),
    ["timeout"],
  );
});

test("a mark by another account changes nothing", async () => {
  const seen = verdicts();
  const hub = github(["none"]);
  hub.comments.push({
    id: 1,
    by: "4711",
    body: "<!-- lets-encode-restart -->",
    created_at: new Date(now).toISOString(),
  });
  hub.pr.state = "closed";
  follow(hub);
  await until(MINUTE);
  assert.deepEqual(
    seen.map((v) => v.state),
    ["rejected"],
  );
});

test("a submission that cannot be reopened says so", async () => {
  const seen = verdicts();
  const refuse = async () => {
    throw new ApiError(422, "422");
  };
  const overlay = github(["fails"], { reopenPullRequest: refuse });
  const result = await until(claim(overlay));
  const text =
    "Submission #7 was closed to try it again and could not be reopened. It was not processed. Submit again.";
  assert.equal(result?.error, text);
  assert.deepEqual(seen, []);

  const hub = github(["fails"], { reopenPullRequest: refuse });
  follow(hub);
  await until(3 * MINUTE);
  assert.deepEqual(seen, [
    { state: "rejected", message: text, runFailed: false },
  ]);
  // The branch holds the work for the next submission.
  assert.ok(!hub.log.some((l) => l.startsWith("delete")));
});

test("a reopening that fails at first is repeated", async () => {
  verdicts();
  let tries = 0;
  const hub = github(["fails", "accepted"]);
  const { reopenPullRequest } = hub.forge;
  const forge = new Proxy(hub.forge, {
    get: (target, property) =>
      property === "reopenPullRequest"
        ? async (...args: Parameters<typeof reopenPullRequest>) => {
            if (tries++ < 2) throw new Error("502");
            return reopenPullRequest(...args);
          }
        : target[property as keyof ForgeClient],
  });
  assert.equal((await until(claim({ forge })))?.ok, true);
  assert.deepEqual(hub.steps(), ["mark", "close", "reopen", "decided"]);
});

test("a restart that fails before the closing leaves the submission open", async () => {
  const refuse = async () => {
    throw new Error("403");
  };
  for (const broken of [
    { commentOnPullRequest: refuse },
    { closePullRequest: refuse },
  ]) {
    verdicts();
    const hub = github(["fails"], broken);
    const result = await until(claim(hub));
    assert.match(result?.error ?? "", /^Submission #7 could not be processed/);
    assert.equal(hub.pr.state, "open");
  }
});

test("without the Actions setting a run is started again only once the setting is there", async () => {
  verdicts();
  // A volunteer may not read the setting.
  const volunteer = github(["startup"], {
    hasAutomationPolicy: async () => null,
  });
  assert.match(
    (await until(claim(volunteer)))?.error ?? "",
    /^Submission #7 is delayed/,
  );
  assert.deepEqual(volunteer.steps(), []);

  let added = 0;
  const owner = github(["startup", "accepted"], {
    hasAutomationPolicy: async () => false,
    ensureAutomationPolicy: async () => {
      added++;
    },
  });
  assert.equal((await until(claim(owner)))?.ok, true);
  assert.equal(added, 1);
  assert.deepEqual(owner.steps(), ["mark", "close", "reopen", "decided"]);
});

// ---------------------------------------------------------------------------
// A pull request the app closed is opened again, whatever happens in between.

/** `hub` with its connection down for `ms` from the closing on. */
function withOutage(hub: ReturnType<typeof github>, ms: number): ForgeClient {
  let from = Infinity;
  return new Proxy(hub.forge, {
    get: (target, property) => {
      const call = target[property as keyof ForgeClient] as (
        ...args: unknown[]
      ) => unknown;
      return async (...args: unknown[]) => {
        if (now >= from && now < from + ms)
          throw new TypeError("Failed to fetch");
        const result = await call(...args);
        if (property === "closePullRequest") from = now;
        return result;
      };
    },
  });
}

test("an outage after the closing ends in a reopened submission", async () => {
  for (const start of ["fails", "none"] as const)
    for (const seconds of [1, 20, 35, 45, 60, 90, 300, 90 * 60]) {
      const seen = verdicts();
      const hub = github([start, "accepted"]);
      follow({ forge: withOutage(hub, seconds * 1_000), opened: hub.opened });
      await until(seconds * 1_000 + 10 * MINUTE);
      assert.deepEqual(
        hub.steps(),
        ["mark", "close", "reopen", "decided"],
        `${start} ${seconds}`,
      );
      assert.deepEqual(
        seen.map((v) => v.state),
        ["accepted"],
        `${start} ${seconds}`,
      );
      assert.deepEqual(noted(), []);
    }
});

test("an outage during an overlay command is followed on in the background", async () => {
  for (const seconds of [45, 90, 300]) {
    const seen = verdicts();
    const hub = github(["fails", "accepted"]);
    const result = await until(
      claim({ forge: withOutage(hub, seconds * 1_000) }),
    );
    assert.equal(result?.error, undefined, `${seconds}`);
    await until(10 * MINUTE);
    assert.deepEqual(hub.steps(), ["mark", "close", "reopen", "decided"]);
    assert.ok(seen.every((v) => v.state === "accepted"));
    assert.deepEqual(noted(), []);
  }
});

test("a page left between closing and reopening is made good at the next visit", async () => {
  verdicts();
  const hub = github(["fails", "accepted"], {
    // The page is gone: no answer reaches it.
    reopenPullRequest: () => new Promise<void>(() => {}),
  });
  void claim(hub);
  await until(MINUTE);
  assert.deepEqual(hub.steps(), ["mark", "close"]);
  assert.equal(noted().length, 1);

  // Another account in this browser does not touch it.
  const contextFor = (forge: ForgeClient) => () => context(forge);
  await until(reopenLeftClosed("4711", contextFor(hub.forge)));
  assert.equal(noted().length, 1);

  const visit = new Proxy(hub.forge, {
    get: (target, property) =>
      property === "reopenPullRequest"
        ? async () => {
            hub.pr.state = "open";
            hub.log.push("reopen");
          }
        : target[property as keyof ForgeClient],
  });
  await until(reopenLeftClosed(VIEWER, contextFor(visit)));
  assert.deepEqual(hub.steps(), ["mark", "close", "reopen"]);
  assert.deepEqual(noted(), []);
});

test("a visit leaves open and decided submissions alone, and keeps what it cannot read", async () => {
  const note = () =>
    stored.set(
      `lets-encode:reopen:${VIEWER}:555/7`,
      JSON.stringify({ repoId: 555, owner: "o", repo: "r", pr: 7, at: now }),
    );
  const visit = (forge: ForgeClient) =>
    until(reopenLeftClosed(VIEWER, () => context(forge)));

  const open = github(["none"]);
  note();
  await visit(open.forge);
  assert.deepEqual(open.steps(), []);
  assert.deepEqual(noted(), []);

  const answered = github(["none"]);
  answered.accept();
  note();
  await visit(answered.forge);
  assert.deepEqual(answered.steps(), ["decided"]);
  assert.deepEqual(noted(), []);

  for (const [error, kept] of [
    [new ApiError(422, "refused"), 0],
    [new ApiError(502, "no answer"), 1],
    [new ApiError(401, "logged out"), 1],
    [new TypeError("Failed to fetch"), 1],
  ] as const) {
    const hub = github(["none"], {
      reopenPullRequest: async () => {
        throw error;
      },
    });
    hub.pr.state = "closed";
    note();
    await visit(hub.forge);
    assert.equal(noted().length, kept, error.message);
  }
});

test("a restart leaves no note behind", async () => {
  verdicts();
  const hub = github(["fails", "accepted"]);
  let atClosing = 0;
  const { closePullRequest } = hub.forge;
  const forge = new Proxy(hub.forge, {
    get: (target, property) =>
      property === "closePullRequest"
        ? (...args: Parameters<typeof closePullRequest>) => {
            atClosing = noted().length;
            return closePullRequest(...args);
          }
        : target[property as keyof ForgeClient],
  });
  await until(claim({ forge }));
  assert.equal(atClosing, 1);
  assert.deepEqual(noted(), []);
});

test("a submission with a newer push follows that push's run and is not restarted", async () => {
  const seen = verdicts();
  const asked: (string | undefined)[] = [];
  const hub = github(["fails"]);
  hub.pr.head = "newer";
  const { listWorkflowRuns, getWorkflowRun } = hub.forge;
  const newer: WorkflowRunInfo = {
    id: 1,
    status: "in_progress",
    conclusion: null,
    created_at: new Date(now + 20_000).toISOString(),
    html_url: "",
  };
  const runs: Partial<ForgeClient> = {
    listWorkflowRuns: async (...args) => {
      asked.push(args[3]?.headSha);
      return args[3]?.headSha === "newer" ? [newer] : listWorkflowRuns(...args);
    },
    getWorkflowRun: async (...args) =>
      args[2] === newer.id ? newer : getWorkflowRun(...args),
  };
  const forge = new Proxy(hub.forge, {
    get: (target, property) =>
      runs[property as keyof ForgeClient] ??
      target[property as keyof ForgeClient],
  });
  follow({ forge, opened: hub.opened });
  await until(3 * MINUTE);
  assert.ok(asked.includes("newer"));
  assert.deepEqual(hub.steps(), []);
  hub.accept();
  await until(MINUTE);
  assert.deepEqual(
    seen.map((v) => v.state),
    ["accepted"],
  );
});

test("a second failure after an outage is reported at once", async () => {
  for (const seconds of [1, 45, 300]) {
    // The round before still follows its submission, under the same number.
    timers = [];
    stored = new Map();
    const seen = verdicts();
    const hub = github(["fails", "fails"]);
    follow({ forge: withOutage(hub, seconds * 1_000), opened: hub.opened });
    await until(seconds * 1_000 + 3 * MINUTE);
    assert.equal(seen[0]?.runFailed, true, `${seconds}`);
    assert.deepEqual(hub.steps(), ["mark", "close", "reopen"]);
  }
});

test("while GitHub takes no writes, the attempts to reopen become rare", async () => {
  const seen = verdicts();
  let attempts = 0;
  let refusing = true;
  const hub = github(["fails", "accepted"]);
  const { reopenPullRequest } = hub.forge;
  const forge = new Proxy(hub.forge, {
    get: (target, property) =>
      property === "reopenPullRequest"
        ? async (...args: Parameters<typeof reopenPullRequest>) => {
            attempts++;
            if (refusing) throw new ApiError(502, "no answer");
            return reopenPullRequest(...args);
          }
        : target[property as keyof ForgeClient],
  });
  follow({ forge, opened: hub.opened });
  await until(60 * MINUTE);
  assert.ok(attempts <= 60, `${attempts}`);
  assert.equal(seen.length, 0);
  refusing = false;
  await until(15 * MINUTE);
  assert.deepEqual(
    seen.map((v) => v.state),
    ["accepted"],
  );
});

test("a note a week old no longer keeps a wait going", async () => {
  const seen = verdicts();
  const hub = github(["none"], {
    getPullRequestState: async () => {
      throw new ApiError(401, "logged out");
    },
  });
  stored.set(
    `lets-encode:reopen:${VIEWER}:555/7`,
    JSON.stringify({
      repoId: 555,
      owner: "o",
      repo: "r",
      pr: 7,
      at: now - 8 * 24 * 60 * MINUTE,
    }),
  );
  follow(hub);
  await until(MINUTE);
  assert.deepEqual(
    seen.map((v) => v.state),
    ["timeout"],
  );
});
