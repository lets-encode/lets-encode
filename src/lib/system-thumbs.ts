// Small images of a page's first system for the campaign list, cut in the
// browser from the full page scan and kept per browser in IndexedDB, so that
// a later visit to the list loads none of the scans. Nothing is written to the
// campaign repo. A record is keyed by the scan's address without its query
// (private repos' download URLs carry a token that changes) and by the system
// box, so a measure correction that moves the system makes a new record. A
// second record per piece names the image of its score at one version, so that
// a later visit does not read the score either.
// Every call resolves; without IndexedDB the score is read and the image cut on
// every visit.

import type { ForgeClient } from "./forge/types.ts";
import { storeOpener } from "./idb-store.ts";
import type { MeasureBox } from "./mei-facsimile.ts";
import type { PagePreview } from "./piece-previews.ts";

const DB = "lets-encode-system-thumbs";
const STORE = "systems";
/** Width of the kept image: twice the widest strip, for dense screens. */
const WIDTH = 600;
/** The cut is this many times as wide as it is tall, wider than any strip. */
const ASPECT = 3;
/** Margin above and below the system, as a share of its height. */
const PAD = 0.12;

/** The part of the page to cut, in the page's coordinate space. */
export function systemRegion(
  page: { width: number; height: number },
  system: MeasureBox,
): MeasureBox | null {
  const pad = (system.lry - system.uly) * PAD;
  const uly = Math.max(0, system.uly - pad);
  const lry = Math.min(page.height, system.lry + pad);
  const lrx = Math.min(page.width, system.ulx + (lry - uly) * ASPECT);
  if (lry <= uly || lrx <= system.ulx) return null;
  return { ulx: system.ulx, uly, lrx, lry };
}

/** What is kept of a piece's score. */
interface KeptScore {
  /** The score's version (scoreVersion). */
  version: string;
  /** The key of its image; "" when it has none. */
  image: string;
}

const open = storeOpener(DB, STORE);

async function read(key: string): Promise<unknown> {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const request = db
        .transaction(STORE, "readonly")
        .objectStore(STORE)
        .get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function write(key: string, value: Blob | KeptScore): Promise<void> {
  const db = await open();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const transaction = db.transaction(STORE, "readwrite");
      transaction.objectStore(STORE).put(value, key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function cut(
  page: PagePreview,
  region: MeasureBox,
): Promise<Blob | null> {
  const img = new Image();
  // The scan host allows any origin, so the canvas stays readable.
  img.crossOrigin = "anonymous";
  // The load event, not img.decode(): a hidden tab may defer decode() until
  // it is shown.
  const loaded = await new Promise<boolean>((resolve) => {
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
    img.src = page.url;
  });
  if (!loaded || !img.naturalWidth) return null;
  const sx = img.naturalWidth / page.width;
  const sy = img.naturalHeight / page.height;
  const w = (region.lrx - region.ulx) * sx;
  const h = (region.lry - region.uly) * sy;
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = Math.max(1, Math.round((WIDTH * h) / w));
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(
    img,
    region.ulx * sx,
    region.uly * sy,
    w,
    h,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), "image/webp", 0.8);
    } catch {
      resolve(null);
    }
  });
}

// One cut per scan and box per page load, shared by rows showing the same.
const pending = new Map<string, Promise<Blob | null>>();

const imageKey = (page: PagePreview, region: MeasureBox): string =>
  [page.url.split("?")[0], region.ulx, region.uly, region.lrx, region.lry].join(
    "|",
  );

/**
 * The image of `region` of `page` as a Blob, from the browser's store or cut
 * from the scan; null when the scan is unreadable.
 */
function systemThumb(
  page: PagePreview,
  region: MeasureBox,
): Promise<Blob | null> {
  const key = imageKey(page, region);
  let loading = pending.get(key);
  if (!loading) {
    loading = read(key).then(async (kept) => {
      if (kept instanceof Blob) return kept;
      const blob = await cut(page, region);
      if (blob) await write(key, blob);
      // A failed cut is not remembered, so a retry cuts again.
      else pending.delete(key);
      return blob;
    });
    pending.set(key, loading);
  }
  return loading;
}

/**
 * The image of a piece's first system: "none" while its first page has no
 * measures or no image, "failed" when the score or the scan could not be read.
 * The score, and the code that reads it, are loaded only when the browser does
 * not keep the image of this `version` (scoreVersion).
 */
export async function pieceThumb(
  f: ForgeClient,
  repoId: number,
  owner: string,
  repo: string,
  path: string,
  version: string,
): Promise<Blob | "none" | "failed"> {
  const score = `${repoId}/${path}`;
  const known = (await read(score)) as KeptScore | null | undefined;
  if (known?.version === version) {
    if (!known.image) return "none";
    const image = await read(known.image);
    if (image instanceof Blob) return image;
  }
  try {
    const { piecePreview } = await import("./piece-previews.ts");
    const preview = await piecePreview(f, owner, repo, path, false, version);
    if (preview.failed) return "failed";
    const page = preview.pages.find((p) => p.url);
    if (!page) return "none";
    if (!page.system) {
      await write(score, { version, image: "" });
      return "none";
    }
    const region = systemRegion(page, page.system);
    const image = region && (await systemThumb(page, region));
    if (!image) return "failed";
    await write(score, { version, image: imageKey(page, region) });
    return image;
  } catch {
    return "failed";
  }
}
