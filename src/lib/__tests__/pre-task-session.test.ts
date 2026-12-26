// The page of a setup task (PreTaskSession) while something else ends: another
// submission of this tab, or its own.

import "./svelte-modules.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";

const { effect_root } = (await import(
  // @ts-expect-error Svelte's own entry point for the $effect.root rune.
  "svelte/internal/client"
)) as { effect_root: (run: () => void) => () => void };
const { auth } = await import("../auth.svelte.ts");
const { commands } = await import("../commands.ts");
const { openAndFinishInBackground } =
  await import("../commands/change-request.ts");
const { setupCommands } = await import("../setup-commands.ts");
const { pendingVerdicts } = await import("../pending-verdicts.svelte.ts");
const { PreTaskSession } = await import("../pre-task-session.svelte.ts");

const target = { repoId: 1, owner: "o", repo: "r", viewer: "7" };
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** The page of P0002, loaded: held by the viewer, or in review. */
async function openPage(
  t: TestContext,
  held: boolean,
  {
    status = held ? "encoding_required" : "validation_required",
    unresolved,
    ...tables
  }: {
    status?: string;
    taskDefs?: object[];
    locks?: object[];
    /** Runs while the page does not know the campaign's repository yet. */
    unresolved?: () => void;
  } = {},
) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const none = { addEventListener() {}, removeEventListener() {} };
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
  for (const [name, value] of Object.entries({
    window: { ...none, setTimeout, clearTimeout },
    document: { ...none, visibilityState: "visible" },
    sessionStorage: storage,
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
    visited: [],
  }))
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    });
  t.mock.method(commands.readTables, "run", async () => ({
    rows: [{ task_id: "P0002", subtask_id: "", status }],
    taskDefs: [],
    validationColumns: [],
    locks: [],
    comments: [],
    history: [],
    pieces: [],
    logins: {},
    headSha: "h1",
    ...tables,
  }));
  t.mock.method(setupCommands.readFacsimile, "run", async () => ({
    holdsLock: held,
    status,
    encodingLockGranted: "2026-01-01T00:00:00Z",
    encodingLockExpires: "2999-01-01T00:00:00Z",
    encodingLockUser: held ? "7" : "",
    blockedBy: "",
    draftBase: null,
  }));
  const drafts: unknown[] = [];
  t.mock.method(
    setupCommands.saveDraft,
    "run",
    async ({ pages }: { pages: unknown }) => {
      drafts.push(pages);
      return { ok: true, sha: "s1" };
    },
  );
  Object.assign(auth, {
    token: "session",
    user: { login: "ada", id: 7 },
    status: "authenticated",
  });
  let loads = 0;
  let session!: InstanceType<typeof PreTaskSession>;
  const close = effect_root(() => {
    session = new PreTaskSession(
      () => "camp",
      () => "P0002",
      { loaded: () => void loads++ },
    );
  });
  t.after(close);
  if (unresolved) {
    await settled();
    unresolved();
    await settled();
  }
  session.campaign.resolved = { repoId: 1, owner: "o", repo: "r" };
  await settled();
  assert.equal(loads, 1);
  return { session, drafts, loads: () => loads };
}

test("the result of another task leaves a review page as it is, that of its own reads it again", async (t) => {
  const { session, loads } = await openPage(t, false);
  const settle = (task: string, kind: "validate" | "comment") =>
    pendingVerdicts.settle(
      pendingVerdicts.begin({ label: "", key: { kind, task }, target }),
      "accepted",
      "",
    );
  settle("P0001", "validate");
  settle("P0002", "comment");
  assert.ok(session.data);
  await settled();
  assert.equal(loads(), 1);

  settle("P0002", "validate");
  await settled();
  assert.equal(loads(), 2);
});

test("an editor loaded under an earlier claim is not submitted under a later one", async (t) => {
  const { session } = await openPage(t, true);
  const claimedAt = (timestamp: string) => ({
    ...session.tables!,
    locks: [
      {
        task_id: "P0002",
        subtask_id: "",
        user_id: "7",
        kind: "encoding",
        timestamp,
        expires: "2998-01-01T00:00:00Z",
      },
    ],
  });
  session.tables = claimedAt("2026-01-01T00:00:00Z");
  assert.equal(session.canEdit, true);
  session.tables = claimedAt("2026-01-03T00:00:00Z");
  assert.equal(session.canEdit, false);
  assert.equal(session.claimRanOut, true);
});

