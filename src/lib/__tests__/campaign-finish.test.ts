// Creating the campaign of a setup: what becomes of it when the wizard goes on
// to something else, when the setup is discarded in another tab, and when a
// step fails (campaign-finish.svelte.ts).

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fakeForge } from "./fake-forge.ts";
import type { PageImage } from "../prepare-images.ts";

const browser = globalThis as unknown as Record<string, unknown>;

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
browser.location = { origin: "https://le.test", host: "le.test" };
browser.addEventListener = () => {};
browser.removeEventListener = () => {};
browser.createImageBitmap = async () => ({
  width: 1000,
  height: 1400,
  close() {},
});
browser.FileReader = class {
  result = "data:image/jpeg;base64,AAAA";
  onload?: () => void;
  readAsDataURL() {
    queueMicrotask(() => this.onload?.());
  }
};
browser.Image = class {
  naturalWidth = 1000;
  naturalHeight = 1400;
  onload?: () => void;
  set src(_: string) {
    queueMicrotask(() => this.onload?.());
  }
};

// What was asked of GitHub and the registry, in order. `during` runs while
// the named one is under way.
const asked: string[] = [];
const released: string[] = [];
let during: Record<string, () => unknown> = {};
let configCommitted = false;
let waited = () => {};
async function ask(what: string): Promise<void> {
  asked.push(what);
  await during[what]?.();
}

browser.forge = fakeForge({
  getRepoFile: async (_owner, _repo, path) =>
    path === "config.yaml" ? (configCommitted ? "x" : null) : "text",
  getRepoInfo: async () => null,
  createRepoFromTemplate: async ({ owner, name }) => {
    await ask("create");
    return {
      owner: { login: owner },
      name,
      full_name: `${owner}/${name}`,
      html_url: "",
      id: 7,
    } as never;
  },
  waitForRepoContents: async () => {
    waited();
    return "";
  },
  ensureAutomationPolicy: async () => {},
  getRepoHead: async () => ({ sha: "h" }) as never,
  commitFiles: async () => {
    await ask("commit");
    configCommitted = true;
    return "c";
  },
  setRepoTopics: async () => {
    await ask("list");
  },
});
let claimStatus = 201;
// The repository the registry holds "beta" for; null while it is not registered.
let registeredTo: number | null = null;
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? "{}"));
  const what = String(url).split("/registry/")[1];
  if (init?.method === "POST") await ask(what);
  else if (init?.method === "DELETE") released.push(body.claim_token);
  else
    return new Response(
      JSON.stringify({
        status: registeredTo === null ? "free" : "active",
        repo_id: registeredTo,
      }),
    );
  return new Response(
    JSON.stringify({ claim_token: body.claim_token, expires_at: "2099-02-02" }),
    { status: what === "claim" ? claimStatus : 200 },
  );
}) as typeof fetch;

await import("./svelte-modules.ts");
const { auth } = await import("../auth.svelte.ts");
const { openFinisher } = await import("../campaign-finish.svelte.ts");
const { createdElsewhere, creationOf, stoppedUnseen } =
  await import("../campaign-creations.svelte.ts");
const { emptySourceMetadata } = await import("../source-metadata.ts");
const { heldToken } = await import("../campaign-resolve.ts");
const { discardDraft, readDraft } = await import("../wizard-draft.ts");
const {
  applyDraft,
  discardSetup,
  draftSnapshot,
  draftStatus,
  goToStep,
  otherDraft,
  resetWizard,
  saveDraft,
  startNewSetup,
  updateSetup,
  wizard,
} = await import("../wizard.svelte.ts");

const committedRepo = {
  owner: "ada",
  name: "beta",
  full_name: "ada/beta",
  html_url: "",
  id: 7,
  committed: true,
};

const visited = () => (browser.visited ??= []) as string[];

