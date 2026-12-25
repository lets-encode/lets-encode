// Shared state for the campaign onboarding wizard. The wizard spans several
// screens but is one flow: a step index plus the values collected so far live
// here, so a step can read what earlier steps gathered without prop-threading.
//
// Everything is held in the browser until the final step, which creates the
// campaign repository and commits the campaign into it. `repo` records the
// repository once that step has created it, so a retry reuses it.
//
// What is collected is also mirrored into the browser's storage as a draft, so a
// setup that is interrupted can be continued; see wizard-draft.ts.

import type { Preparation } from "./campaign-init.ts";
import type {
  EncodingSource,
  PageCandidate,
  PageImage,
} from "./prepare-images.ts";
import { emptySourceMetadata, type SourceMetadata } from "./source-metadata.ts";
import type { Piece } from "./pieces.ts";
import { DEFAULT_LICENSE } from "./licenses.ts";
import { shortId } from "./util.ts";
import {
  DRAFT_VERSION,
  discardDraft,
  readDraft,
  resumeStep,
  writeDraft,
  type DraftEntries,
  withSetup,
  type WizardDraft,
} from "./wizard-draft.ts";
import { readDraftImages, storeDraftImages } from "./draft-images.ts";
import {
  claimName,
  giveNameBack,
  isRegistered,
  releaseClaim,
  releaseFailedNote,
} from "./campaign-resolve.ts";
import { forgetCreation } from "./campaign-creations.svelte.ts";

/** The wizard's steps, in order. Drives navigation and the progress header. */
export const WIZARD_STEPS = [
  { id: "name", label: "Name" },
  { id: "license", label: "Licence" },
  { id: "tasks", label: "Reviews" },
  { id: "upload", label: "Upload" },
  { id: "pages", label: "Pages" },
  { id: "source", label: "Source" },
  { id: "pieces", label: "Pieces" },
  { id: "preparation", label: "Preparation" },
] as const;

export type WizardStepId = (typeof WIZARD_STEPS)[number]["id"];

/** Character limit on the campaign description. */
export const MAX_DESCRIPTION_LENGTH = 300;

/**
 * The campaign's name, held in the slug registry from the name step onwards. It
 * is the single source of the name: the repository is created under it and it is
 * registered under the same value, so the repo name and the slug cannot diverge.
 */
export interface WizardClaim {
  name: string;
  /** The right to register this name, or to give it back. */
  token: string;
  /** When the hold runs out (ISO time). */
  expiresAt: string;
  /** The name is registered to the campaign's repository. */
  registered?: boolean;
}

/** A page the upload offers, with whether the pages step keeps it. */
export interface PageChoice extends PageCandidate {
  include: boolean;
}

/** The campaign repository, once the final step has created it. */
export interface WizardRepo {
  owner: string;
  name: string;
  full_name: string;
  html_url: string;
  id: number;
  /** The campaign is committed into it: the setup's entries are fixed. */
  committed?: boolean;
}

/**
 * What the organiser confirms before their upload is committed. Versioned so a
 * campaign can record which wording was agreed to.
 */
export const COPYRIGHT_ACKNOWLEDGEMENT = {
  version: "1",
  text: "I have the right to publish these materials, and/or they are in the public domain.",
} as const;

