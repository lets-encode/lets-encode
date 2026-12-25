// Storage for a campaign setup in progress: the entries the onboarding wizard
// has collected are mirrored into localStorage under one record per account
// and campaign name, so a setup interrupted by a reload, a closed tab or a failed step can be
// continued from the campaign list.
//
// A record holds less than the wizard's state. `File` objects and image bytes
// cannot be stored in localStorage, so a draft keeps the repository-relative
// paths of the page images the pages step prepared, and their bytes are kept in
// IndexedDB (draft-images.ts) until the final step commits them; files that were
// picked but not yet read, and the candidate pages read from them, are not kept.
// Uploaded encodings are MEI text and are stored as they are, since nothing else
// holds them until the final step commits them.
//
// A record exists only while a setup is unfinished: once the last step has
// committed, registered and listed the campaign, the record is removed. So
// every record here describes something that can be continued.

import type { Preparation } from "./campaign-init.ts";
import type { EncodingSource } from "./prepare-images.ts";
import type { SourceMetadata } from "./source-metadata.ts";
import type { Piece } from "./pieces.ts";
import type { WizardClaim, WizardRepo, WizardStepId } from "./wizard.svelte.ts";
import { discardDraftImages } from "./draft-images.ts";
import {
  localKeys,
  readLocal,
  removeLocal,
  writeLocal,
} from "./local-store.ts";

/** Records written under any other version are ignored when read back. */
export const DRAFT_VERSION = 2;

const KEY_PREFIX = "lets-encode:setup:";

/** The wizard entries a draft carries over. */
export interface DraftEntries {
  /** The step the setup was left on. */
  step: WizardStepId;
  title: string;
  description: string;
  license: string;
  /** Reviews per task. */
  reviews: number;
  /** The encoder may review their own work. */
  selfReview: boolean;
  iiifManifestUrl: string;
  copyrightAccepted: boolean;
  /** Paths of the prepared page images, in page order; the bytes are in IndexedDB. */
  imagePaths: string[];
  /** The byte size of each of those images. */
  imageSizes: number[];
  /** The candidate each image was prepared from. */
  imageCandidates: string[];
  /** The upload the pieces were set up for. */
  piecesUpload: string;
  encodings: EncodingSource[];
  source: SourceMetadata;
  pieces: Piece[];
  /** How the pieces without an uploaded encoding are prepared. */
  preparation: Preparation;
}

export interface WizardDraft {
  version: number;
  /** The setup's own id, which tells it from another one stored under the same
      name before or after it. */
  id: string;
  /** Login of the account the setup was started on. */
  owner: string;
  /** The campaign's name, which is also this record's key. */
  handle: string;
  /** ISO timestamp of the last write. */
  updatedAt: string;
  /**
   * The name held for this setup in the slug registry. Carried so a continued
   * setup can still register the name it holds, rather than having to ask for it
   * again and find it gone.
   */
  claim: WizardClaim | null;
  /** The campaign repository, once the final step has created it. */
  repo: WizardRepo | null;
  entries: DraftEntries;
}

const draftKey = (owner: string, handle: string) =>
  `${KEY_PREFIX}${owner}/${handle}`;

// The wizard's step ids, mirroring WIZARD_STEPS in wizard.svelte.ts (that
// module imports this one, so the list cannot be read from there).
const STEP_IDS: readonly WizardStepId[] = [
  "name",
  "license",
  "tasks",
  "upload",
  "pages",
  "source",
  "pieces",
  "preparation",
];

/**
 * A record from its stored JSON, or null if it is absent, unreadable, of another
 * version, or missing the entries a setup needs to be continued.
 */
export function parseDraft(text: string | null): WizardDraft | null {
  if (!text) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const draft = value as WizardDraft;
  if (draft.version !== DRAFT_VERSION) return null;
  if (typeof draft.handle !== "string" || !draft.handle) return null;
  if (typeof draft.owner !== "string") return null;
  const entries = draft.entries;
  if (!entries || typeof entries !== "object") return null;
  if (!STEP_IDS.includes(entries.step)) return null;
  if (typeof entries.title !== "string") return null;
  if (typeof entries.description !== "string") return null;
  if (typeof entries.license !== "string") return null;
  if (typeof entries.reviews !== "number") return null;
  if (typeof entries.piecesUpload !== "string") return null;
  if (!Array.isArray(entries.imagePaths)) return null;
  if (!Array.isArray(entries.imageSizes)) return null;
  if (!Array.isArray(entries.imageCandidates)) return null;
  if (!Array.isArray(entries.encodings)) return null;
  if (!Array.isArray(entries.pieces)) return null;
  if (!entries.source || typeof entries.source !== "object") return null;
  // A record without an id is known by its reservation, in every tab alike.
  draft.id ??= draft.claim?.token ?? draft.handle;
  return draft;
}

/**
 * The step a draft is continued on. A committed campaign has only the last
 * step left. Choosing pages needs the files they come from, so a setup left on
 * that step is continued from the upload step, where they are picked again, as
 * is one whose page images are gone.
 */
export function resumeStep(
  draft: WizardDraft,
  withoutImages: boolean,
): WizardStepId {
  if (draft.repo?.committed) return "preparation";
  const { step } = draft.entries;
  return step === "pages" || withoutImages ? "upload" : step;
}

/** The record `owner` stored for the setup named `handle`. */
export function readDraft(owner: string, handle: string): WizardDraft | null {
  return parseDraft(readLocal(draftKey(owner, handle)));
}

/**
 * Store a record. Returns the browser's message when it refused the write —
 * a storage quota is a few megabytes, and uploaded encodings count against it —
 * and null when the record was stored.
 */
export function writeDraft(draft: WizardDraft): string | null {
  return writeLocal(draftKey(draft.owner, draft.handle), JSON.stringify(draft));
}

/** Remove the record of the setup `id` stored under `handle`; that of another
    setup stays. */
export function discardDraft(owner: string, handle: string, id: string): void {
  const stored = readDraft(owner, handle);
  if (stored && stored.id !== id) return;
  removeLocal(draftKey(owner, handle));
  discardDraftImages(owner, handle);
}

/**
 * Do `work` on the setup `id` while no other tab creates its campaign, discards
 * it or changes its name. `free` is false, and nothing may be changed, when one
 * is at it. The browser ends a tab's hold with the tab.
 */
export const withSetup = <T>(
  id: string,
  work: (free: boolean) => T | Promise<T>,
): Promise<T> =>
  navigator.locks
    ? (navigator.locks.request(
        `lets-encode:setup:${id}`,
        { ifAvailable: true },
        (lock) => work(lock !== null),
      ) as Promise<T>)
    : Promise.resolve(work(true));

/**
 * The setups `owner` can continue, most recently changed first. Records of other
 * accounts are left out: continuing a setup creates the repository on the
 * account that is signed in.
 */
export function resumableDrafts(owner: string): WizardDraft[] {
  return localKeys(draftKey(owner, ""))
    .flatMap((key) => parseDraft(readLocal(key)) ?? [])
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
