// Starting the clean-up run when an owner opens a campaign (clean-up.ts).

import { test } from "node:test";
import assert from "node:assert/strict";

import { startCleanUp } from "../clean-up.ts";
import type { ForgeClient } from "../forge/types.ts";
import { fakeForge, type ForgeOverrides } from "./fake-forge.ts";

type Open = Awaited<ReturnType<ForgeClient["listOpenChangeRequests"]>>[number];

const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();
const submission = (minutes: number, overrides: Partial<Open> = {}): Open => ({
  number: 7,
  created_at: ago(minutes),
  draft: false,
  user: { id: 9001, login: "volunteer", type: "User" },
  head: { sha: "abc", ref: "encode-T0001", repo: null },
  body: "",
  ...overrides,
});
const run = (minutes: number) => ({
  id: 1,
  status: "completed",
  conclusion: "success",
  created_at: ago(minutes),
  html_url: "",
});

/** What starting the clean-up does with `open` submissions. */
async function start(open: Open[], overrides: ForgeOverrides = {}) {
  const dispatched: string[] = [];
  const forge = fakeForge({
    listOpenChangeRequests: async () => open,
    getRepoHead: async () => ({
      branch: "trunk",
      sha: "head1",
      treeSha: "tree1",
      canPush: true,
    }),
    listWorkflowRuns: async () => [],
    dispatchWorkflow: async (_owner, _repo, workflow, ref) => {
      dispatched.push(`${workflow}@${ref}`);
    },
    ...overrides,
  });
  const started = await startCleanUp(forge, "o", "r");
  return { started, dispatched };
}

test("a submission open for more than ten minutes starts the clean-up", async () => {
  assert.deepEqual(await start([submission(11)]), {
    started: "maintenance.yml",
    dispatched: ["maintenance.yml@trunk"],
  });
});

test("nothing starts for young, draft, bot and foreign pull requests", async () => {
  const { dispatched } = await start([
    submission(9),
    submission(60, { draft: true }),
    submission(60, { user: { id: 1, login: "bot[bot]", type: "Bot" } }),
    submission(60, { head: { sha: "abc", ref: "readme", repo: null } }),
  ]);
  assert.deepEqual(dispatched, []);
});

test("a clean-up started within half an hour is not repeated", async () => {
  const recent = await start([submission(60)], {
    listWorkflowRuns: async (_owner, _repo, _workflow, filter) => {
      assert.equal(filter?.event, "workflow_dispatch");
      return [run(29)];
    },
  });
  assert.deepEqual(recent.dispatched, []);
  const old = await start([submission(60)], {
    listWorkflowRuns: async () => [run(31)],
  });
  assert.deepEqual(old.dispatched, ["maintenance.yml@trunk"]);
});

test("a campaign without maintenance.yml starts caller.yml", async () => {
  const missing = async (_o: string, _r: string, workflow: string) => {
    if (workflow === "maintenance.yml") throw new Error("Not Found");
    return [];
  };
  assert.deepEqual(
    (await start([submission(60)], { listWorkflowRuns: missing })).dispatched,
    ["caller.yml@trunk"],
  );
});

test("a disabled maintenance.yml is replaced by caller.yml, once in half an hour", async () => {
  const dispatched: string[] = [];
  const disabled: ForgeOverrides = {
    dispatchWorkflow: async (_owner, _repo, workflow) => {
      if (workflow === "maintenance.yml")
        throw new Error("Cannot trigger a disabled workflow");
      dispatched.push(workflow);
    },
  };
  const first = await start([submission(60)], disabled);
  assert.equal(first.started, "caller.yml");
  const second = await start([submission(60)], {
    ...disabled,
    listWorkflowRuns: async (_owner, _repo, workflow) =>
      workflow === "caller.yml" ? [run(1)] : [],
  });
  assert.equal(second.started, null);
  assert.deepEqual(dispatched, ["caller.yml"]);
});

test("a clean-up that no file starts is an error", async () => {
  await assert.rejects(
    start([submission(60)], {
      dispatchWorkflow: async () => {
        throw new Error("403");
      },
    }),
    /403/,
  );
});