export const wizard = $state<{
  /** The id its record is stored with (WizardDraft). */
  id: string;
  step: WizardStepId;
  /**
   * The campaign's name: repo name, registry slug and address at once. Editable
   * until the name step holds it in the registry, after which `claim` carries it
   * and this only mirrors it.
   */
  handle: string;
  /** The held name, from the name step until the campaign is registered. */
  claim: WizardClaim | null;
  /** Human-readable label for the campaign. */
  title: string;
  /** Short statement of what the campaign sets out to encode. Optional. */
  description: string;
  /** SPDX id of the licence the encoding is published under. */
  license: string;
  /** Reviews per task; sets the review columns of the state table. 0, for test
      campaigns, completes a task with its accepted submission. */
  reviews: number;
  /** The encoder may review their own work; for test campaigns. Without effect
      at 0 reviews. */
  selfReview: boolean;
  /** Page images, PDFs and encodings picked in the upload step. */
  files: File[];
  /** A IIIF Presentation manifest whose canvases are fetched and committed. */
  iiifManifestUrl: string;
  copyrightAccepted: boolean;
  /**
   * Every page the upload offers, in the order they are to be committed, with
   * which of them the pages step keeps. A source is usually larger than the part
   * of it a campaign encodes, so this holds previews only — the pages kept are
   * fetched at committing size by the pages step.
   */
  candidates: PageChoice[];
  /**
   * What `candidates` was prepared from, so returning to the upload step and
   * continuing again does not read a long source a second time.
   */
  uploadKey: string;
  repo: WizardRepo | null;
  /**
   * The page images the pages step prepared at committing size, kept with
   * their bytes: later steps display them, the final step commits them, and a
   * PDF's rendered pages exist nowhere else once that step has run.
   */
  images: PageImage[];
  /** The candidate each of `images` was prepared from, by id, in page order. */
  imageCandidates: string[];
  /** The `uploadKey` those candidates were read from; '' for a setup continued
      with its images. */
  imagesUpload: string;
  /**
   * Uploaded encodings, converted to MEI. Held in the browser until the final
   * step, which writes them at their piece paths alongside config and tables.
   */
  encodings: EncodingSource[];
  /** Whole-source metadata, copied into each piece's header at the end. */
  source: SourceMetadata;
  /** The works within the source; one MEI and one task group each. */
  pieces: Piece[];
  /** The `uploadKey` the pieces were set up for; '' for none. */
  piecesUpload: string;
  /** The pieces were set up again because the upload changed. */
  piecesRedone: boolean;
  /**
   * How the pieces without an uploaded encoding are prepared: measure boxes
   * detected when the campaign is finished, or staff and measure boxes
   * recognised in each piece's setup tasks with encoding starting from a
   * transcription.
   */
  preparation: Preparation;
}>({
  id: shortId(),
  step: "name",
  handle: "",
  claim: null,
  title: "",
  description: "",
  license: DEFAULT_LICENSE,
  reviews: 1,
  selfReview: false,
  files: [],
  iiifManifestUrl: "",
  copyrightAccepted: false,
  candidates: [],
  uploadKey: "",
  repo: null,
  images: [],
  imageCandidates: [],
  imagesUpload: "",
  encodings: [],
  source: emptySourceMetadata(),
  pieces: [],
  piecesUpload: "",
  piecesRedone: false,
  preparation: "measure-detection",
});

/** The most reviews per task the tasks step offers. */
export const MAX_REVIEWS = 3;

export const stepIndex = (id: WizardStepId) =>
  WIZARD_STEPS.findIndex((s) => s.id === id);

/**
 * Whether a step has nothing to do for this campaign, so navigation and the
 * step rail pass over it. The pages step exists to choose between the pages
 * an upload offers; a setup continued with the pages it kept earlier offers
 * none.
 */
export const isSkipped = (id: WizardStepId): boolean =>
  id === "pages" && wizard.candidates.length === 0;

/**
 * "N pieces · M pages uncovered": the pieces and how many pages no piece has
 * a region on yet.
 */
export function piecesSummary(): string {
  const count = `${wizard.pieces.length} piece${wizard.pieces.length === 1 ? "" : "s"}`;
  const marked = new Set(
    wizard.pieces.flatMap((p) => p.zones.map((z) => z.surface)),
  );
  const open = wizard.images.filter((_, i) => !marked.has(i)).length;
  return `${count} · ${open ? `${open} page${open === 1 ? "" : "s"} uncovered` : "all pages covered"}`;
}

/** Open a step; every move between steps goes through here. */
export function goToStep(id: WizardStepId): void {
  wizard.step = id;
  draftStatus.resumeNotice = null;
  leaving.ask = null;
}

/** Advance to the next step (passing over steps with nothing to do), if there is one. */
export function nextStep(): void {
  for (let i = stepIndex(wizard.step) + 1; i < WIZARD_STEPS.length; i++) {
    if (isSkipped(WIZARD_STEPS[i].id)) continue;
    goToStep(WIZARD_STEPS[i].id);
    break;
  }
}

/** Return to the previous step (passing over steps with nothing to do), if there is one. */
export function previousStep(): void {
  for (let i = stepIndex(wizard.step) - 1; i >= 0; i--) {
    if (isSkipped(WIZARD_STEPS[i].id)) continue;
    goToStep(WIZARD_STEPS[i].id);
    break;
  }
}

