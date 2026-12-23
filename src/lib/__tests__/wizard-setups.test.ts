// Replacing the setup open in the wizard: at once where its draft holds all of
// it, else after the question in `leaving` (wizard.svelte.ts).

import "./svelte-modules.ts";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import type { PageChoice } from "../wizard.svelte.ts";
import type { PageImage } from "../prepare-images.ts";

const {
  currentSetup,
  draftSnapshot,
  draftStatus,
  goToStep,
  isOpenSetup,
  leaveForDraft,
  leaving,
  resetWizard,
  resumeDraft,
  saveDraft,
  startNewSetup,
  uploadKeyOf,
  wizard,
} = await import("../wizard.svelte.ts");
const { readDraft } = await import("../wizard-draft.ts");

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
  assert.equal(isOpenSetup("beta"), true);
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
