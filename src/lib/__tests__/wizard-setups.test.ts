// Replacing the setup open in the wizard: at once where its draft holds all of
// it, else after the question in `leaving` (wizard.svelte.ts).

import "./svelte-modules.ts";
import { test, beforeEach, type TestContext } from "node:test";
import assert from "node:assert/strict";

import type { PageChoice } from "../wizard.svelte.ts";
import type { PageImage } from "../prepare-images.ts";

const {
  currentSetup,
  discardSetup,
  discardedRelease,
  draftSnapshot,
  draftStatus,
  extendHold,
  goToStep,
  leaveForDraft,
  leaving,
  resetWizard,
  resumeDraft,
  saveDraft,
  startNewSetup,
  uploadKeyOf,
  wizard,
} = await import("../wizard.svelte.ts");
const { discardDraft, readDraft } = await import("../wizard-draft.ts");
const { giveNameBack, heldToken, reserveName } =
  await import("../campaign-resolve.ts");

beforeEach(() => {
  const items = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      get length() {
        return items.size;
      },
      key: (i: number) => [...items.keys()][i] ?? null,
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    },
  });
  resetWizard();
});

const save = () => saveDraft("ada", draftSnapshot());

/** A setup whose name is reserved, stored on the upload step. */
function openSetup(name: string) {
  wizard.handle = name;
  wizard.title = `Title of ${name}`;
  wizard.claim = { name, token: "t", expiresAt: "2099-01-01T00:00:00Z" };
  goToStep("upload");
  save();
}

/** The open setup back on the name step, its name given back. */
function useDifferentName() {
  goToStep("name");
  wizard.claim = null;
  save();
}

const file = { name: "a.png", size: 3, lastModified: 1 } as File;
const page = (id: string, include = true) => ({ id, include }) as PageChoice;
const image = (path: string) => ({ path, blob: new Blob(["a"]) }) as PageImage;

test("a new campaign empties the wizard where the draft holds the setup", () => {
  openSetup("beta");
  startNewSetup("ada");
  assert.equal(leaving.ask, null);
  assert.equal(wizard.handle, "");
  assert.equal(readDraft("ada", "beta")?.entries.title, "Title of beta");
});

test("a name chosen elsewhere is filled in, after the question too", () => {
  startNewSetup("ada", "chosen");
  assert.equal(wizard.handle, "chosen");
  resetWizard();
  openSetup("beta");
  wizard.files = [file];
  startNewSetup("ada", "chosen");
  assert.equal(wizard.handle, "beta");
  leaving.ask?.go();
  assert.equal(wizard.handle, "chosen");
  assert.equal(leaving.ask, null);
});

test("edits after giving the name back are asked about, not dropped", () => {
  openSetup("beta");
  useDifferentName();
  startNewSetup("ada");
  assert.equal(wizard.handle, "", "the draft holds the setup without its name");

  openSetup("beta");
  useDifferentName();
  wizard.handle = "gamma";
  wizard.title = "Edited";
  save();
  assert.equal(readDraft("ada", "beta")?.entries.title, "Title of beta");
  startNewSetup("ada");
  assert.equal(wizard.title, "Edited");
  assert.equal(leaving.ask?.lost, "the latest entries");
  leaving.ask?.go();
  assert.equal(wizard.title, "");
  assert.equal(readDraft("ada", "beta")?.entries.title, "Title of beta");
});

test("what is typed on the name step is asked about", () => {
  wizard.title = "Typed";
  startNewSetup("ada");
  assert.equal(leaving.ask?.lost, "the latest entries");
  assert.equal(wizard.title, "Typed");
});