// Counts the setups put into the wizard: emptying it or continuing another
// setup starts a new one. A step's work that ends after that compares the
// count it started with, and leaves the new setup alone.
let setupCount = $state(0);
export const currentSetup = (): number => setupCount;

/** Discard everything collected and return to the first step. */
export function resetWizard(): void {
  setupCount++;
  wizard.id = shortId();
  savedHandle = null;
  storedHandle = null;
  storedAt = null;
  resetDraftStatus();
  wizard.step = "name";
  wizard.handle = "";
  wizard.claim = null;
  wizard.title = "";
  wizard.description = "";
  wizard.license = DEFAULT_LICENSE;
  wizard.reviews = 1;
  wizard.selfReview = false;
  wizard.files = [];
  wizard.iiifManifestUrl = "";
  wizard.copyrightAccepted = false;
  wizard.candidates = [];
  wizard.uploadKey = "";
  wizard.repo = null;
  wizard.images = [];
  wizard.imageCandidates = [];
  wizard.imagesUpload = "";
  wizard.encodings = [];
  wizard.source = emptySourceMetadata();
  wizard.pieces = [];
  wizard.piecesUpload = "";
  wizard.piecesRedone = false;
  wizard.preparation = "measure-detection";
}

/**
 * The question before another setup takes the place of the open one: what
 * would be lost, the confirming button's label and what it does. The wizard
 * frame asks it; null without a question.
 */
export const leaving = $state<{
  ask: { lost: string; confirm: string; go: () => void } | null;
}>({ ask: null });

/** Whether the draft stored for the open setup holds everything entered, or
    nothing was. With `butName`, a name typed so far does not count. */
function entriesKept(owner: string, butName: boolean): boolean {
  const now = draftSnapshot();
  const { step, title, description } = now.entries;
  if (savedHandle === null && step === "name" && !now.claim)
    return !title.trim() && !description.trim() && (butName || !now.handle);
  const stored = storedHandle ? readDraft(owner, storedHandle) : null;
  const text = ({ handle, claim, repo, entries }: DraftSnapshot) =>
    JSON.stringify([butName || handle.trim(), claim, repo, entries]);
  return stored !== null && text(stored) === text(now);
}

/** What emptying the wizard would lose, because no draft holds it; "" for
    nothing. */
function lostByLeaving(owner: string, butName: boolean): string {
  const { files, candidates, uploadKey, repo } = wizard;
  const lost: string[] = [];
  if (!entriesKept(owner, butName)) lost.push("the latest entries");
  // A committed campaign holds its pages.
  if (!repo?.committed) {
    const read =
      uploadKey === uploadKeyOf(files, wizard.iiifManifestUrl.trim());
    // The pages chosen are kept as images once the pages step has prepared
    // them in this order.
    const chosen = candidates.filter((page) => page.include);
    const pagesKept =
      !candidates.length ||
      (wizard.imagesUpload === uploadKey &&
        chosen.map((page) => page.id).join() === wizard.imageCandidates.join());
    if (files.length && !(read && pagesKept)) lost.push("the picked files");
    if (!pagesKept) lost.push("the choice of pages");
    if (draftStatus.imagesError && wizard.images.length)
      lost.push("the page images");
  }
  const last = lost.pop() ?? "";
  return lost.length ? `${lost.join(", ")} and ${last}` : last;
}

/** Let `go` replace the open setup, at once where its draft holds all of it,
    otherwise once the question in the wizard is answered. */
function leaveSetup(
  owner: string,
  confirm: string,
  go: () => void,
  butName = false,
): void {
  const lost = lostByLeaving(owner, butName);
  leaving.ask = lost ? { lost, confirm, go } : null;
  if (!lost) go();
}

/**
 * Open the wizard on an empty setup, with `name` filled in. The one open so far
 * stays as a draft; what the draft does not hold is asked about first
 * (`leaving`), with that setup still open.
 */
export function startNewSetup(owner: string, name = ""): void {
  leaveSetup(owner, "Start a new campaign", () => {
    resetWizard();
    wizard.handle = name;
  });
}

/**
 * Let `go` continue the setup stored under `handle` in place of the open one,
 * after the same question. `butName`: the open setup's name was only typed to
 * find the other one.
 */