/** The setup "beta" on its last step, one recognised piece on one page. */
beforeEach(() => {
  items.clear();
  asked.length = 0;
  released.length = 0;
  registeredTo = null;
  during = {};
  waited = () => {};
  configCommitted = false;
  claimStatus = 201;
  createdElsewhere.length = 0;
  visited().length = 0;
  Object.assign(auth, {
    token: "session",
    user: { login: "ada", id: 1 },
    status: "authenticated",
  });
  resetWizard();
  wizard.handle = "beta";
  wizard.title = "Beta";
  // A token of its own per test, as each is another reservation.
  wizard.claim = {
    name: "beta",
    token: `t${Math.random()}`,
    expiresAt: "2099-01-01T00:00:00Z",
  };
  wizard.images = [
    { path: "sources/img/1.jpg", blob: new Blob(["a"]) } as PageImage,
  ];
  wizard.preparation = "omr-instruments";
  wizard.pieces = [
    {
      id: "piece-1",
      meta: { ...emptySourceMetadata(), title: "x" },
      zones: [{ surface: 0, ulx: 0, uly: 0, lrx: 1000, lry: 1400 }],
    } as never,
  ];
  goToStep("preparation");
  saveDraft("ada", draftSnapshot());
});

const creation = openFinisher;

test("a creation on screen opens the campaign and empties the wizard", async () => {
  const beta = creation();
  beta.show();
  await beta.run();
  assert.equal(beta.error, null);
  assert.deepEqual(asked, ["claim", "create", "commit", "register", "list"]);
  assert.deepEqual(visited(), ["/beta"]);
  assert.equal(wizard.handle, "");
  assert.equal(readDraft("ada", "beta"), null);
  assert.equal(heldToken("ada", "beta"), null);
  assert.equal(creationOf(beta.id), undefined);
});

for (const left of ["claim", "create", "commit", "register", "list"])
  test(`a creation goes on when another setup is opened during "${left}"`, async () => {
    const beta = creation();
    const hide = beta.show();
    during[left] = () => {
      hide();
      startNewSetup("ada", "gamma");
      wizard.title = "Gamma";
    };
    await beta.run();
    assert.equal(beta.error, null);
    assert.deepEqual(asked, ["claim", "create", "commit", "register", "list"]);
    assert.equal(readDraft("ada", "beta"), null);
    assert.deepEqual([...createdElsewhere], [{ name: "beta", title: "Beta" }]);
    assert.deepEqual(visited(), []);
    assert.equal(wizard.title, "Gamma");
    assert.equal(wizard.repo, null);
  });

test("a setup discarded in another tab does not go live, however often it is tried", async () => {
  const beta = creation();
  beta.show();
  discardDraft("ada", "beta", wizard.id);
  for (let i = 0; i < 2; i++) {
    await beta.run();
    assert.deepEqual(asked, []);
    assert.match(beta.error ?? "", /discarded in another tab/);
    assert.equal(readDraft("ada", "beta"), null);
  }
});

test("a setup finished in another tab opens its campaign", async () => {
  const beta = creation();
  beta.show();
  wizard.repo = committedRepo;
  configCommitted = true;
  registeredTo = 7;
  discardDraft("ada", "beta", wizard.id);
  await beta.run();
  assert.equal(beta.error, null);
  assert.deepEqual(visited(), ["/beta"]);
});

test("a creation that stops after the wizard was left is reported, and goes on where it stopped", async () => {
  const beta = creation();
  const { images, pieces, preparation } = wizard;
  const hide = beta.show();
  during.commit = () => {
    hide();
    startNewSetup("ada", "gamma");
    throw new Error("GitHub did not answer");
  };
  await beta.run();
  assert.deepEqual(stoppedUnseen(), [beta]);
  assert.match(beta.problem, /GitHub did not answer\. Resume the setup/);
  const draft = readDraft("ada", "beta")!;
  assert.equal(draft.repo?.id, 7);

  during = {};
  resetWizard();
  wizard.handle = "beta";
  Object.assign(wizard, { title: "Beta", images, pieces, preparation });
  wizard.repo = draft.repo;
  wizard.claim = draft.claim;
  wizard.id = draft.id;
  const again = creation();
  assert.equal(again, beta);
  again.show();
  assert.deepEqual(stoppedUnseen(), []);
  asked.length = 0;
  await again.run();
  assert.equal(again.error, null);
  assert.deepEqual(asked, ["claim", "commit", "register", "list"]);
});

test("a name taken meanwhile stops the creation before its repository", async () => {
  claimStatus = 409;
  const beta = creation();
  beta.show();
  await beta.run();
  assert.deepEqual(asked, ["claim"]);
  assert.match(beta.error ?? "", /taken by another campaign/);
  assert.equal(wizard.repo, null);
});

