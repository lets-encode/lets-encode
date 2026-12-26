import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";

import {
  commands,
  commentInput,
  invoke,
  hasSavedWork,
  resumeFollowing,
  setVerdictSink,
  type CommandContext,
} from "../commands.ts";
import { setupCommands } from "../setup-commands.ts";
import { envelopeFromPrBody } from "../command-envelope.ts";
import { OLD_CAMPAIGN } from "../campaign-graph.ts";
import { contractMarker } from "../coordinator-policy.ts";
import {
  buildFacsimileMei,
  initialFacsimileModel,
  parseFacsimileMei,
} from "../mei-facsimile.ts";
import { HISTORY_PATH, TASK_PATH } from "../campaign-tables.ts";
import { facsimileScore } from "../commands/pre-task.ts";
import { editPagesFrom, toPageModels } from "../zones/edit-pages.ts";
import { resort } from "../zones/measures.ts";
import type { ForgeClient, OpenedChangeRequest } from "../forge/types.ts";
import { fakeForge, type ForgeOverrides } from "./fake-forge.ts";
import { LIED_HEAD, liedModel, scoreOf } from "./score-fixture.ts";
import {
  commentCsv,
  historyCsv,
  lockCsv,
  stateCsv,
  stateCsv2,
  taskCsv,
} from "./tables-fixture.ts";

// A coordinator verdict comment as the coordinator posts it: with the contract
// line at its end.
const bot = (text: string): string => `${text}\n\n${contractMarker()}`;

function context(forge: ForgeClient): CommandContext {
  // viewer is the acting user's numeric id (written to the tables); viewerLogin
  // is their login (human-readable PR prose only).
  return {
    forge,
    repoId: 555,
    owner: "campaign-owner",
    repo: "campaign",
    viewer: "9001",
    viewerLogin: "volunteer",
    meiFriendUrl: "https://mei-friend.example",
    progress: () => {},
  };
}

async function withImmediateTimeouts<T>(run: () => Promise<T>): Promise<T> {
  const original = globalThis.setTimeout;
  globalThis.setTimeout = ((callback: (...args: unknown[]) => void) => {
    queueMicrotask(callback);
    return 0;
  }) as typeof setTimeout;
  try {
    return await run();
  } finally {
    globalThis.setTimeout = original;
  }
}

// The first two tasks of a piece.
const PRE_TASKS = taskCsv(
  "P0001,,sources/score.mei,measure-zones",
  "P0002,,sources/score.mei,segmentation,,,P0001",
);
const FORK = { owner: "volunteer", repo: "campaign" };
const notWatched = async () => ({ subscribed: false, ignored: true });
/** The campaign's head, read by a volunteer without push access. */
const repoHead =
  ({ canPush = false } = {}) =>
  async () => ({ sha: "head1", treeSha: "tree1", branch: "main", canPush });
const newPr = (number: number, headSha = "") => ({
  number,
  html_url: `https://example.test/pr/${number}`,
  headSha,
});
/** A pull request from `branch` of the volunteer's fork. */
const forkPr = (number: number, branch: string): OpenedChangeRequest => ({
  ...newPr(number),
  head: { ...FORK, branch },
});
/** Reads `files` of the campaign, and nothing from a kept-work branch. */
const withoutKeptWork =
  (files: Record<string, string>): ForgeClient["getRepoFile"] =>
  async (_owner, _repo, path, ref) =>
    ref?.startsWith("wip-") ? null : (files[path] ?? null);
/** A closed pull request with the coordinator's verdict. */
const decided = (verdict: string) => ({
  getPullRequestState: async () => "closed" as const,
  getLastIssueComment: async () => bot(verdict),
});
const finishedRun = (
  id: number,
  conclusion: string,
  created_at = new Date().toISOString(),
) => ({
  id,
  status: "completed",
  conclusion,
  created_at,
  html_url: `https://example.test/run/${id}`,
});
/** The comment that marks a pull request's one restart (commands/restart.ts). */
const restartMark = (created_at: string) => ({
  id: 1,
  body: "Restarted.\n\n<!-- lets-encode-restart -->",
  created_at,
});
const claimP0001 = (forge: ForgeClient) =>
  withImmediateTimeouts(() =>
    invoke(setupCommands.claimTask, { task_id: "P0001" }, context(forge)),
  );
const openEditor = (task_id: string, forge: ForgeClient) =>
  withImmediateTimeouts(() =>
    invoke(
      commands.openEditor,
      { task_id, campaign: "my-campaign", base: "https://le.test" },
      context(forge),
    ),
  );

// What an encoding submission reads before opening its PR: the task table for
// the fragment path, and the fragment itself from the encode branch.
const encodingFiles: Record<string, string> = {
  "tracking/task.csv": taskCsv("T0001,,sources/score.mei,segment-mdiv-1"),
  "sources/score.mei":
    '<mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.1"><music><body><mdiv xml:id="mdiv-1"><score><scoreDef xml:id="d-1"/><section xml:id="s-1"><measure xml:id="m-1"/></section></score></mdiv></body></music></mei>',
};
/** The viewer's claim on T0001, granted at `at`. */
const claimed = (at = "2026-01-01T00:00:00Z", task = "T0001") =>
  `${task},,9001,${at},encoding,2999-01-01T00:00:00Z`;
// Take the schema download away, so the browser-side pre-check reports itself
// unavailable and the submission proceeds to the automation's check.
function offline(t: TestContext): void {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("offline");
  });
}

// Capture the background settlement of an optimistic PR command: the promise
// resolves when the command's verdict lands in the sink.
function captureVerdict(): Promise<{ state: string; message: string }> {
  return new Promise((resolve) => {
    setVerdictSink({
      begin: () => "test",
      attachPr: () => {},
      settle: (_id, state, message) => resolve({ state, message }),
      recorded: () => {},
    });
  });
}

// The forge a claim on P0001 reads and writes: an empty lock table and a PR
// opened from the volunteer's fork with the given number. `pr` fields are
// merged into the opened PR.
function claimForge(
  number: number,
  { pr, ...overrides }: ForgeOverrides & { pr?: Partial<OpenedChangeRequest> },
): ForgeClient {
  return fakeForge({
    getRepoSubscription: notWatched,
    getRepoHead: repoHead(),
    getRepoFile: async () => lockCsv(),
    deleteBranch: async () => {},
    openChangePr: async () => ({
      ...forkPr(number, "claim-P0001-abcd"),
      ...pr,
    }),
    getPullRequestHead: async () => pr?.headSha ?? "",
    ...overrides,
  });
}

// The forge with history.csv recording the coordinator's acceptance of pull
// request `pr`, which is how a processed PR's decision is read.
function withDecision(
  forge: ForgeClient,
  pr: number,
  ...earlier: string[]
): ForgeClient {
  const history = historyCsv(
    ...earlier,
    `2026-01-01T00:00:00Z,T0001,,9001,claim_encoding,accepted,,,,,${pr}`,
  );
  return new Proxy(forge, {
    get(target, property) {
      if (property !== "getRepoFile")
        return target[property as keyof ForgeClient];
      return (owner: string, repo: string, path: string, ref?: string) =>
        path === HISTORY_PATH
          ? Promise.resolve(history)
          : target.getRepoFile(owner, repo, path, ref);
    },
  });
}

// Submit T0001 as a volunteer encoding from a fork, with the schema download
// unavailable, and wait for the background settlement of its PR; `decided`
// is the PR the coordinator accepts.
function runEncoding(
  t: TestContext,
  overrides: ForgeOverrides,
  decided?: number,
) {
  offline(t);
  let ended = false;
  const forge = fakeForge({
    getRepoSubscription: notWatched,
    getRepoHead: async () => ({
      branch: "main",
      sha: "base-sha",
      treeSha: "base-sha-tree",
      canPush: false,
    }),
    ensureFork: async () => FORK,
    getPullRequestHeadRepo: async () => FORK,
    getBranchHead: async () => "work1",
    // The claim, on the task branch as in the campaign, until the submission
    // is accepted.
    getRepoFile: async (_owner, _repo, path, ref) =>
      path === "tracking/lock.csv"
        ? lockCsv(...(ended && ref !== "work1" ? [] : [claimed()]))
        : (encodingFiles[path] ?? null),
    ...overrides,
    ...(overrides.getPullRequestState && {
      getPullRequestState: async (...of) => {
        const state = await overrides.getPullRequestState!(...of);
        ended = state === "closed" && decided !== undefined;
        return state;
      },
    }),
  });
  const settled = captureVerdict();
  return withImmediateTimeouts(async () => {
    const result = await invoke(
      commands.submitEncoding,
      { task_id: "T0001" },
      context(decided ? withDecision(forge, decided) : forge),
    );
    return { result, verdict: await settled };
  });
}