test("a waiting draft is saved before a submission leaves the editor", async (t) => {
  const { session, drafts } = await openPage(t, true);
  const pages = (value: string) => ({ pages: [value] }) as never;
  session.draft(pages("as loaded"));
  session.draft(pages("edited just now"));
  await session.commands.run(
    async (ctx) =>
      openAndFinishInBackground(
        ctx,
        "Measure correction of P0002",
        { kind: "encode", task: "P0002" },
        async () => {
          throw new Error("GitHub did not answer (502)");
        },
      ),
    { overviewOnSuccess: true },
  );
  assert.deepEqual(drafts, [["edited just now"]]);
  assert.deepEqual((globalThis as { visited?: unknown[] }).visited, ["/camp"]);
});

test("a draft another tab has replaced does not hold back the submission made", async (t) => {
  const { session } = await openPage(t, true);
  t.mock.method(setupCommands.saveDraft, "run", async () => ({
    error: "The draft was not saved: it was changed in another tab.",
    refused: true,
  }));
  const pages = (value: string) => ({ pages: [value] }) as never;
  session.draft(pages("as loaded"));
  session.draft(pages("edited just now"));
  await session.commands.run(async () => ({ ok: true, background: true }), {
    overviewOnSuccess: true,
  });
  // Nothing is left waiting, so leaving the page asks nothing.
  await session.flushDraft();
  assert.equal(session.leaveUnsaved, null);
  t.mock.method(setupCommands.saveDraft, "run", async () => {
    throw new Error("saved again");
  });
  await session.flushDraft();
});

test("a draft being saved when the submission returns is waited for", async (t) => {
  const { session } = await openPage(t, true);
  let refuse!: () => void;
  t.mock.method(
    setupCommands.saveDraft,
    "run",
    () =>
      new Promise((resolve) => {
        refuse = () => resolve({ error: "Replaced.", refused: true });
      }),
  );
  const pages = (value: string) => ({ pages: [value] }) as never;
  session.draft(pages("as loaded"));
  session.draft(pages("edited"));
  void session.flushDraft();
  await settled();
  const sent = session.commands.run(
    async () => ({ ok: true, background: true }),
    { overviewOnSuccess: true },
  );
  await settled();
  const { visited } = globalThis as { visited?: unknown[] };
  assert.deepEqual(visited, []);
  refuse();
  await sent;
  assert.deepEqual(visited, ["/camp"]);
  assert.equal(session.draftState, "failed");
});

test("giving the task back drops the waiting draft", async (t) => {
  const { session, drafts } = await openPage(t, true);
  const pages = (value: string) => ({ pages: [value] }) as never;
  session.draft(pages("as loaded"));
  session.draft(pages("edited just now"));
  await session.commands.run(async () => ({ ok: true }), {
    overviewOnSuccess: true,
  });
  t.mock.timers.tick(6_000);
  await settled();
  assert.deepEqual(drafts, []);
});

test("a task the campaign does not have is missing, one that could not be read is not", async (t) => {
  const { session } = await openPage(t, true);
  assert.equal(session.missing, false);
  t.mock.method(setupCommands.readFacsimile, "run", async () => {
    throw new Error("Unknown task.");
  });
  await session.load();
  assert.equal(session.missing, true);
  t.mock.method(commands.readTables, "run", async () => {
    throw new Error("The network failed.");
  });
  await session.load();
  assert.equal(session.missing, false);
  assert.match(session.loadError ?? "", /^Could not load P0002/);
});

// The task as another person's claim leaves it, and as it is open.
const claimOf = (user_id: string) => ({
  task_id: "P0002",
  subtask_id: "",
  user_id,
  kind: "encoding",
  timestamp: "2026-01-02T00:00:00Z",
  expires: "2999-01-01T00:00:00Z",
});
const withClaims = (
  session: InstanceType<typeof PreTaskSession>,
  ...users: string[]
) => ({ ...session.tables!, locks: users.map(claimOf) });

/** The page of P0002 before the viewer holds it, with the locks it has when
    it opens; counts the claims the page makes. */