export function leaveForDraft(
  owner: string,
  handle: string,
  go: () => void,
  butName = false,
): void {
  const stored = readDraft(owner, handle);
  if (stored && inWizard(stored)) {
    leaving.ask = null;
    go();
  } else leaveSetup(owner, "Resume the other setup", go, butName);
}

/** Whether this tab stored the record last, or has read it since. */
const isCurrent = (stored: WizardDraft): boolean =>
  storedHandle === stored.handle && storedAt === stored.updatedAt;

/** Whether the wizard holds the setup of this record as it was stored. */
const inWizard = (stored: WizardDraft): boolean =>
  isCurrent(stored) &&
  wizard.handle.trim() === stored.handle &&
  wizard.repo?.id === stored.repo?.id &&
  wizard.repo?.committed === stored.repo?.committed;

/** The record stored under `name` when it is not that of the open setup, or has
    been given that name in another tab. */
export function otherDraft(owner: string, name: string): WizardDraft | null {
  const stored = readDraft(owner, name);
  return stored?.id === wizard.id && savedHandle === name ? null : stored;
}

/** The name the setup in the wizard is stored under; "" while it is not. Another
    name can stand in the name field. */
export const openSetupName = (): string => savedHandle ?? "";

// ---------------------------------------------------------------------------
// Drafts: the wizard's entries mirrored into the browser, so an interrupted
// setup can be continued. See wizard-draft.ts for what a record holds.

/** Whether the setup's draft could be stored. Surfaced by the wizard frame. */
export const draftStatus = $state<{
  saveError: string | null;
  /** Why the page images could not be kept in the browser, if they could not. */
  imagesError: string | null;
  /** When the draft was last written, as epoch milliseconds. */
  savedAt: number | null;
  /** Why a continued setup opened where it did, when that needs saying. */
  resumeNotice: string | null;
}>({
  saveError: null,
  imagesError: null,
  savedAt: null,
  resumeNotice: null,
});

/** The note on the last setup discarded, or not: its name could not be given
    back, or its campaign exists. Shown with the drafts. */
export const discardedRelease = $state<{ note: string | null }>({ note: null });

/**
 * Discard an unfinished setup: its draft goes, and its name is given back,
 * so it is free again straight away. A name not given back runs out on its
 * own. A setup whose campaign is being created stays. A committed campaign can
 * be registered without its setup saying so, when the answer was lost: the
 * registry is asked first, and the setup of a registered one stays. Returns
 * whether the setup was discarded; `discardedRelease` says what there is to say.
 * `held` is called when the name could not be given back.
 */
export async function discardSetup(
  owner: string | undefined,
  setup: Pick<WizardDraft, "id" | "handle" | "claim" | "repo">,
  held = (name: string) =>
    void (discardedRelease.note = releaseFailedNote(name)),
): Promise<boolean> {
  const { id, handle } = setup;
  discardedRelease.note = null;
  const refuse = (why: string) => {
    discardedRelease.note = why;
    return false;
  };
  return withSetup(id, async (free) => {
    if (!free)
      return refuse(
        "The setup was not discarded: its campaign is being created.",
      );
    // Its record can say more than this tab knows.
    const record = owner && handle ? readDraft(owner, handle) : null;
    const stored = record?.id === id ? record : null;
    const claim = stored?.claim ?? setup.claim;
    const repo = stored?.repo ?? setup.repo;
    if (claim?.registered) return refuse(registeredNote(claim.name));
    if (claim && (repo?.committed || setup.repo?.committed)) {
      try {
        if (repo && (await isRegistered(claim.name, repo.id))) {
          if (owner)
            updateSetup(owner, id, claim.name, {
              claim: { ...claim, registered: true },
            });
          return refuse(registeredNote(claim.name));
        }
      } catch {
        return refuse(
          `The setup was not discarded: whether “${claim.name}” is a campaign already could not be checked. Try again.`,
        );
      }
    }
    if (owner && handle) discardDraft(owner, handle, id);
    forgetCreation(id);
    // A setup started under this name since can hold it under the same token.
    if (
      claim &&
      readDraft(owner ?? "", claim.name)?.claim?.token !== claim.token
    )
      void giveNameBack(owner ?? "", claim).then((released) => {
        if (!released) held(claim.name);
      });
    return true;
  });
}