test("a submission that cannot be made says what was wrong and what to do", async (t) => {
  const score = encodingFiles["sources/score.mei"].replace(
    'xml:id="m-1"',
    'xml:id="m-1" n="1"',
  );
  const settledWith = async (fork: string | null) => {
    const { result, verdict } = await runEncoding(t, {
      getRepoFile: async (owner, _repo, path) =>
        path === "tracking/lock.csv"
          ? lockCsv(claimed())
          : path !== "sources/score.mei"
            ? (encodingFiles[path] ?? null)
            : owner === "volunteer"
              ? fork
              : score,
    });
    assert.deepEqual(result, { ok: true, background: true });
    assert.equal(verdict.state, "rejected");
    return verdict.message;
  };
  assert.equal(
    await settledWith(null),
    "The score edited in mei-friend was not found. Open the task in mei-friend and complete it again.",
  );
  const refused = await settledWith(score.replace('n="1"', 'n="7"'));
  assert.match(refused, /^The number of measure 1 in Movement 1 was changed\./);
  assert.match(
    refused,
    /Correct this in mei-friend and complete the task again\.$/,
  );
  assert.doesNotMatch(refused, /sources\//);
});

test("a verdict from a coordinator on another contract is reported as an error, not as its verdict", async () => {
  for (const comment of [
    "✅ Claim accepted.",
    "✅ Claim accepted.\n\n<!-- lets-encode-contract: 999 -->",
  ]) {
    const forge = claimForge(31, {
      getPullRequestState: async () => "closed",
      getLastIssueComment: async () => comment,
    });

    const result = await claimP0001(withDecision(forge, 31));

    assert.equal(result.ok, undefined);
    assert.match(result.error ?? "", /result of submission #31 cannot be read/);
  }
});

// Submit P0001's measure correction twice: first with no pull request open,
// then while the first one is open, its head branch holding the first
// submission's files with `change` applied. Returns the second submission's
// verdict and how many pull requests it opened.
async function repeatZones(
  t: TestContext,
  change: (held: Record<string, string>) => void,
) {
  offline(t);
  const score = buildFacsimileMei({ ...liedModel(1), headXml: LIED_HEAD });
  const files: Record<string, string> = {
    [TASK_PATH]: PRE_TASKS,
    "sources/score.mei": score,
  };
  const held: Record<string, string> = {};
  let open = false;
  let opened = 0;
  const forge = fakeForge({
    getRepoSubscription: notWatched,
    getRepoAccess: async () => ({ isPrivate: false, canPush: false }),
    getRepoFile: async (_owner, _repo, path, ref) =>
      (ref === "zones-P0001-abcd" ? held[path] : files[path]) ?? null,
    findOpenChangeRequest: async (_owner, _repo, userId, branchPrefix) =>
      open && userId === "9001" && branchPrefix === "zones-P0001-"
        ? forkPr(41, "zones-P0001-abcd")
        : null,
    openChangePr: async (_owner, _repo, opts) => {
      opened++;
      for (const file of opts.files) held[file.path] = file.content!;
      return forkPr(41, "zones-P0001-abcd");
    },
    ...decided("✅ Submission accepted."),
    getRepoHead: repoHead(),
    getPullRequestHeadRepo: async () => FORK,
    deleteBranch: async () => {},
  });
  const submit = () => {
    const verdict = captureVerdict();
    return withImmediateTimeouts(async () => {
      await invoke(
        setupCommands.submitZones,
        { task_id: "P0001", pages: parseFacsimileMei(score).pages },
        context(withDecision(forge, 41)),
      );
      return verdict;
    });
  };
  await submit();
  open = true;
  opened = 0;
  change(held);
  return { verdict: await submit(), opened };
}

test("a corrected score keeps the ids of its measures, and a new box takes none the campaign's score has", async () => {
  const score = scoreOf(liedModel(3));
  // In the editor: the last measure removed, a box drawn in front of the first.
  const pages = editPagesFrom({
    model: parseFacsimileMei(score),
    regions: [],
    imageUrls: [""],
  });
  pages[0].zones.pop();
  pages[0].zones.push({
    box: { ulx: -50, uly: 10, lrx: -5, lry: 90 },
    override: null,
    label: "",
    sb: false,
    sbOverride: null,
    pickup: false,
  });
  resort(pages, 0);
  const { content } = facsimileScore(score, toPageModels(pages, false), false);
  assert.deepEqual(
    parseFacsimileMei(content).pages[0].zones.map(({ id, zoneId, label }) => [
      id,
      zoneId,
      label,
    ]),
    [
      ["measure-4", "zone-1-4", "1"],
      ["measure-1", "zone-1-1", "2"],
      ["measure-2", "zone-1-2", "3"],
    ],
  );
});

test("a repeat measure correction with the same content follows the viewer's open pull request", async (t) => {
  const { verdict, opened } = await repeatZones(t, () => {});

  assert.equal(opened, 0);
  assert.equal(verdict.state, "accepted", verdict.message);
});

test("a repeat measure correction with other content fails while the viewer's pull request is open", async (t) => {
  const { verdict, opened } = await repeatZones(t, (held) => {
    held["sources/score.mei"] += "<!-- other device -->";
  });

  assert.equal(opened, 0);
  assert.equal(verdict.state, "rejected");
  assert.match(
    verdict.message,
    /Submission #41 of P0001 is still open with other content\. Wait until it is decided, then submit again\./,
  );
});

test("a layout correction submits the detection saved in an earlier session, looked up once", async (t) => {
  offline(t);
  const score = buildFacsimileMei({ ...liedModel(1), headXml: LIED_HEAD });
  const files: Record<string, string> = {
    [TASK_PATH]: PRE_TASKS,
    "sources/score.mei": score,
    "sources/layout.json": "{}",
    "tracking/lock.csv": lockCsv(claimed(undefined, "P0001")),
  };
  const saved = `{ "pages": [] }`;
  const branch: Record<string, string> = {
    "sources/score.mei": score,
    "sources/layout.json": saved,
    "tracking/lock.csv": files["tracking/lock.csv"],
  };
  let lookups = 0;
  const submitted = new Promise<string[][]>((resolve) => {
    const forge = fakeForge({
      getRepoSubscription: notWatched,
      getRepoHead: repoHead({ canPush: true }),
      getRepoAccess: async () => ({ isPrivate: false, canPush: true }),
      getBranchHead: async () => (lookups++, "work1"),
      getRepoFile: async (_owner, _repo, path, ref) =>
        (ref === "work1" || ref === "encode-P0001" ? branch : files)[path] ??
        null,
      findOpenChangeRequest: async () => null,
      openChangePr: async (_owner, _repo, opts) => {
        resolve(opts.files.map((file) => [file.path, file.content!]));
        throw new Error("not opened");
      },
    });
    void invoke(
      setupCommands.submitOmrLayout,
      { task_id: "P0001", pages: parseFacsimileMei(score).pages },
      context(forge),
    );
  });
  const sent = Object.fromEntries(await submitted);
  assert.deepEqual(Object.keys(sent), [
    "sources/score.mei",
    "sources/layout-corrected.json",
    "sources/layout.json",
  ]);
  assert.equal(sent["sources/layout.json"], saved);
  assert.equal(lookups, 1);
});

test("readTables decodes generated quoted config values", async () => {
  const files: Record<string, string> = {
    "tracking/task.csv": taskCsv("T0001,,sources/score.mei,segment-mdiv-1"),
    "tracking/state.csv": stateCsv2("T0001,,encoding_required"),
    "tracking/lock.csv": lockCsv(),
    "tracking/history.csv": historyCsv(),
    "config.yaml":
      'campaign:\n  title: "A \\"quoted\\" \\\\ title\\nsecond line"\n  license: "CC-BY-4.0"\nvalidation:\n  pass_threshold: 2\n',
  };
  const forge = fakeForge({
    getRepoFile: withoutKeptWork(files),
    getRepoAccess: async () => ({ isPrivate: true, canPush: false }),
  });

  const result = await invoke(commands.readTables, {}, context(forge));

  assert.equal(result.title, 'A "quoted" \\ title\nsecond line');
  assert.equal(result.license, "CC-BY-4.0");
  assert.equal(result.passThreshold, 2);
  assert.equal(result.isPrivate, true);
});

test("readTables without a batch read reads every table at the head it reports", async () => {
  const refs = new Set<string | undefined>();
  const forge = fakeForge({
    getRepoHead: async () => ({
      sha: "head7",
      treeSha: "tree7",
      branch: "main",
      canPush: false,
    }),
    getRepoFile: async (_owner, _repo, path, ref) => {
      refs.add(ref);
      return path === "tracking/lock.csv" ? lockCsv() : null;
    },
    getRepoAccess: async () => ({ isPrivate: false, canPush: false }),
  });

  const result = await invoke(commands.readTables, {}, context(forge));

  assert.equal(result.headSha, "head7");
  assert.deepEqual([...refs], ["head7"]);
});

test("a campaign of an earlier version is refused in one sentence", async () => {
  const files: Record<string, string> = {
    ...editorFiles(),
    "tracking/task.csv": taskCsv("T0001,,sources/score.mei,surface-1"),
  };
  const forge = fakeForge({
    getRepoFile: async (_owner, _repo, path) => files[path] ?? null,
    getRepoAccess: async () => ({ isPrivate: false, canPush: false }),
  });
  const refusal = /^Error: This campaign was created with an earlier version/;
  await assert.rejects(
    () => invoke(commands.readTables, {}, context(forge)),
    refusal,
  );
  await assert.rejects(
    () =>
      invoke(setupCommands.readFacsimile, { task_id: "T0001" }, context(forge)),
    refusal,
  );
  const opened = await invoke(
    commands.openEditor,
    { task_id: "T0001", campaign: "my-campaign", base: "https://le.test" },
    context(forge),
  );
  assert.equal(opened.error, OLD_CAMPAIGN);
});

test("table reads started together share one batch read", async () => {
  const files: Record<string, string> = {
    "tracking/task.csv": taskCsv("T0001,,sources/score.mei,segment-mdiv-1"),
    "tracking/state.csv": stateCsv("T0001,,encoding_required"),
    "tracking/lock.csv": lockCsv(),
  };
  let batches = 0;
  const forge = fakeForge({
    getRepoFilesBatch: async (_repos, paths) => {
      batches++;
      return [
        {
          headSha: "head1",
          treeSha: "tree1",
          branch: "main",
          isPrivate: false,
          canPush: true,
          files: Object.fromEntries(paths.map((p) => [p, files[p] ?? null])),
        },
      ];
    },
    getUserLogin: async () => null,
  });

  const ctx = { ...context(forge), repo: "shared" };
  const [first, second] = await Promise.all([
    invoke(commands.readTables, {}, ctx),
    invoke(commands.readTables, {}, ctx),
  ]);

  assert.equal(batches, 1);
  assert.equal(first.headSha, "head1");
  assert.equal(first.canPush, true);
  assert.deepEqual(second.taskDefs, first.taskDefs);
  await invoke(commands.readTables, {}, ctx);
  assert.equal(batches, 2);
});

test("submitValidation rejects an invalid verdict before opening a PR", async () => {
  const result = await invoke(
    commands.submitValidation,
    { task_id: "T0001", subtask_id: "S0001", verdict: "passing" },
    context(fakeForge({})),
  );

  assert.equal(result.error, "Invalid review verdict: passing.");
});

test("a headless claim carries its envelope and cleans its fork branch after acceptance", async () => {
  let openedBody = "";
  const deleted: string[][] = [];
  const forge = claimForge(12, {
    openChangePr: async (_owner, _repo, options) => {
      openedBody = options.body;
      return forkPr(12, "claim-P0001-abcd");
    },
    ...decided("✅ Claim accepted."),
    deleteBranch: async (owner, repo, branch) => {
      deleted.push([owner, repo, branch]);
    },
  });

  const result = await claimP0001(withDecision(forge, 12));
  const envelope = envelopeFromPrBody(openedBody);

  assert.equal(result.ok, true);
  assert.equal(envelope?.command, "campaign.claimTask");
  assert.equal(envelope?.user_id, "9001");
  assert.deepEqual(envelope?.input, { task_id: "P0001" });
  assert.deepEqual(deleted, [["volunteer", "campaign", "claim-P0001-abcd"]]);
});

test("a failed automation run surfaces as an error while the PR stays open", async () => {
  let polls = 0;
  const forge = claimForge(21, {
    pr: { headSha: "abc123" },
    // Open while the run fails; closed by the scheduled run later on.
    getPullRequestState: async () => (polls++ < 1 ? "open" : "closed"),
    listWorkflowRuns: async (_owner, _repo, _workflow, filter) => {
      assert.equal(filter?.headSha, "abc123");
      return [finishedRun(7, "failure")];
    },
    // The one restart was made for an earlier run.
    listCommentsBy: async () => [restartMark("2026-01-01T00:00:00Z")],
    getLastIssueComment: async () =>
      polls > 1 ? bot("❌ Claim rejected.") : null,
  });

  const followed = captureVerdict();

  const result = await claimP0001(forge);

  assert.match(result.error ?? "", /^Submission #21 could not be processed/);
  assert.match(result.error ?? "", /example\.test\/run\/7/);
  // The PR stays open after the failed run and is followed until it closes.
  assert.match(result.error ?? "", /tried again automatically/);
  assert.equal((await withImmediateTimeouts(() => followed)).state, "rejected");
});

test("one failed read of the run does not end the watching", async () => {
  let polls = 0;
  let reads = 0;
  const forge = claimForge(24, {
    pr: { headSha: "abc125" },
    getPullRequestState: async () => (polls++ < 2 ? "open" : "closed"),
    listWorkflowRuns: async () => {
      if (reads++ === 0) throw new Error("502");
      return [finishedRun(9, "failure")];
    },
  });
  const followed = captureVerdict();

  const result = await claimP0001(forge);

  assert.match(result.error ?? "", /^Submission #24 could not be processed/);
  await withImmediateTimeouts(() => followed);
});

test("a run from before the PR was opened is not taken for its own", async () => {
  let polls = 0;
  const forge = claimForge(25, {
    pr: { headSha: "abc126" },
    getPullRequestState: async () => (polls++ < 2 ? "open" : "closed"),
    getLastIssueComment: async () => bot("✅ Claim accepted."),
    // An earlier pull request's failed run for the same commit.
    listWorkflowRuns: async () => [
      finishedRun(
        10,
        "failure",
        new Date(Date.now() - 3_600_000).toISOString(),
      ),
    ],
  });

  const result = await claimP0001(withDecision(forge, 25));

  assert.equal(result.error, undefined);
  assert.equal(result.ok, true);
});

test("the run is looked for from the PR's creation on GitHub, not the browser's time", async () => {
  let polls = 0;
  const minutesAgo = (n: number) =>
    new Date(Date.now() - n * 60_000).toISOString();
  const forge = claimForge(28, {
    // A follow resumed long after the PR was opened, or a browser clock ahead.
    pr: { headSha: "abc127", createdAt: minutesAgo(10) },
    getPullRequestState: async () => (polls++ < 2 ? "open" : "closed"),
    listWorkflowRuns: async () => [finishedRun(13, "failure", minutesAgo(9))],
  });
  const followed = captureVerdict();

  const result = await claimP0001(forge);

  assert.match(result.error ?? "", /example\.test\/run\/13/);
  await withImmediateTimeouts(() => followed);
});

test("a cancelled run is followed by the run for the PR's new head", async () => {
  let polls = 0;
  const forge = claimForge(26, {
    pr: { headSha: "old-head" },
    getPullRequestState: async () => (polls++ < 3 ? "open" : "closed"),
    getPullRequestHead: async () => "new-head",
    listWorkflowRuns: async (_owner, _repo, _workflow, filter) => [
      filter?.headSha === "new-head"
        ? finishedRun(12, "failure")
        : finishedRun(11, "cancelled"),
    ],
  });
  const followed = captureVerdict();

  const result = await claimP0001(forge);

  assert.match(result.error ?? "", /example\.test\/run\/12/);
  await withImmediateTimeouts(() => followed);
});

test("a decided PR stands when its comment cannot be read", async () => {
  const forge = claimForge(27, {
    getPullRequestState: async () => "closed",
    getLastIssueComment: async () => {
      throw new Error("502");
    },
  });

  const result = await claimP0001(withDecision(forge, 27));

  assert.equal(result.ok, true);
  assert.equal(result.error, undefined);
});

test("a decision recorded before its run failed stands", async () => {
  const forge = claimForge(23, {
    pr: { headSha: "abc124" },
    getPullRequestState: async () => "open",
    listWorkflowRuns: async () => [finishedRun(8, "failure")],
  });

  const result = await claimP0001(withDecision(forge, 23));

  assert.equal(result.ok, true);
  assert.equal(result.error, undefined);
});

test("a skipped automation run is explained and its PR closed by the console", async () => {
  let closed = 0;
  const forge = claimForge(22, {
    pr: { headSha: "def456" },
    getPullRequestState: async () => "open",
    listWorkflowRuns: async () => [finishedRun(8, "skipped")],
    closePullRequest: async (_owner, _repo, number, comment) => {
      assert.equal(number, 22);
      // The closed PR says why on GitHub too, as the app's, not a verdict.
      assert.match(comment ?? "", /^Not processed: .*within its file limit/);
      closed++;
    },
  });

  const result = await claimP0001(forge);

  assert.match(
    result.error ?? "",
    /^Submission #22 was closed without being processed/,
  );
  assert.equal(closed, 1);
});

test("an accepted PR whose record is read late counts as accepted", async () => {
  let historyReads = 0;
  const refs: (string | undefined)[] = [];
  const forge = claimForge(29, {
    ...decided("✅ Claim accepted."),
  });
  const recorded = withDecision(forge, 29);
  const lagging = new Proxy(recorded, {
    get(target, property) {
      if (property !== "getRepoFile")
        return target[property as keyof ForgeClient];
      return (owner: string, repo: string, path: string, ref?: string) => {
        if (path !== HISTORY_PATH)
          return target.getRepoFile(owner, repo, path, ref);
        refs.push(ref);
        // The first two reads do not show the row yet.
        return historyReads++ < 2
          ? Promise.resolve(historyCsv())
          : target.getRepoFile(owner, repo, path, ref);
      };
    },
  });

  const result = await claimP0001(lagging);

  assert.equal(result.error, undefined);
  assert.equal(result.ok, true);
  assert.equal(result.outcome, undefined);
  // History is read at the head, not at the default branch.
  assert.ok(refs.every((ref) => ref === "head1"));
});

test("tables read after a decision hold it, also where the batch read lags behind", async () => {
  const files: Record<string, string> = {
    "tracking/task.csv": taskCsv("P0001,,sources/score.mei,segmentation"),
    "tracking/state.csv": stateCsv("P0001,,encoding_required"),
    "tracking/lock.csv": lockCsv(),
    [HISTORY_PATH]: historyCsv(),
  };
  const forge = withDecision(
    claimForge(47, {
      ...decided("✅ Claim accepted."),
      getRepoFile: async (_owner, _repo, path) => files[path] ?? null,
      getRepoAccess: async () => ({ isPrivate: false, canPush: true }),
      getUserLogin: async () => null,
      getRepoFilesBatch: async (_repos, paths) => [
        {
          headSha: "before",
          treeSha: "tree0",
          branch: "main",
          isPrivate: false,
          canPush: true,
          files: Object.fromEntries(paths.map((p) => [p, files[p] ?? null])),
        },
      ],
    }),
    47,
  );
  const ctx = { ...context(forge), repo: "lagging" };
  const before = await invoke(commands.readTables, {}, ctx);
  assert.equal(before.headSha, "before");

  await withImmediateTimeouts(() =>
    invoke(setupCommands.claimTask, { task_id: "P0001" }, ctx),
  );
  const after = await invoke(commands.readTables, {}, ctx);
  assert.equal(after.headSha, "head1");
  assert.deepEqual(
    after.history.map((row) => row.pr),
    ["47"],
  );
});

test("an accepted PR without a readable record is still being processed, not rejected", async () => {
  const forge = claimForge(30, {
    ...decided("✅ Claim accepted."),
  });
  const followed = captureVerdict();

  const result = await claimP0001(forge);

  assert.equal(result.error, undefined);
  assert.equal(result.outcome, "pending");
  assert.equal((await withImmediateTimeouts(() => followed)).state, "timeout");
});

test("a closed PR without a recorded decision fails closed", async () => {
  const forge = claimForge(13, {
    pr: {
      head: {
        owner: "campaign-owner",
        repo: "campaign",
        branch: "claim-P0001-abcd",
      },
    },
    getPullRequestState: async () => "closed",
    getLastIssueComment: async () => null,
    listCommentsBy: async () => [],
  });

  const result = await claimP0001(forge);

  assert.equal(result.error, "Submission #13 was rejected.");
  assert.equal(result.outcome, undefined);
});

test("a volunteer encoding submission cleans the encode branch in their fork", async (t) => {
  let pullHead = "";
  let deleted: string[] = [];
  const { result, verdict } = await runEncoding(
    t,
    {
      createPullRequest: async (_owner, _repo, options) => {
        pullHead = options.head;
        return newPr(14);
      },
      ...decided("✅ Submission accepted (encoding)."),
      deleteBranch: async (owner, repo, branch) => {
        deleted = [owner, repo, branch];
      },
    },
    14,
  );

  assert.equal(result.ok, true);
  assert.equal(pullHead, "volunteer:encode-T0001");
  assert.equal(verdict.state, "accepted");
  assert.deepEqual(deleted, ["volunteer", "campaign", "encode-T0001"]);
});

test("an encoding submission comes from the repo the claim came from, whatever the push access now", async (t) => {
  let pullHead = "";
  const { result } = await runEncoding(
    t,
    {
      // Made a collaborator after claiming from the fork.
      getRepoHead: async () => ({
        branch: "main",
        sha: "base-sha",
        treeSha: "base-sha-tree",
        canPush: true,
      }),
      createPullRequest: async (_owner, _repo, options) => {
        pullHead = options.head;
        return newPr(15);
      },
      ...decided("✅ Submission accepted (encoding)."),
      deleteBranch: async () => {},
    },
    15,
  );

  assert.equal(result.ok, true);
  assert.equal(pullHead, "volunteer:encode-T0001");
});

test("a poll failure settles a background submission as timeout, not rejection", async (t) => {
  const { result, verdict } = await runEncoding(t, {
    createPullRequest: async () => newPr(16),
    getPullRequestState: async () => {
      throw new Error("network down");
    },
  });

  assert.equal(result.ok, true);
  assert.equal(verdict.state, "timeout");
  assert.match(verdict.message, /still being processed/);
});

test("a poll failure leaves a claim as still-processing, not rejected", async () => {
  const forge = claimForge(17, {
    getPullRequestState: async () => {
      throw new Error("network down");
    },
  });
  const followed = captureVerdict();

  const result = await claimP0001(forge);

  assert.equal(result.error, undefined);
  assert.equal(result.ok, true);
  assert.equal(result.outcome, "pending");
  assert.match(result.message ?? "", /still being processed/);
  // The claim is followed on in the background, which fails the same way.
  assert.equal((await withImmediateTimeouts(() => followed)).state, "timeout");
});

test("a claim still pending is followed until it is decided", async () => {
  let polls = 0;
  const forge = claimForge(18, {
    getPullRequestState: async () => {
      if (polls++ < 3) throw new Error("network down");
      return "closed";
    },
    getLastIssueComment: async () => bot("✅ Claim accepted."),
  });
  const verdict = captureVerdict();

  const result = await withImmediateTimeouts(() =>
    invoke(
      setupCommands.claimTask,
      { task_id: "T0001" },
      context(withDecision(forge, 18)),
    ),
  );

  assert.equal(result.outcome, "pending");
  assert.equal((await verdict).state, "accepted");
});

// A follow that ends after the viewer's laptop slept: what it deletes, with the
// viewer's claim `now` and the task branch made under `branch`.
async function lateFollow(
  kind: "claim" | "release" | "encode",
  now: string[],
  branch: string,
) {
  const deleted: string[] = [];
  const forge = claimForge(20, {
    getRepoFile: async (_owner, _repo, path, ref) =>
      path === "tracking/lock.csv"
        ? lockCsv(...(ref === "work1" ? [branch] : now))
        : null,
    ...decided("✅ Accepted."),
    ensureFork: async () => FORK,
    getPullRequestHeadRepo: async () => FORK,
    getBranchHead: async () => "work1",
    deleteBranch: async (_owner, _repo, name) => {
      deleted.push(name);
    },
  });
  const verdict = captureVerdict();
  await withImmediateTimeouts(async () => {
    resumeFollowing(
      context(withDecision(forge, 20)),
      "T0001",
      { kind, task: "T0001" },
      "entry-1",
      {
        number: 20,
        html_url: "https://example.test/pr/20",
        taskBranch: "T0001",
      },
      Date.now(),
    );
    assert.equal((await verdict).state, "accepted");
  });
  return deleted;
}

test("a late clean-up keeps the work of the claim held now and deletes that of an earlier one", async () => {
  const [earlier, later] = ["2026-01-01T00:00:00Z", "2026-01-03T00:00:00Z"].map(
    (at) => claimed(at),
  );
  for (const kind of ["claim", "release", "encode"] as const) {
    assert.deepEqual(await lateFollow(kind, [later], later), [], kind);
    assert.deepEqual(await lateFollow(kind, [later], earlier), [
      "encode-T0001",
    ]);
    assert.deepEqual(await lateFollow(kind, [], earlier), ["encode-T0001"]);
    // Collaborators share the branch in the campaign repository.
    const others = earlier.replace("9001", "4242");
    assert.deepEqual(await lateFollow(kind, [others], others), [], kind);
  }
});

test("a clean-up that slept after reading the claims keeps the branch made since", async () => {
  const later = claimed("2026-01-03T00:00:00Z");
  let heads = 0;
  const deleted: string[] = [];
  const forge = claimForge(20, {
    // Claimed again, with a new branch, between the first two reads.
    getRepoFile: async (_owner, _repo, path) =>
      path === "tracking/lock.csv"
        ? lockCsv(...(heads === 0 ? [] : [later]))
        : null,
    ...decided("✅ Accepted."),
    ensureFork: async () => FORK,
    getPullRequestHeadRepo: async () => FORK,
    getBranchHead: async () => (heads++, "work2"),
    deleteBranch: async (_owner, _repo, name) => {
      deleted.push(name);
    },
  });
  const verdict = captureVerdict();
  await withImmediateTimeouts(async () => {
    resumeFollowing(
      context(withDecision(forge, 20)),
      "T0001",
      { kind: "release", task: "T0001" },
      "entry-1",
      {
        number: 20,
        html_url: "https://example.test/pr/20",
        taskBranch: "T0001",
      },
      Date.now(),
    );
    assert.equal((await verdict).state, "accepted");
  });
  assert.deepEqual(deleted, []);
});

test("a page loaded under an earlier claim neither saves nor submits under a later one", async (t) => {
  offline(t);
  const score = scoreOf(liedModel(1));
  const files: Record<string, string> = {
    [TASK_PATH]: PRE_TASKS,
    "sources/score.mei": score,
    "tracking/lock.csv": lockCsv(claimed("2026-01-03T00:00:00Z", "P0001")),
  };
  const wrote: string[] = [];
  const forge = fakeForge({
    getRepoSubscription: notWatched,
    getRepoHead: repoHead({ canPush: true }),
    getRepoAccess: async () => ({ isPrivate: false, canPush: true }),
    getRepoFile: async (_owner, _repo, path) => files[path] ?? null,
    getBranchHead: async () => null,
    commitFiles: async () => (wrote.push("draft"), "c1"),
    findOpenChangeRequest: async () => null,
    openChangePr: async () => {
      wrote.push("submission");
      return forkPr(23, "zones-P0001-x");
    },
  });
  const ctx = { ...context(forge), claim: "2026-01-01T00:00:00Z" };
  const draft = await invoke(
    setupCommands.saveDraft,
    { task_id: "P0001", pages: [], base: null },
    ctx,
  );
  assert.match(draft.error ?? "", /opened under an earlier claim/);
  assert.equal(draft.refused, true);
  const submitted = await invoke(
    setupCommands.submitZones,
    { task_id: "P0001", pages: parseFacsimileMei(score).pages },
    ctx,
  );
  assert.match(submitted.error ?? "", /opened under an earlier claim/);
  assert.deepEqual(wrote, []);
});

test("a verdict on another contract settles as a rejection, not as a failed run", async () => {
  const forge = claimForge(22, {
    getPullRequestState: async () => "closed",
    getLastIssueComment: async () =>
      "✅ Claim accepted.\n\n<!-- lets-encode-contract: 999 -->",
  });
  const settles: { state: string; message: string; runFailed?: boolean }[] = [];
  const settled = new Promise<void>((resolve) =>
    setVerdictSink({
      begin: () => "follow",
      attachPr: () => {},
      settle: (_id, state, message, runFailed) => {
        settles.push({ state, message, runFailed });
        resolve();
      },
      recorded: () => {},
    }),
  );

  await withImmediateTimeouts(async () => {
    resumeFollowing(
      context(withDecision(forge, 22)),
      "Encoding claim of T0001",
      { kind: "claim", task: "T0001" },
      "entry-1",
      { number: 22, html_url: "https://example.test/pr/22" },
      Date.now(),
    );
    await settled;
  });

  assert.equal(settles.length, 1);
  assert.equal(settles[0].state, "rejected");
  assert.ok(!settles[0].runFailed);
  assert.match(settles[0].message, /result of submission #22 cannot be read/);
});

test("a submission still open past the follow's first wait is followed until it is decided", async () => {
  let polls = 0;
  const forge = claimForge(21, {
    // Open for a while after the first wait has run out; the decision is
    // recorded when it closes.
    getPullRequestState: async () => (polls++ < 5 ? "open" : "closed"),
    getLastIssueComment: async () => bot("✅ Claim accepted."),
    getRepoFile: async (_owner, _repo, path) =>
      path !== HISTORY_PATH
        ? lockCsv()
        : polls > 5
          ? historyCsv(
              "2026-01-01T00:00:00Z,T0001,,9001,claim_encoding,accepted,,,,,21",
            )
          : historyCsv(),
  });
  const verdict = captureVerdict();

  await withImmediateTimeouts(async () => {
    resumeFollowing(
      context(forge),
      "Encoding claim of T0001",
      { kind: "claim", task: "T0001" },
      "entry-1",
      { number: 21, html_url: "https://example.test/pr/21" },
      Date.now() - 2 * 60 * 60_000,
    );
    assert.equal((await verdict).state, "accepted");
  });
  assert.ok(polls > 5);
});

test("resolving a comment flips its replies in the PR payload too", async () => {
  const comments = commentCsv(
    "c1,T0001,,comment,,,,9001,t1,,,Answered?",
    "c2,T0001,,reply,,,,7,t2,,c1,Yes",
    "c3,T0001,,comment,,,,9001,t3,,,Other thread",
  );
  let serialized = "";
  const forge = fakeForge({
    getRepoSubscription: notWatched,
    getRepoHead: repoHead(),
    getRepoFile: async () => comments,
    openChangePr: async (_owner, _repo, options) => {
      serialized = options.files[0].content ?? "";
      return {
        ...newPr(18),
        head: {
          owner: "campaign-owner",
          repo: "campaign",
          branch: "resolve-c1-abcd",
        },
      };
    },
    ...decided("✅ Comment resolved."),
  });

  const settled = captureVerdict();
  const { result } = await withImmediateTimeouts(async () => {
    const result = await invoke(
      commands.resolveComment,
      { comment_id: "c1" },
      context(forge),
    );
    return { result, verdict: await settled };
  });

  assert.equal(result.ok, true);
  assert.match(serialized, /c1,T0001,,comment,,,,9001,t1,true,,Answered\?/);
  assert.match(serialized, /c2,T0001,,reply,,,,7,t2,true,c1,Yes/);
  assert.match(serialized, /c3,T0001,,comment,,,,9001,t3,,,Other thread/);
});

test("a comment PR starts at the head its comment table was read at", async () => {
  const atHead = commentCsv("c1,T0001,,comment,,,,9001,t1,,,At the head,");
  let opened: { content: string; baseSha?: string } | null = null;
  const forge = fakeForge({
    getRepoSubscription: notWatched,
    getRepoHead: repoHead(),
    // A read without a ref returns an older table than the head's.
    getRepoFile: async (_owner, _repo, _path, ref) =>
      ref === "head1" ? atHead : commentCsv(),
    openChangePr: async (_owner, _repo, options) => {
      opened = {
        content: options.files[0].content ?? "",
        baseSha: options.baseSha,
      };
      return forkPr(19, "comment-x");
    },
    ...decided("✅ Comment recorded."),
  });

  const settled = captureVerdict();
  await withImmediateTimeouts(async () => {
    await invoke(
      commands.submitComment,
      commentInput("T0001", "comment", "New", ""),
      context(forge),
    );
    return settled;
  });

  assert.equal(opened!.baseSha, "head1");
  assert.match(
    opened!.content,
    /c1,T0001,,comment,,,,9001,t1,,,At the head,\n/,
  );
  assert.match(opened!.content, /,New/);
});

test("a rejected volunteer encoding keeps its fork branch for correction", async (t) => {
  let deleted = false;
  const { result, verdict } = await runEncoding(t, {
    createPullRequest: async () => newPr(15),
    ...decided("❌ Submission rejected: `invalid_mei`."),
    deleteBranch: async () => {
      deleted = true;
    },
  });

  assert.equal(result.ok, true);
  assert.equal(verdict.state, "rejected");
  assert.match(verdict.message, /invalid_mei/);
  assert.equal(deleted, false);
});

test("saveDraft saves nothing while the viewer holds no claim on the task", async () => {
  const files = editorFiles(
    "T0001,,4242,2026-09-01T00:00:00Z,encoding,2999-01-01T00:00:00Z",
  );
  let wrote = false;
  const forge = fakeForge({
    getRepoFile: async (_owner, _repo, path) => files[path] ?? null,
    getRepoHead: repoHead(),
    createBranch: async () => {
      wrote = true;
    },
    commitFiles: async () => {
      wrote = true;
      return "c1";
    },
  });

  const result = await invoke(
    setupCommands.saveDraft,
    { task_id: "T0001", pins: [] },
    context(forge),
  );

  assert.equal(
    result.error,
    "The draft was not saved: you do not hold this task.",
  );
  assert.equal(wrote, false);
});

// What opening the editor reads: the task and its state, and the lock table.
function editorFiles(...locks: string[]): Record<string, string> {
  return {
    "tracking/task.csv": taskCsv("T0001,,sources/score.mei,segment-mdiv-1"),
    "tracking/state.csv": stateCsv("T0001,,encoding_required"),
    "tracking/lock.csv": lockCsv(...locks),
  };
}

test("openEditor claims first, then starts the task branch from the score as it stands after the claim", async () => {
  const files = editorFiles();
  const calls: string[] = [];
  const forge = editorForge(files, {
    getPullRequestHeadRepo: async () => FORK,
    openChangePr: async () => {
      calls.push("claim");
      return forkPr(3, "claim-x");
    },
    // A page is accepted while the claim is processed.
    getRepoHead: async () => ({
      sha: calls.includes("claim") ? "head2" : "head1",
      treeSha: "tree1",
      branch: "main",
      canPush: false,
    }),
    // From an earlier claim.
    getBranchHead: async () => "old1",
    deleteBranch: async (_owner, _repo, branch) => {
      calls.push(`delete ${branch}`);
    },
    createBranch: async (owner, _repo, branch, sha) => {
      calls.push(`create ${owner}/${branch}@${sha}`);
    },
  });

  const result = await openEditor("T0001", withDecision(forge, 3));

  assert.equal(result.ok, true);
  assert.deepEqual(calls, [
    "claim",
    "delete claim-x",
    "delete encode-T0001",
    "create volunteer/encode-T0001@head2",
  ]);
  const url = new URL(result.meiFriendUrl!);
  assert.equal(url.origin, "https://mei-friend.example");
  assert.equal(url.searchParams.get("file"), "https://raw.example/score.mei");
  assert.equal(url.searchParams.get("le_campaignname"), "my-campaign");
  assert.equal(url.searchParams.get("le_taskid"), "T0001");
  assert.equal(url.searchParams.get("le_base"), "https://le.test");
  assert.equal(url.searchParams.get("select"), null);
  assert.equal(url.searchParams.get("speed"), null);
});

test("openEditor selects the first note of the task's segment", async () => {
  const files: Record<string, string> = {
    ...editorFiles(),
    "tracking/task.csv": taskCsv("T0002,,sources/score.mei,segment-mdiv-2"),
    "tracking/state.csv": stateCsv("T0002,,encoding_required"),
    "sources/score.mei":
      '<mei><music><body><mdiv xml:id="mdiv-1"><score><scoreDef xml:id="d-1"/><section xml:id="s-1"><measure xml:id="m-1"/></section></score></mdiv>' +
      '<mdiv xml:id="mdiv-2"><score><scoreDef xml:id="d-2"/><section xml:id="s-2"><measure xml:id="m-2"><note xml:id="n-2"/></measure></section></score></mdiv></body></music></mei>',
  };

  const result = await openEditor(
    "T0002",
    withDecision(editorForge(files, {}), 3),
  );

  assert.equal(result.ok, true);
  const url = new URL(result.meiFriendUrl!);
  assert.equal(url.searchParams.get("select"), "n-2");
  assert.equal(url.searchParams.get("speed"), "false");
});

// The forge a volunteer's claim made for the editor reads and writes: PR #3,
// accepted, and the task branch in the fork.
const editorForge = (
  files: Record<string, string>,
  overrides: ForgeOverrides,
): ForgeClient => {
  const task = files["tracking/task.csv"].match(/^T\d+/m)![0];
  const forge = fakeForge({
    getRepoSubscription: notWatched,
    getRepoFile: withoutKeptWork(files),
    openChangePr: async () => forkPr(3, "claim-x"),
    ...decided("✅ Claim accepted."),
    getPullRequestState: async () => {
      files["tracking/lock.csv"] = lockCsv(claimed(undefined, task));
      return "closed";
    },
    getRepoAccess: async () => ({ isPrivate: false, canPush: false }),
    getRepoHead: repoHead(),
    getBranchHead: async () => null,
    ensureFork: async () => FORK,
    deleteBranch: async () => {},
    createBranch: async () => {},
    getRepoFileDownloadUrl: async () => "https://raw.example/score.mei",
    ...overrides,
  });
  // The lock table on a branch of an earlier claim.
  return new Proxy(forge, {
    get: (target, property) =>
      property !== "getRepoFile"
        ? target[property as keyof ForgeClient]
        : (owner: string, repo: string, path: string, ref?: string) =>
            ref === "old1" && path === "tracking/lock.csv"
              ? Promise.resolve(lockCsv(claimed("2025-12-01T00:00:00Z", task)))
              : target.getRepoFile(owner, repo, path, ref),
  });
};

// Open T0001 in the editor with a kept-work branch `wip-T0001`; `earlier`
// are history rows before the viewer's claim. Returns the commits made.
async function openWithKeptWorkBranch(...earlier: string[]) {
  const files = editorFiles();
  const commits: {
    owner: string;
    repo: string;
    paths: string[];
    branch?: string;
  }[] = [];
  const forge = editorForge(files, {
    getPullRequestHeadRepo: async () => FORK,
    getRepoFile: async (owner, repo, path, ref) =>
      ref === "wip-T0001" && path === "sources/score.mei"
        ? "<mei>kept</mei>"
        : withoutKeptWork(files)(owner, repo, path, ref),
    commitFiles: async (owner, repo, changes, _message, opts) => {
      commits.push({
        owner,
        repo,
        paths: changes.map((c) => c.path),
        branch: opts?.branch,
      });
      return "c1";
    },
  });

  const result = await openEditor("T0001", withDecision(forge, 3, ...earlier));

  assert.equal(result.ok, true);
  return commits;
}

test("openEditor starts a fresh task branch from the work kept from expired claims", async () => {
  const commits = await openWithKeptWorkBranch(
    "2025-12-31T00:00:00Z,T0001,,4242,reap,released_with_work,encoding",
  );
  assert.deepEqual(commits, [
    {
      owner: "volunteer",
      repo: "campaign",
      paths: ["sources/score.mei"],
      branch: "encode-T0001",
    },
  ]);
});

test("openEditor ignores a kept-work branch the history does not record", async () => {
  assert.deepEqual(await openWithKeptWorkBranch(), []);
});

test("openEditor keeps the holder's work on an existing task branch", async () => {
  const files = editorFiles(
    "T0001,,9001,2026-09-01T00:00:00Z,encoding,2999-01-01T00:00:00Z",
  );
  const calls: string[] = [];
  const forge = fakeForge({
    getRepoFile: withoutKeptWork(files),
    getRepoAccess: async () => ({ isPrivate: false, canPush: true }),
    getRepoHead: repoHead({ canPush: true }),
    getBranchHead: async () => "work1",
    fastForwardBranch: async () => {
      calls.push("fast-forward");
      return false;
    },
    getRepoFileDownloadUrl: async () => "https://raw.example/score.mei",
  });

  const result = await openEditor("T0001", forge);

  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["fast-forward"]);
});

test("openEditor replaces a branch of an earlier claim under a claim held already", async () => {
  // Claimed in another tab, or before a reload: nothing deleted the branch.
  const files = editorFiles(claimed("2026-01-03T00:00:00Z"));
  const calls: string[] = [];
  const forge = editorForge(files, {
    getPullRequestHeadRepo: async () => FORK,
    getBranchHead: async () => "old1",
    deleteBranch: async (_owner, _repo, branch) => {
      calls.push(`delete ${branch}`);
    },
    createBranch: async (_owner, _repo, branch, sha) => {
      calls.push(`create ${branch}@${sha}`);
    },
  });
  const result = await openEditor("T0001", withDecision(forge, 3));
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["delete encode-T0001", "create encode-T0001@head1"]);
});

test("openEditor does not open the branch of an earlier claim that cannot be deleted", async () => {
  const files = editorFiles(claimed("2026-01-03T00:00:00Z"));
  const forge = editorForge(files, {
    getPullRequestHeadRepo: async () => FORK,
    getBranchHead: async () => "old1",
    deleteBranch: async () => {
      throw new Error("Failed to delete branch (500 DELETE)");
    },
  });
  const result = await openEditor("T0001", withDecision(forge, 3));
  assert.match(result.error ?? "", /Failed to delete branch/);
  assert.equal(result.meiFriendUrl, undefined);
});

test("openEditor does not open the branch of an earlier claim that is still there after its deletion", async () => {
  // The second look, before the deletion, finds another commit on it.
  let looks = 0;
  const files = editorFiles(claimed("2026-01-03T00:00:00Z"));
  const forge = editorForge(files, {
    getPullRequestHeadRepo: async () => FORK,
    getRepoFile: async (owner, repo, path, ref) =>
      ref?.startsWith("old") && path === "tracking/lock.csv"
        ? lockCsv(claimed())
        : withoutKeptWork(files)(owner, repo, path, ref),
    getBranchHead: async () => `old${looks++}`,
    createBranch: async () => {
      throw new Error("Reference already exists (422 POST /git/refs)");
    },
    fastForwardBranch: async () => false,
  });
  const result = await openEditor("T0001", withDecision(forge, 3));
  assert.match(result.error ?? "", /could not be replaced yet\. Try again/);
  assert.equal(result.meiFriendUrl, undefined);
});

test("openEditor goes on with the branch another tab has just created", async () => {
  let looks = 0;
  const files = editorFiles(claimed());
  const forge = editorForge(files, {
    getPullRequestHeadRepo: async () => FORK,
    getBranchHead: async () => (looks++ ? "work1" : null),
    createBranch: async () => {
      throw new Error("Reference already exists (422 POST /git/refs)");
    },
    fastForwardBranch: async () => true,
  });
  const result = await openEditor("T0001", withDecision(forge, 3));
  assert.equal(result.ok, true);
});

test("openEditor refuses a task in review or completed that the viewer does not hold", async () => {
  for (const status of ["validation_required", "completed"]) {
    const files = {
      ...editorFiles(),
      "tracking/state.csv": stateCsv(`T0001,,${status}`),
    };
    const forge = fakeForge({
      getRepoFile: withoutKeptWork(files),
      getRepoAccess: async () => ({ isPrivate: false, canPush: false }),
      getRepoHead: repoHead(),
    });
    const result = await openEditor("T0001", forge);
    assert.match(result.error ?? "", /cannot be claimed/);
  }
});

test("an encoding made under an earlier claim is not submitted", async (t) => {
  let opened = false;
  const { verdict } = await runEncoding(t, {
    getRepoFile: async (_owner, _repo, path, ref) =>
      path === "tracking/lock.csv"
        ? lockCsv(claimed(ref === "work1" ? undefined : "2026-01-03T00:00:00Z"))
        : (encodingFiles[path] ?? null),
    createPullRequest: async () => {
      opened = true;
      return newPr(16);
    },
  });
  assert.equal(opened, false);
  assert.equal(verdict.state, "rejected");
  assert.match(verdict.message, /belong to an earlier claim/);
});

test("openEditor leaves the task branch alone while someone else holds the claim", async () => {
  const files = editorFiles(
    `T0001,,4242,${new Date().toISOString()},encoding,2999-01-01T00:00:00Z`,
  );
  const forge = fakeForge({
    getRepoFile: withoutKeptWork(files),
    getRepoAccess: async () => ({ isPrivate: false, canPush: false }),
    getRepoHead: repoHead(),
  });

  const result = await invoke(
    commands.openEditor,
    { task_id: "T0001", campaign: "my-campaign", base: "https://le.test" },
    context(forge),
  );

  assert.equal(result.error, "Someone else holds this task.");
});

// History and lock table once the claim of pull request 12 was refused because
// `holder` holds P0001.
const refusedClaim = (holder: string, overrides: ForgeOverrides = {}) =>
  claimForge(12, {
    ...decided(
      "❌ Claim rejected: `already_locked` — someone already holds this claim. No changes were made.",
    ),
    getRepoFile: async (_owner, _repo, path) =>
      path === HISTORY_PATH
        ? historyCsv(
            "2026-01-01T00:00:00Z,P0001,,9001,claim_encoding,rejected,already_locked,,,,12",
          )
        : path === "tracking/lock.csv"
          ? lockCsv(
              `P0001,,${holder},2026-01-01T00:00:00Z,encoding,2999-01-01T00:00:00Z`,
            )
          : null,
    ...overrides,
  });

test("a claim refused because the task is held names who holds it", async () => {
  const named = await claimP0001(
    refusedClaim("4242", {
      getUserLogin: async (id) => (id === 4242 ? "ada" : null),
    }),
  );
  assert.equal(named.error, "ada claimed this task first.");
  assert.equal(named.ok, undefined);
  for (const getUserLogin of [
    async () => null,
    async () => {
      throw new Error("502");
    },
  ])
    assert.equal(
      (await claimP0001(refusedClaim("4242", { getUserLogin }))).error,
      "Someone else holds this task.",
    );
});

test("openEditor names who holds the task", async () => {
  const files = editorFiles(
    `T0001,,4242,${new Date().toISOString()},encoding,2999-01-01T00:00:00Z`,
  );
  const result = await openEditor(
    "T0001",
    editorForge(files, { getUserLogin: async () => "ada" }),
  );
  assert.equal(result.error, "ada claimed this task first.");
});

test("at the claim limit the viewer's own claim from another tab is taken up, another task is refused", async () => {
  const limit = (held: string) =>
    refusedClaim("9001", {
      getRepoFile: async (_owner, _repo, path) =>
        path === "config.yaml"
          ? "locking:\n  max_claims_per_person: 1\n"
          : path === HISTORY_PATH
            ? historyCsv(
                "2026-01-01T00:00:00Z,P0001,,9001,claim_encoding,rejected,already_locked,,,,12",
              )
            : lockCsv(claimed(undefined, held)),
    });
  const own = await claimP0001(limit("P0001"));
  assert.equal(own.error, undefined);
  assert.equal(own.message, "You already hold this task.");
  assert.match((await claimP0001(limit("P0002"))).error ?? "", /You hold 1 /);
});

test("a review the viewer holds from another tab is recognised where it is the last one needed", async () => {
  const claimReview = (holder: string) =>
    withImmediateTimeouts(() =>
      invoke(
        commands.claimValidation,
        { task_id: "P0001", subtask_id: "S0001" },
        context(
          refusedClaim("", {
            getRepoFile: async (_owner, _repo, path) =>
              path === HISTORY_PATH
                ? historyCsv(
                    "2026-01-01T00:00:00Z,P0001,S0001,9001,claim_validation,rejected,no_open_validation_slot,,,,12",
                  )
                : path === "tracking/lock.csv"
                  ? lockCsv(
                      `P0001,S0001,${holder},2026-01-01T00:00:00Z,validation,2999-01-01T00:00:00Z`,
                    )
                  : null,
          }),
        ),
      ),
    );
  const own = await claimReview("9001");
  assert.equal(own.ok, true);
  assert.equal(own.message, "You already hold this review.");
  assert.match((await claimReview("4242")).error ?? "", /^❌ Claim rejected/);
});

test("hasSavedWork knows any task branch of the viewer's, whichever tab saved it", async () => {
  const saved = (sha: string | null) =>
    hasSavedWork(
      context(
        fakeForge({
          getRepoHead: async () => ({
            sha: "head1",
            treeSha: "tree1",
            branch: "main",
            canPush: true,
          }),
          getRepoFile: async (_owner, _repo, path) =>
            path === "tracking/lock.csv" ? lockCsv(claimed()) : null,
          getBranchHead: async (_owner, _repo, branch) =>
            branch === "encode-T0001" ? sha : null,
        }),
      ),
      "T0001",
    );
  assert.equal(await saved(null), false);
  assert.equal(await saved("abc"), true);
});

test("openEditor without a configured mei-friend address fails before reading the campaign", async () => {
  let read = false;
  const forge = fakeForge({
    getRepoFile: async () => {
      read = true;
      return null;
    },
  });

  const result = await invoke(
    commands.openEditor,
    { task_id: "T0001", campaign: "my-campaign", base: "https://le.test" },
    { ...context(forge), meiFriendUrl: undefined },
  );

  assert.match(result.error ?? "", /no mei-friend address is configured/);
  assert.equal(read, false);
});

test("an encoding completed without changes gets a commit so its PR can open", async (t) => {
  const calls: string[] = [];
  const { verdict } = await runEncoding(
    t,
    {
      getRepoHead: repoHead({ canPush: true }),
      createPullRequest: async () => {
        calls.push("pr");
        if (calls.length === 1)
          throw new Error(
            "Validation Failed: No commits between main and encode-T0001 (422 POST /pulls)",
          );
        return newPr(9, "c2");
      },
      commitFiles: async (_owner, _repo, files, _message, opts) => {
        calls.push(`commit ${files[0].path} on ${opts?.branch}`);
        return "c2";
      },
      ...decided("✅ Submission accepted (encoding)."),
      listWorkflowRuns: async () => [],
      deleteBranch: async () => {},
    },
    9,
  );

  assert.deepEqual(calls, [
    "pr",
    "commit sources/score.mei on encode-T0001",
    "pr",
  ]);
  assert.equal(verdict.state, "accepted");
});

test("saveDraft refuses to overwrite a draft saved from another tab", async () => {
  const files = editorFiles(
    "T0001,,9001,2026-09-01T00:00:00Z,encoding,2999-01-01T00:00:00Z",
  );
  let wrote = false;
  const forge = fakeForge({
    getRepoFile: async (_owner, _repo, path) => files[path] ?? null,
    getRepoHead: repoHead({ canPush: true }),
    // Another tab saved since this editor loaded the branch at "draft1".
    getBranchHead: async () => "draft2",
    commitFiles: async () => {
      wrote = true;
      return "c1";
    },
  });

  const result = await invoke(
    setupCommands.saveDraft,
    { task_id: "T0001", pins: [], base: "draft1" },
    context(forge),
  );

  assert.match(result.error ?? "", /changed in another tab/);
  assert.equal(wrote, false);
});

// A first draft save on a task whose kept work holds a score and a side
// file. `commit` stands for the forge's commitFiles.
async function firstDraft(
  commit: ForgeClient["commitFiles"],
  {
    head = null,
    tried = null,
  }: { head?: string | null; tried?: string | null } = {},
) {
  const files: Record<string, string> = {
    ...editorFiles(
      "P0001,,9001,2026-09-01T00:00:00Z,encoding,2999-01-01T00:00:00Z",
    ),
    "tracking/task.csv": taskCsv(
      "P0001,,sources/piece-01/score.mei,measure-zones",
    ),
    "tracking/history.csv": historyCsv(
      "2026-08-01T00:00:00Z,P0001,,4242,reap,released_with_work",
    ),
    "sources/piece-01/score.mei": buildFacsimileMei(
      {
        ...initialFacsimileModel([
          { image: "../img/01.jpg", width: 400, height: 200, measures: [] },
        ]),
        headXml: LIED_HEAD,
      },
      {},
    ),
  };
  const forge = fakeForge({
    getRepoFile: async (_owner, _repo, path) => files[path] ?? null,
    getRepoHead: repoHead({ canPush: true }),
    getBranchHead: async () => head,
    commitFiles: commit,
  });
  return invoke(
    setupCommands.saveDraft,
    { task_id: "P0001", pages: [], base: null, tried },
    context(forge),
  );
}

test("the first draft save creates the branch together with its commit", async () => {
  let opts: Parameters<ForgeClient["commitFiles"]>[4];
  let paths: string[] = [];
  const result = await firstDraft(async (_o, _r, files, _message, given) => {
    opts = given;
    paths = files.map((file) => file.path);
    return "draft1";
  });
  assert.equal(result.error, undefined);
  assert.equal(result.sha, "draft1");
  assert.equal(opts?.newBranch, "encode-P0001");
  assert.equal(opts?.baseSha, "head1");
  // The draft's own score takes the place of the kept one.
  assert.deepEqual(paths, ["sources/piece-01/score.mei"]);
});

test("a draft save after one whose answer was lost continues from that commit", async () => {
  const lost = await firstDraft(async (_o, _r, _files, _message, opts) => {
    opts?.onCommit?.("draft1");
    throw new Error("Failed to fetch");
  });
  assert.match(lost.error ?? "", /Failed to fetch/);
  assert.equal(lost.refused, undefined);
  assert.equal(lost.tried, "draft1");

  let base: string | undefined;
  const commit: ForgeClient["commitFiles"] = async (_o, _r, _f, _m, opts) => {
    base = opts?.baseSha;
    return "draft2";
  };
  const next = await firstDraft(commit, { head: "draft1", tried: lost.tried });
  assert.equal(next.sha, "draft2");
  assert.equal(base, "draft1");

  const foreign = await firstDraft(commit, {
    head: "other",
    tried: lost.tried,
  });
  assert.match(foreign.error ?? "", /changed in another tab/);
  assert.equal(foreign.refused, true);
});

test("the first draft under a claim replaces the branch of an earlier one", async () => {
  const files: Record<string, string> = {
    ...editorFiles(claimed("2026-01-03T00:00:00Z", "P0001")),
    "tracking/task.csv": PRE_TASKS,
    "sources/score.mei": scoreOf(liedModel(1)),
  };
  const calls: string[] = [];
  const forge = fakeForge({
    getRepoFile: async (_owner, _repo, path, ref) =>
      ref === "old1" && path === "tracking/lock.csv"
        ? lockCsv(claimed("2026-01-01T00:00:00Z", "P0001"))
        : (files[path] ?? null),
    getRepoHead: repoHead({ canPush: true }),
    getBranchHead: async () => "old1",
    deleteBranch: async (_owner, _repo, branch) => {
      calls.push(`delete ${branch}`);
    },
    commitFiles: async (_owner, _repo, _files, _message, opts) => {
      calls.push(`commit ${opts?.newBranch} on ${opts?.baseSha}`);
      return "draft1";
    },
  });
  const result = await invoke(
    setupCommands.saveDraft,
    { task_id: "P0001", pages: [], base: null },
    context(forge),
  );
  assert.equal(result.sha, "draft1");
  assert.deepEqual(calls, [
    "delete encode-P0001",
    "commit encode-P0001 on head1",
  ]);
});

test("a poll failure leaves a claim made for the editor as still being processed", async () => {
  const files = editorFiles();
  const forge = fakeForge({
    getRepoSubscription: notWatched,
    getRepoFile: async (_owner, _repo, path) => files[path] ?? null,
    getRepoAccess: async () => ({ isPrivate: false, canPush: false }),
    getRepoHead: repoHead(),
    openChangePr: async () => forkPr(22, "claim-x"),
    getPullRequestState: async () => {
      throw new Error("network down");
    },
    deleteBranch: async () => {},
  });
  const result = await openEditor("T0001", forge);
  assert.equal(result.error, undefined);
  assert.equal(result.outcome, "pending");
  assert.equal(result.prUrl, "https://example.test/pr/22");
});