test("a stopped creation is not kept for other pages", async () => {
  const beta = creation();
  beta.show();
  during.commit = () => {
    throw new Error("GitHub did not answer");
  };
  await beta.run();
  assert.equal(creation(), beta);
  wizard.images = [
    { path: "sources/img/1.jpg", blob: new Blob(["other"]) } as PageImage,
  ];
  assert.notEqual(creation(), beta);
});

test("a kept creation is not taken for another setup of the same name", () => {
  const beta = creation();
  assert.equal(creation(), beta);
  wizard.id = "another";
  assert.notEqual(creation(), beta);
});

// The setup open in a second tab as well: the same browser storage, everything
// else its own.
const other = {
  ...(await import("../wizard.svelte.ts?tab=2" as "../wizard.svelte.ts")),
  ...(await import(
    "../campaign-finish.svelte.ts?tab=2" as "../campaign-finish.svelte.ts"
  )),
};

test("a name is not taken off a setup another tab has changed since", async () => {
  openInOtherTab();
  updateSetup("ada", wizard.id, "beta", { repo: committedRepo });
  const stored = readDraft("ada", "beta");
  assert.equal(await other.dropName("ada"), false);
  assert.deepEqual(readDraft("ada", "beta"), stored);
});

test("a setup renamed while another tab goes on with it is another setup", async () => {
  openInOtherTab();
  assert.equal(await other.dropName("ada"), true);
  // This tab resumes the setup without its name, and reserves that again.
  applyDraft(readDraft("ada", "beta")!, wizard.images);
  wizard.claim = { name: "beta", token: "again", expiresAt: "2099-01-01" };
  saveDraft("ada", draftSnapshot());
  const claim = { name: "gamma", token: "g", expiresAt: "2099-01-01" };
  Object.assign(other.wizard, { handle: "gamma", claim });
  other.saveDraft("ada", other.draftSnapshot());
  const [beta, gamma] = ["beta", "gamma"].map((name) => readDraft("ada", name));
  assert.equal(beta?.claim?.token, "again");
  assert.equal(gamma?.id, other.wizard.id);
  assert.notEqual(gamma?.id, beta?.id);
  // An edit is saved on both.
  other.wizard.title = "Gamma";
  other.saveDraft("ada", other.draftSnapshot());
  assert.equal(readDraft("ada", "gamma")?.entries.title, "Gamma");
});

test("a setup renamed in two tabs keeps the entries stored first", async () => {
  openInOtherTab();
  assert.equal(await other.dropName("ada"), true);
  const claim = { name: "gamma", token: "g", expiresAt: "2099-01-01" };
  Object.assign(other.wizard, { handle: "gamma", claim, title: "Newer" });
  other.saveDraft("ada", other.draftSnapshot());
  Object.assign(wizard, { handle: "gamma", claim, title: "Older" });
  assert.ok(otherDraft("ada", "gamma"));
  saveDraft("ada", draftSnapshot());
  assert.match(draftStatus.saveError ?? "", /changed in another tab/);
  assert.equal(readDraft("ada", "gamma")?.entries.title, "Newer");
});

const { auth: otherAuth } = await import(
  "../auth.svelte.ts?tab=2" as "../auth.svelte.ts"
);

/** Open the stored setup in the second tab, which then saves an edit. */
function openInOtherTab() {
  const draft = readDraft("ada", "beta")!;
  Object.assign(otherAuth, { ...auth });
  other.applyDraft(draft, wizard.images);
  other.goToStep("preparation");
  other.wizard.description = "edited in the other tab";
  other.saveDraft("ada", other.draftSnapshot());
  assert.equal(other.draftStatus.saveError, null);
}
const discardInOtherTab = () =>
  other.discardSetup("ada", other.draftSnapshot());

for (const step of ["claim", "create", "commit", "register", "list"])
  test(`a second tab does not discard, rename or create a setup during "${step}"`, async () => {
    const beta = creation();
    beta.show();
    openInOtherTab();
    // Collected here, since the creation would take a failed check for a
    // failed request.
    const tried: unknown[] = [];
    during[step] = async () => {
      during = {};
      tried.push(await discardInOtherTab(), other.discardedRelease.note);
      tried.push(await other.dropName("ada"));
      const second = other.openFinisher();
      await second.run();
      tried.push(second.error);
    };
    await beta.run();
    assert.deepEqual(tried, [
      false,
      "The setup was not discarded: its campaign is being created.",
      false,
      "Could not finish the campaign: the setup is in use in another tab.",
    ]);
    assert.equal(beta.error, null);
    assert.deepEqual(asked, ["claim", "create", "commit", "register", "list"]);
    assert.deepEqual(released, []);
    assert.equal(readDraft("ada", "beta"), null);
  });