test("resuming a setup by its name asks only where something else was entered", async () => {
  openSetup("beta");
  useDifferentName();
  resetWizard();
  wizard.handle = "beta";
  let resumed: Promise<void> | undefined;
  const resume = () => void (resumed = resumeDraft("ada", "beta"));
  const before = currentSetup();
  leaveForDraft("ada", "beta", resume, true);
  await resumed;
  assert.equal(wizard.title, "Title of beta");
  assert.equal(wizard.id, readDraft("ada", "beta")?.id);
  // The name step checks the name again when the setup changes.
  assert.ok(currentSetup() > before);

  resetWizard();
  wizard.handle = "beta";
  wizard.title = "Typed";
  resumed = undefined;
  leaveForDraft("ada", "beta", resume, true);
  assert.equal(resumed, undefined);
  assert.equal(leaving.ask?.lost, "the latest entries");
});

test("picked files are asked about until the pages read from them are kept", () => {
  openSetup("beta");
  wizard.files = [file];
  startNewSetup("ada");
  assert.equal(leaving.ask?.lost, "the picked files");

  wizard.candidates = [page("page-1"), page("page-2", false)];
  wizard.uploadKey = uploadKeyOf(wizard.files, "");
  startNewSetup("ada");
  assert.equal(leaving.ask?.lost, "the picked files and the choice of pages");

  wizard.images = [image("img/01.jpg")];
  wizard.imageCandidates = ["page-1"];
  wizard.imagesUpload = wizard.uploadKey;
  save();
  wizard.candidates = [page("page-1"), page("page-2")];
  startNewSetup("ada");
  assert.equal(
    leaving.ask?.lost,
    "the picked files and the choice of pages",
    "a choice changed since",
  );

  wizard.candidates = [page("page-1"), page("page-2", false)];
  startNewSetup("ada");
  assert.equal(leaving.ask, null);
  assert.equal(wizard.handle, "");
});

test("page images the browser did not store are asked about", () => {
  openSetup("beta");
  wizard.images = [image("img/01.jpg")];
  save();
  draftStatus.imagesError = "quota exceeded";
  startNewSetup("ada");
  assert.equal(leaving.ask?.lost, "the page images");
  assert.equal(wizard.images.length, 1);
});

test("resuming the setup the wizard still holds keeps its files", async () => {
  openSetup("beta");
  wizard.files = [file];
  let resumed: Promise<void> | undefined;
  leaveForDraft("ada", "beta", () => {
    resumed = resumeDraft("ada", "beta");
  });
  await resumed;
  assert.equal(leaving.ask, null);
  assert.equal(wizard.files.length, 1);
});

/** The registry, answering each request with `answer`; returns the requests. */
function registry(
  t: TestContext,
  answer: (method: string, body: Record<string, string>) => Response,
) {
  const requests: [method: string, body: Record<string, string>][] = [];
  t.mock.method(globalThis, "fetch", async (_: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = JSON.parse(String(init?.body ?? "{}"));
    requests.push([method, body]);
    return answer(method, body);
  });
  return requests;
}
const json = (body: object, status = 200) =>
  new Response(JSON.stringify(body), { status });

test("a name that could not be given back is reserved again under its token", async (t) => {
  let answers = true;
  const requests = registry(t, (method, body) => {
    if (!answers) throw new TypeError("Failed to fetch");
    return method === "POST"
      ? json({ claim_token: body.claim_token, expires_at: "2099-01-01" }, 201)
      : json({});
  });
  const held = await reserveName("ada", "beta");
  assert.ok("token" in held);
  answers = false;
  assert.equal(await giveNameBack("ada", { name: "beta", ...held }), false);
  assert.equal(heldToken("ada", "beta"), held.token);
  answers = true;
  const again = await reserveName("ada", "beta");
  assert.ok("token" in again && again.token === held.token);
  assert.equal(await giveNameBack("ada", { name: "beta", ...held }), true);
  assert.equal(heldToken("ada", "beta"), null);
  assert.equal(requests.length, 4);
});

test("a name refused is not kept", async (t) => {
  registry(t, () => json({ error: "taken" }, 409));
  assert.deepEqual(await reserveName("ada", "beta"), { error: "taken" });
  assert.equal(heldToken("ada", "beta"), null);
});