/**
 * Take the reserved name off the open setup, so that another one can be chosen.
 * The name stays while another tab creates the campaign or discards the setup,
 * and when another tab has changed the setup since this one read it. Returns
 * whether it was taken off; the caller gives it back.
 */
export async function dropName(owner: string): Promise<boolean> {
  const { id, claim } = wizard;
  if (!claim) return false;
  return withSetup(id, (free) => {
    if (!free || wizard.id !== id) return false;
    const stored = readDraft(owner, claim.name);
    if (stored?.id === id && !isCurrent(stored)) return false;
    updateSetup(owner, id, claim.name, { claim: null });
    return true;
  });
}

/** Why a setup whose name is registered cannot be discarded: it is a
    reachable campaign and can only be finished. */
export const registeredNote = (name: string) =>
  `The campaign already works at /${name}. Finish the setup to add it to the list of campaigns.`;

/** Why the entries of a setup whose campaign is committed can no longer be
    changed; undefined before the commit. */
export function committedNote(): string | undefined {
  const { repo, claim } = wizard;
  if (!repo?.committed) return undefined;
  return claim?.registered
    ? registeredNote(claim.name)
    : `The campaign is committed to ${repo.full_name}, so its entries can no longer be changed. Finish the setup to register its name and add it to the list of campaigns.`;
}

// A setup put into the wizard starts with no draft status of its own.
function resetDraftStatus(): void {
  draftStatus.saveError = null;
  draftStatus.imagesError = null;
  draftStatus.savedAt = null;
  draftStatus.resumeNotice = null;
  leaving.ask = null;
}

// The name the draft was last stored under. A campaign renamed before its
// repository exists would otherwise leave its earlier draft behind; its page
// images move to the new name with it.
let savedHandle: string | null = null;
// The name of the record this tab last stored, or continued from, and that
// record's updatedAt.
let storedHandle: string | null = null;
let storedAt: string | null = null;

/** The save error of a setup whose record another tab removed. */
export const GONE_ELSEWHERE = "it was finished or discarded in another tab";

/** Everything a draft record carries, apart from the account it belongs to. */
export interface DraftSnapshot {
  id: string;
  handle: string;
  claim: WizardClaim | null;
  repo: WizardRepo | null;
  entries: DraftEntries;
}

/**
 * A draft's contents, read out of the wizard state. Every stored field is read
 * here and nowhere else, so a caller collecting this inside a reactive effect
 * depends on all of them, and can write the result on a debounce.
 */
export function draftSnapshot(): DraftSnapshot {
  return {
    id: wizard.id,
    handle: wizard.handle,
    claim: wizard.claim ? { ...wizard.claim } : null,
    repo: wizard.repo ? { ...wizard.repo } : null,
    entries: {
      step: wizard.step,
      title: wizard.title,
      description: wizard.description,
      license: wizard.license,
      reviews: wizard.reviews,
      selfReview: wizard.selfReview,
      iiifManifestUrl: wizard.iiifManifestUrl,
      copyrightAccepted: wizard.copyrightAccepted,
      imagePaths: wizard.images.map((image) => image.path),
      imageSizes: wizard.images.map((image) => image.blob.size),
      imageCandidates: [...wizard.imageCandidates],
      piecesUpload: wizard.piecesUpload,
      encodings: wizard.encodings.map((encoding) => ({ ...encoding })),
      source: $state.snapshot(wizard.source),
      pieces: $state.snapshot(wizard.pieces),
      preparation: wizard.preparation,
    },
  };
}

/** The time of a write over `stored`, later than that record's: the tabs tell a
    record's versions apart by it. */
const timeAfter = (stored: WizardDraft | null): string =>
  new Date(
    Math.max(Date.now(), stored ? Date.parse(stored.updatedAt) + 1 : 0),
  ).toISOString();

/**
 * Store what has been entered, under the campaign's name. On the name step a
 * draft is stored under a name once it is reserved, so a draft always has a
 * name to be listed and continued under; without a reservation only the
 * record already stored under the same name is updated (the release of its
 * reservation), not one per name typed.
 */