test("what a creation reached is recorded on a setup another tab saved last", async () => {
  const beta = creation();
  beta.show();
  openInOtherTab();
  during.list = () => {
    throw new Error("GitHub did not answer");
  };
  await beta.run();
  const stored = readDraft("ada", "beta")!;
  assert.equal(stored.repo?.committed, true);
  assert.equal(stored.claim?.registered, true);
  assert.equal(stored.entries.description, "edited in the other tab");
  // The other tab has not read that, and neither overwrites nor discards it.
  other.saveDraft("ada", other.draftSnapshot());
  assert.deepEqual(readDraft("ada", "beta"), stored);
  assert.equal(await discardInOtherTab(), false);
  assert.match(other.discardedRelease.note ?? "", /already works/);
  // Its own creation goes on from there.
  asked.length = 0;
  during = {};
  const second = other.openFinisher();
  second.show();
  await second.run();
  assert.equal(second.error, null);
  assert.deepEqual(asked, ["register", "list"]);
});

test("no creation starts while another tab discards the setup", async (t) => {
  wizard.repo = committedRepo;
  saveDraft("ada", draftSnapshot());
  openInOtherTab();
  let answer!: () => void;
  const slow = new Promise<void>((resolve) => (answer = resolve));
  const { fetch } = globalThis;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string, init?: RequestInit) => {
      if (!init?.method) await slow;
      return fetch(url, init);
    },
  );
  const discarded = discardInOtherTab();
  const beta = creation();
  beta.show();
  await beta.run();
  assert.match(beta.error ?? "", /in use in another tab/);
  answer();
  assert.equal(await discarded, true);
  await beta.run();
  assert.match(beta.error ?? "", /discarded in another tab/);
  assert.deepEqual(asked, []);
});

test("a setup discarded for a new one under the same reservation does not go live", async () => {
  openInOtherTab();
  // The name could not be given back, so the new setup holds it under the
  // token kept for it.
  const claim = { ...other.wizard.claim! };
  discardDraft("ada", "beta", other.wizard.id);
  other.resetWizard();
  other.wizard.handle = "beta";
  other.wizard.title = "New";
  other.wizard.claim = claim;
  other.goToStep("upload");
  other.saveDraft("ada", other.draftSnapshot());
  const beta = creation();
  beta.show();
  await beta.run();
  assert.deepEqual(asked, []);
  assert.match(beta.error ?? "", /discarded in another tab/);
  assert.equal(await discardSetup("ada", draftSnapshot()), true);
  assert.equal(readDraft("ada", "beta")?.entries.title, "New");
  assert.deepEqual(released, []);
});

test("a setup whose record is another one's before Create does not go live", async () => {
  const beta = creation();
  beta.show();
  discardDraft("ada", "beta", wizard.id);
  other.resetWizard();
  other.wizard.handle = "beta";
  other.wizard.title = "New";
  other.wizard.claim = {
    name: "beta",
    token: "new",
    expiresAt: "2099-01-01T00:00:00Z",
  };
  other.goToStep("upload");
  other.saveDraft("ada", other.draftSnapshot());
  await beta.run();
  assert.deepEqual(asked, []);
  assert.match(beta.error ?? "", /discarded in another tab/);
  assert.equal(readDraft("ada", "beta")?.entries.title, "New");
});

test("a setup whose name another tab gave back does not go live", async () => {
  openInOtherTab();
  assert.equal(await other.dropName("ada"), true);
  const beta = creation();
  beta.show();
  await beta.run();
  assert.deepEqual(asked, []);
  assert.match(beta.error ?? "", /renamed/);
});

test("a commit whose answer was lost is recorded once it is found", async () => {
  const beta = creation();
  beta.show();
  during.commit = () => {
    configCommitted = true;
    throw new Error("the answer was lost");
  };
  await beta.run();
  assert.equal(readDraft("ada", "beta")?.repo?.committed, undefined);
  waited = () => {
    throw new Error("GitHub did not answer");
  };
  await beta.run();
  assert.match(beta.error ?? "", /did not answer/);
  assert.equal(readDraft("ada", "beta")?.repo?.committed, true);
  assert.equal(wizard.repo?.committed, true);
});