test("a hold is extended once half of it has passed", async (t) => {
  const requests = registry(t, (_, body) =>
    json({ claim_token: body.claim_token, expires_at: "2099-02-02" }, 201),
  );
  openSetup("beta");
  await extendHold("ada", wizard);
  assert.equal(requests.length, 0);
  const soon = new Date(Date.now() + 60_000).toISOString();
  wizard.claim = { name: "beta", token: "t", expiresAt: soon };
  save();
  await extendHold("ada", wizard);
  assert.equal(wizard.claim?.expiresAt, "2099-02-02");
  assert.equal(readDraft("ada", "beta")?.claim?.expiresAt, "2099-02-02");
  assert.equal(requests.length, 1);
});

test("a name given back while its hold is extended is given back again", async (t) => {
  openSetup("beta");
  wizard.claim = { name: "beta", token: "t", expiresAt: "2020-01-01" };
  save();
  const requests = registry(t, (_, body) => {
    wizard.claim = null;
    return json({ claim_token: body.claim_token, expires_at: "2099" }, 201);
  });
  await extendHold("ada", wizard);
  assert.equal(wizard.claim, null);
  assert.deepEqual(
    requests.map(([method]) => method),
    ["POST", "DELETE"],
  );
});

const committedRepo = {
  owner: "ada",
  name: "beta",
  full_name: "ada/beta",
  html_url: "",
  id: 7,
  committed: true,
};

test("a committed campaign that is registered already is not discarded", async (t) => {
  openSetup("beta");
  wizard.repo = committedRepo;
  save();
  registry(t, () => json({ name: "beta", status: "active", repo_id: 7 }));
  assert.equal(await discardSetup("ada", draftSnapshot()), false);
  assert.match(discardedRelease.note ?? "", /already works/);
  assert.equal(readDraft("ada", "beta")?.claim?.registered, true);
});

test("a committed campaign is not discarded while the registry does not answer", async (t) => {
  openSetup("beta");
  wizard.repo = committedRepo;
  save();
  registry(t, () => {
    throw new TypeError("Failed to fetch");
  });
  assert.equal(await discardSetup("ada", draftSnapshot()), false);
  assert.match(discardedRelease.note ?? "", /not discarded/);
  assert.ok(readDraft("ada", "beta"));
});

test("a committed campaign without a registered name is discarded", async (t) => {
  openSetup("beta");
  wizard.repo = committedRepo;
  save();
  registry(t, () => json({ name: "beta", status: "pending", repo_id: null }));
  assert.equal(await discardSetup("ada", draftSnapshot()), true);
  assert.equal(readDraft("ada", "beta"), null);
});

test("a name reserved again waits for its release", async (t) => {
  let answer!: () => void;
  const slow = new Promise<void>((resolve) => (answer = resolve));
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, init?: RequestInit) => {
    const { claim_token } = JSON.parse(String(init?.body));
    if (init?.method === "DELETE") await slow;
    asked.push(`${init?.method} ${claim_token}`);
    return json({ claim_token, expires_at: "2099-01-01" });
  });
  const release = giveNameBack("ada", { name: "beta", token: "t" });
  const again = reserveName("ada", "beta");
  answer();
  assert.equal(await release, true);
  const held = await again;
  assert.ok("token" in held && held.token !== "t");
  assert.deepEqual(asked, ["DELETE t", `POST ${held.token}`]);
  assert.equal(heldToken("ada", "beta"), held.token);
});

test("discarding a setup leaves a later one of the same name", async (t) => {
  openSetup("beta");
  const old = draftSnapshot();
  discardDraft("ada", "beta", old.id);
  resetWizard();
  openSetup("beta");
  wizard.claim = { name: "beta", token: "later", expiresAt: "2099-01-01" };
  save();
  const requests = registry(t, () => json({}));
  assert.equal(await discardSetup("ada", old), true);
  assert.equal(readDraft("ada", "beta")?.claim?.token, "later");
  assert.deepEqual(requests, [["DELETE", { claim_token: "t" }]]);
});