export function saveDraft(owner: string, snapshot: DraftSnapshot): void {
  const name = snapshot.handle.trim();
  if (!owner || !name) return;
  if (
    snapshot.entries.step === "name" &&
    !snapshot.claim &&
    savedHandle !== name
  )
    return;
  // A record stored for this setup and gone since, or replaced by that of
  // another setup, was finished or discarded in another tab; one stored since
  // by another tab holds that tab's edits. Neither is overwritten.
  const stored = readDraft(owner, name);
  if (stored ? stored.id !== snapshot.id : storedHandle === name) {
    draftStatus.saveError = GONE_ELSEWHERE;
    return;
  }
  if (stored && !isCurrent(stored)) {
    draftStatus.saveError = "it was changed in another tab";
    return;
  }
  if (savedHandle && savedHandle !== name) {
    // A record another tab has changed since is a setup of its own there.
    const left = readDraft(owner, savedHandle);
    if (left?.id === snapshot.id && !isCurrent(left)) wizard.id = shortId();
    else discardDraft(owner, savedHandle, snapshot.id);
    if (wizard.images.length) void keepDraftImages(owner, name);
  }
  savedHandle = name;
  const updatedAt = timeAfter(stored);
  draftStatus.saveError = writeDraft({
    version: DRAFT_VERSION,
    id: wizard.id,
    owner,
    handle: name,
    updatedAt,
    claim: snapshot.claim,
    repo: snapshot.repo,
    entries: snapshot.entries,
  });
  if (!draftStatus.saveError) {
    storedHandle = name;
    storedAt = updatedAt;
    draftStatus.savedAt = Date.now();
  }
}

/**
 * Record on `owner`'s setup `id`, stored under `name`, what the creation of its
 * campaign reached: in the wizard where the setup is open, and on its record,
 * whichever tab stored that last. The record gets a new time, so that a tab
 * which has not read the change does not overwrite it.
 */
export function updateSetup(
  owner: string,
  id: string,
  name: string,
  change: { claim?: WizardClaim | null; repo?: WizardRepo },
): void {
  const open = wizard.id === id;
  if (open) Object.assign(wizard, change);
  const stored = readDraft(owner, name);
  if (stored?.id !== id) return;
  const updatedAt = timeAfter(stored);
  const error = writeDraft({ ...stored, ...change, updatedAt });
  if (!open) return;
  if (error) draftStatus.saveError = error;
  else if (isCurrent(stored)) storedAt = updatedAt;
}

// Under this much of a hold left, a visit to its setup extends it.
const EXTEND_BELOW_MS = 12 * 60 * 60 * 1000;

/**
 * Extend the hold of `owner`'s setup on its name for another day once half of it
 * has passed. A hold that cannot be extended is left as it is: creating the
 * campaign claims the name again and says what is wrong.
 */
export async function extendHold(
  owner: string,
  { id, claim }: Pick<WizardDraft, "id" | "claim">,
): Promise<void> {
  if (
    !claim ||
    claim.registered ||
    Date.parse(claim.expiresAt) - Date.now() > EXTEND_BELOW_MS
  )
    return;
  const { name, token } = claim;
  const result = await claimName(name, token);
  if (!("token" in result)) return;
  const { expiresAt } = result;
  const stored = readDraft(owner, name);
  const own = stored?.id === id;
  const claimed = wizard.id === id ? wizard.claim : own ? stored.claim : null;
  if (claimed?.token !== token) {
    // The name was given back while it was claimed again. A setup started under
    // it since can hold it under the same token.
    if (own || stored?.claim?.token !== token) void releaseClaim(name, token);
    return;
  }
  if (wizard.id === id) wizard.claim = { ...claimed, expiresAt };
  // The record keeps its time, so that a tab with the setup open goes on
  // storing its edits.
  if (own && stored.claim?.token === token)
    writeDraft({ ...stored, claim: { ...stored.claim, expiresAt } });
}

/**
 * Keep the wizard's page images in the browser under the campaign's name, so a
 * continued setup has them. A browser that refuses is reported through
 * draftStatus; the setup goes on without them.
 */
export async function keepDraftImages(
  owner: string,
  handle: string,
): Promise<void> {
  const name = handle.trim();
  if (!name) return;
  draftStatus.imagesError = await storeDraftImages(owner, name, wizard.images);
}

/**
 * Put a draft's entries back into the wizard and open the step it was left on.
 * The page images are passed in, read from the browser's image store.
 */