async function openUnheld(
  t: TestContext,
  holders: string[] = [],
  unresolved?: () => void,
) {
  const claims: unknown[] = [];
  t.mock.method(setupCommands.claimTask, "run", async (input: unknown) => {
    claims.push(input);
    return { error: "Claim rejected: someone already holds this claim." };
  });
  const { session } = await openPage(t, false, {
    status: "encoding_required",
    taskDefs: [
      {
        task_id: "P0002",
        subtask_id: "",
        locator: "repeats",
        fragment: "sources/a/score.mei",
        depends_on: "",
      },
    ],
    locks: holders.map(claimOf),
    unresolved,
  });
  await settled();
  return { session, claims };
}

test("an open task is claimed as its page opens, and not offered once another person holds it", async (t) => {
  const { session, claims } = await openUnheld(t);
  assert.deepEqual(claims, [{ task_id: "P0002" }]);
  session.tables = withClaims(session, "9");
  await settled();
  assert.equal(session.claimable, null);
  assert.equal(session.footerMode, null);
});

test("a task given back while its page is open is offered, not claimed", async (t) => {
  const { session, claims } = await openUnheld(t, ["9"]);
  assert.equal(session.claimable, null);
  session.tables = withClaims(session);
  await settled();
  assert.deepEqual(claims, []);
  assert.equal(session.claimable, "");
  assert.equal(session.footerMode, "claim");
});

test("a claim of the viewer's own that the page was not loaded under can be taken up", async (t) => {
  const { session } = await openUnheld(t, ["9"]);
  session.tables = withClaims(session, "7");
  await settled();
  assert.equal(session.holds, false);
  assert.equal(session.claimable, "");
});

test("a task sent back while its page is open is offered", async (t) => {
  const { session } = await openUnheld(t, ["9"]);
  session.data = { ...session.data!, status: "validation_required" };
  session.tables = withClaims(session);
  await settled();
  assert.equal(session.claimable, "");
  assert.equal(session.footerMode, "claim");
});

test("a page opened while the viewer's change request is processed does not claim the task once it settles", async (t) => {
  const id = pendingVerdicts.begin({
    label: "",
    key: { kind: "validate", task: "P0002", sub: "S0001" },
    target,
  });
  const { session, claims } = await openUnheld(t);
  assert.deepEqual(claims, []);
  pendingVerdicts.settle(id, "accepted", "");
  await settled();
  await settled();
  assert.deepEqual(claims, []);
  assert.equal(session.claimable, "");
});

test("a change request settled before the page knows its campaign's repository claims nothing either", async (t) => {
  const own = pendingVerdicts.begin({
    label: "",
    key: { kind: "validate", task: "P0002", sub: "S0001" },
    target,
  });
  const { claims } = await openUnheld(t, [], () =>
    pendingVerdicts.settle(own, "accepted", ""),
  );
  assert.deepEqual(claims, []);
});

test("a submission on the same task id in another campaign does not count", async (t) => {
  const id = pendingVerdicts.begin({
    label: "",
    key: { kind: "validate", task: "P0002", sub: "S0001" },
    target: { ...target, repoId: 2 },
  });
  t.after(() => pendingVerdicts.settle(id, "accepted", ""));
  const { claims } = await openUnheld(t);
  assert.equal(claims.length, 1);
});

test("a comment being sent does not keep the page from claiming the task it opens", async (t) => {
  const id = pendingVerdicts.begin({
    label: "",
    key: { kind: "comment", task: "P0002" },
    target,
  });
  t.after(() => pendingVerdicts.settle(id, "accepted", ""));
  const { claims } = await openUnheld(t);
  assert.equal(claims.length, 1);
});

test("giving back asks about changes made here or saved from any tab only", async (t) => {
  const { session } = await openPage(t, true);
  let branch: string | null = null;
  auth.token = "session";
  t.mock.method(session, "ctx", () => ({
    repoId: 1,
    owner: "o",
    repo: "r",
    viewer: "7",
    forge: {
      getRepoHead: async () => ({ sha: "h1", canPush: true }),
      getRepoFile: async () => "",
      getBranchHead: async () => branch,
    },
  }));
  assert.equal(await session.unsubmitted(), false);
  branch = "b1";
  assert.equal(await session.unsubmitted(), true);
  branch = null;
  const pages = (value: string) => ({ pages: [value] }) as never;
  session.draft(pages("as loaded"));
  const asked = session.unsubmitted();
  session.draft(pages("edited while GitHub answers"));
  assert.equal(await asked, true);
  session.draft(pages("as loaded"));
  assert.equal(await session.unsubmitted(), false);
  session.draft(pages("edited just now"));
  assert.equal(await session.unsubmitted(), true);
});
