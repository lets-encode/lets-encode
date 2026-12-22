import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  DRAFT_VERSION,
  discardDraft,
  draftDivisionOverride,
  draftRepo,
  parseDraft,
  readDraft,
  resumableDrafts,
  resumeStep,
  writeDraft,
  type DraftEntries,
  type WizardDraft,
} from "../wizard-draft.ts";
import { emptySourceMetadata } from "../source-metadata.ts";

// The module reads the global `localStorage`, absent outside a browser.
function installStorage(): Map<string, string> {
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
  return items;
}

let items: Map<string, string>;
beforeEach(() => {
  items = installStorage();
});

const entries = (over: Partial<DraftEntries> = {}): DraftEntries => ({
  step: "source",
  title: "Symphony No. 9",
  description: "",
  license: "CC0-1.0",
  iiifManifestUrl: "",
  copyrightAccepted: true,
  imagePaths: ["img/01.jpg"],
  encodings: [],
  source: emptySourceMetadata(),
  pieces: [],
  preparation: "measure-detection",
  ...over,
});

const draft = (over: Partial<WizardDraft> = {}): WizardDraft => ({
  version: DRAFT_VERSION,
  owner: "ada",
  handle: "symphony-9",
  updatedAt: "2026-07-28T10:00:00.000Z",
  claim: null,
  repo: null,
  entries: entries(),
  ...over,
});

test("stores a draft under its account and campaign name and reads it back", () => {
  assert.equal(writeDraft(draft()), null);
  assert.deepEqual([...items.keys()], ["lets-encode:setup:ada/symphony-9"]);
  assert.deepEqual(readDraft("ada", "symphony-9"), draft());
  const onTasks = draft({
    entries: entries({
      step: "tasks",
      reviews: 2,
      selfReview: true,
    }),
  });
  assert.equal(writeDraft(onTasks), null);
  assert.deepEqual(readDraft("ada", "symphony-9"), onTasks);
  assert.equal(writeDraft(draft()), null);
  assert.equal(readDraft("ada", "other"), null);
  assert.equal(readDraft("grace", "symphony-9"), null);
});

test("rejects records that are unreadable, of another version, or incomplete", () => {
  const withEntries = (over: Record<string, unknown>) =>
    JSON.stringify({ ...draft(), entries: { ...entries(), ...over } });
  const cases: Array<[string, string | null]> = [
    ["missing", null],
    ["not JSON", "not json"],
    ["not an object", '"a string"'],
    [
      "another version",
      JSON.stringify({ ...draft(), version: DRAFT_VERSION + 1 }),
    ],
    ["empty handle", JSON.stringify({ ...draft(), handle: "" })],
    // A record without its entries cannot be continued, so it is not a record.
    ["no entries", JSON.stringify({ ...draft(), entries: undefined })],
    ["pieces not a list", withEntries({ pieces: "one" })],
    // Corrupted scalar fields: a step outside the wizard's, and non-strings
    // where the wizard stores strings.
    ["unknown step", withEntries({ step: "no-such-step" })],
    ["numeric title", withEntries({ title: 7 })],
    ["null license", withEntries({ license: null })],
  ];
  for (const [label, text] of cases) {
    assert.equal(parseDraft(text), null, label);
  }
});

test("lists the signed-in account’s unfinished setups, most recently changed first", () => {
  writeDraft(draft({ handle: "older", updatedAt: "2026-07-01T00:00:00.000Z" }));
  writeDraft(draft({ handle: "newer", updatedAt: "2026-07-27T00:00:00.000Z" }));
  writeDraft(draft({ handle: "someone-elses", owner: "grace" }));
  assert.deepEqual(
    resumableDrafts("ada").map((d) => d.handle),
    ["newer", "older"],
  );
  assert.deepEqual(
    resumableDrafts("grace").map((d) => d.handle),
    ["someone-elses"],
  );
});

test("moves a setup stored under its name alone to the account's key", () => {
  items.set("lets-encode:setup:symphony-9", JSON.stringify(draft()));
  items.set(
    "lets-encode:setup:other",
    JSON.stringify(draft({ handle: "other", owner: "grace" })),
  );
  assert.deepEqual(
    resumableDrafts("ada").map((d) => d.handle),
    ["symphony-9"],
  );
  assert.deepEqual(readDraft("ada", "symphony-9"), draft());
  assert.equal(items.has("lets-encode:setup:symphony-9"), false);
  // Another account's record is left for that account to move.
  assert.equal(items.has("lets-encode:setup:other"), true);
});

test("a finished setup leaves nothing to continue", () => {
  // The wizard discards the record once the campaign is committed, so there is
  // no trace of it here afterwards.
  writeDraft(draft());
  discardDraft("ada", "symphony-9");
  assert.equal(readDraft("ada", "symphony-9"), null);
  assert.deepEqual(resumableDrafts("ada"), []);
  assert.deepEqual([...items.keys()], []);
});

test("reports the browser refusing a write rather than throwing", () => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      length: 0,
      key: () => null,
      getItem: () => null,
      setItem: () => {
        throw new Error("quota exceeded");
      },
      removeItem: () => {},
    },
  });
  assert.equal(writeDraft(draft()), "quota exceeded");
});

test("a draft carries the division override 'page' or none", () => {
  assert.equal(draftDivisionOverride(entries()), null);
  assert.equal(
    draftDivisionOverride(entries({ divisionOverride: "page" })),
    "page",
  );
  // Older drafts stored the division itself.
  for (const division of ["segment", "page"]) {
    const stored = JSON.stringify(
      draft({ entries: { ...entries(), division } as DraftEntries }),
    );
    const read = parseDraft(stored);
    assert.ok(read?.entries);
    assert.equal(draftDivisionOverride(read.entries), null);
  }
});

const repo = {
  owner: "ada",
  name: "symphony-9",
  full_name: "ada/symphony-9",
  html_url: "https://github.com/ada/symphony-9",
  id: 9,
};

test("a draft keeps whether its campaign is committed, and reads a registered name as committed", () => {
  writeDraft(draft({ repo: { ...repo, committed: true } }));
  const read = readDraft("ada", "symphony-9");
  assert.ok(read);
  assert.equal(draftRepo(read)?.committed, true);
  // Drafts stored without the field.
  assert.equal(draftRepo(draft()), null);
  assert.deepEqual(draftRepo(draft({ repo })), repo);
  const claim = { name: "symphony-9", token: "t" };
  assert.deepEqual(draftRepo(draft({ repo, claim })), repo);
  assert.equal(
    draftRepo(draft({ repo, claim: { ...claim, registered: true } }))
      ?.committed,
    true,
  );
});

test("a committed setup is continued on the last step, with or without its images", () => {
  const committed = draft({
    repo: { ...repo, committed: true },
    entries: entries({ step: "pieces" }),
  });
  assert.equal(resumeStep(committed, false), "preparation");
  assert.equal(resumeStep(committed, true), "preparation");
});

test("an uncommitted setup is continued where it was left, or on the upload step without its pages", () => {
  const left = (step: DraftEntries["step"]) =>
    draft({ repo, entries: entries({ step }) });
  assert.equal(resumeStep(left("pieces"), false), "pieces");
  assert.equal(resumeStep(left("pages"), false), "upload");
  assert.equal(resumeStep(left("pieces"), true), "upload");
});