export function applyDraft(draft: WizardDraft, images: PageImage[]): void {
  const entries = draft.entries;
  if (!entries) return;
  setupCount++;
  wizard.id = draft.id;
  wizard.handle = draft.handle;
  wizard.claim = draft.claim ?? null;
  wizard.title = entries.title;
  wizard.description = entries.description;
  wizard.license = entries.license;
  wizard.reviews = Math.min(
    Math.max(Math.trunc(entries.reviews), 0),
    MAX_REVIEWS,
  );
  wizard.selfReview = entries.selfReview;
  wizard.iiifManifestUrl = entries.iiifManifestUrl;
  wizard.copyrightAccepted = entries.copyrightAccepted;
  wizard.repo = draft.repo;
  // Fields added to SourceMetadata since a draft was stored default to empty.
  wizard.source = { ...emptySourceMetadata(), ...entries.source };
  wizard.pieces = entries.pieces.map((piece) => ({
    ...piece,
    meta: { ...emptySourceMetadata(), ...piece.meta },
  }));
  wizard.encodings = entries.encodings;
  wizard.preparation = entries.preparation;
  wizard.imageCandidates = entries.imageCandidates;
  wizard.imagesUpload = "";
  wizard.piecesUpload = entries.piecesUpload;
  wizard.piecesRedone = false;
  wizard.images = images;
  // Picked files are not part of a draft; the upload step collects them again.
  // The candidate pages read from them go the same way.
  wizard.files = [];
  wizard.candidates = [];
  wizard.uploadKey = "";
  savedHandle = draft.handle;
  storedHandle = draft.handle;
  storedAt = draft.updatedAt;
  resetDraftStatus();
  // Page images the draft records but that could not be read back: every step
  // after the upload works on them, so there is nothing to continue from until
  // they are uploaded again. A committed campaign holds them already.
  const withoutImages =
    !wizard.repo?.committed &&
    entries.imagePaths.length > 0 &&
    images.length === 0;
  const step = resumeStep(draft, withoutImages);
  goToStep(stepIndex(step) < 0 ? "name" : step);
  // Opening a step clears the notice, so it is set once the step is open.
  draftStatus.resumeNotice = withoutImages
    ? "The page images of this setup are no longer stored in this browser. Please upload the images again."
    : null;
}

/**
 * Continue the setup stored under `handle`: read its record and its page images
 * from the browser, and put it into the wizard. The stored record decides what
 * is continued, not a listing read earlier, since the setup may have been
 * finished or discarded in another tab since. Throws with a message that names
 * what went wrong.
 */
export async function resumeDraft(
  owner: string,
  handle: string,
): Promise<void> {
  const record = () => {
    const stored = readDraft(owner, handle);
    if (stored) return stored;
    throw new Error("it has since been finished or discarded in this browser");
  };
  const stored = record();
  // This tab still holds the setup, with the files picked for it, which a
  // draft does not keep. Work of a step left unfinished ends with the count.
  if (inWizard(stored)) {
    setupCount++;
    leaving.ask = null;
    return;
  }
  const paths = stored.entries.imagePaths;
  // Images that are not stored any more can be uploaded again: applyDraft puts
  // a setup without its images on the upload step. A store that cannot be read
  // stops the continuation instead, so the draft keeps its images.
  const images = paths.length
    ? ((await readDraftImages(
        owner,
        stored.handle,
        paths,
        stored.entries.imageSizes,
      )) ?? [])
    : [];
  // The creation of its campaign may have recorded more on it meanwhile.
  applyDraft(record(), images);
}

/**
 * Clear a setup that has completed: its draft is dropped, since there is a
 * campaign now and nothing left to continue, and the wizard is emptied for the
 * next one. Emptying it is also what stops a later save from storing the finished
 * setup again — saveDraft keeps nothing without a name.
 */
/**
 * Identifies the material a set of candidate pages was read from. Each file is
 * keyed by name, size and modification time so a replaced file is read again.
 */
export function uploadKeyOf(
  files: readonly { name: string; size: number; lastModified: number }[],
  manifestUrl: string,
): string {
  return [
    ...files.map((f) => `${f.name}:${f.size}:${f.lastModified}`),
    manifestUrl,
  ].join("|");
}

export function clearFinishedSetup(owner: string): void {
  discardDraft(owner, wizard.handle.trim(), wizard.id);
  resetWizard();
}
