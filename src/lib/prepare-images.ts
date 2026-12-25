// Browser-only pipeline turning what the onboarding wizard's upload step
// collects — page images, PDFs, existing encodings, and IIIF manifests — into
// the blobs and MEI to commit into a new campaign repository.
//
// It runs in two passes, because a source is usually larger than the part of it
// a campaign encodes. `prepareCandidates` lists every page the upload offers and
// gives each a small preview to choose it by; `resolvePages` then renders or
// fetches only the chosen pages at committing size. So a 300-page PDF or a whole
// digitised source is read once, cheaply, and only the pages kept cost full
// rasterisation, a full-size download, and a place in the commit.
//
// A PDF is rasterised with pdf.js; raster images are used as-is unless their
// EXIF orientation is not upright, in which case they are re-encoded upright;
// IIIF canvases are fetched already downscaled via the Image API; MusicXML/MXL
// is converted to MEI by verovio. Measure detection is not part of this path — it
// runs per piece once the pieces are known.
//
// The browser-only steps (canvas, pdf.js, verovio, fetch) are injectable so the
// pure logic can be tested outside a browser. The broker's base URL is passed in
// rather than read from config, keeping this module free of SvelteKit's env.

import {
  brokerFetch,
  fromUpstream,
  RELAY_RETRY_WAITS_MS,
} from "./forge/github-rest.ts";
import type { EncodingReport } from "./encoding-report.ts";
import { checkEncoding, checkWellFormed } from "./mei-check.ts";
import { withoutRepeatedAccidGes } from "./mei-attributes.ts";
import { convertOldMei, oldMeiVersion } from "./mei-convert.ts";
import { startTags, tagAttribute } from "./mei-xml.ts";
import { scoreOfMxl } from "./mxl.ts";
import { pad2 } from "./pieces.ts";
import { counted, sleep } from "./util.ts";
import { createToolkit } from "./verovio-toolkit.ts";

/** A page image ready to commit: repo-relative path and its bytes. */
export interface PageImage {
  path: string;
  blob: Blob;
  /** The address of the IIIF image it was fetched from (iiifAddress); absent for an upload. */
  iiif?: string;
}

/** An uploaded encoding, converted to MEI. */
export interface EncodingSource {
  /** The uploaded file's name, for labelling the piece it becomes. */
  name: string;
  mei: string;
  /** What the organiser is told about the conversion of an older MEI file. */
  warning?: string;
  /** What the organiser is told about the encoding, from the upload step. */
  report?: EncodingReport;
}

/** Where a page's committing-size bytes come from, once it is chosen. */
export type PageSource =
  | { kind: "file"; file: File }
  | { kind: "pdf-page"; file: File; page: number }
  | { kind: "iiif"; canvas: IiifCanvas };

/**
 * A page the upload offers, with a small raster to show it by. Nothing but the
 * preview has been rendered or downloaded yet: a candidate that is not chosen
 * costs no more than this.
 */
export interface PageCandidate {
  /** Identity within one prepared upload; keys the page in lists. */
  id: string;
  /** Where the page comes from, e.g. "scan.pdf — page 12". */
  label: string;
  /**
   * Small raster of the page, for choosing between them; null for a canvas
   * whose source did not deliver it.
   */
  preview: Blob | null;
  /** Why there is no preview. */
  failure?: string;
  source: PageSource;
}

export interface PreparedUpload {
  candidates: PageCandidate[];
  encodings: EncodingSource[];
}

/**
 * Progress callback. `step` names a unit of work that is starting; `detail`
 * says which part of the step already running is being worked on, so a file
 * that expands into many pages reports its way through them.
 */
export type ProgressFn = (progress: { step?: string; detail?: string }) => void;

// The directory a campaign's page images are committed to, shared by every piece
// of it. It holds nothing else, so its contents are the campaign's pages.
export const IMAGE_DIR = "sources/img";
// A preview is what a page is judged by — whether it belongs to the piece, where
// it comes in the order — and it is shown large enough to read a dense page from,
// so it stays well above thumbnail size while remaining smaller than the image
// that gets committed.
export const PREVIEW_IMAGE_EDGE = 1000;
// Previews of a whole digitised source are hundreds of small requests, so a few
// are in flight at once. Kept low: they go to one institution's server.
export const IIIF_PREVIEW_REQUESTS = 4;
// The broker's relay admits twenty requests a second per session and answers 429
// beyond that, which concurrency cannot get around. Requests are spaced to stay
// under the ceiling, with room left for a manifest fetch beside them. Raising
// this means raising the relay's own limit with it (see broker/app.py).
export const IIIF_REQUESTS_PER_SECOND = 16;
const JPEG_QUALITY = 0.85;
// Committed pages keep the source's resolution, as the OMR staff model is run
// on the source image itself: uploads are committed byte-for-byte (re-encoded
// at full size only when their EXIF orientation is not upright), IIIF images
// at the largest size the server gives, and PDF pages rendered at 300dpi (a
// scale of the 72dpi default page box).
const PDF_RENDER_SCALE = 300 / 72;
// The largest canvas every supported browser renders (Safari's area limit); a
// PDF page whose render would exceed it is rendered at the scale that fits.
const MAX_CANVAS_PIXELS = 16_777_216;
// A preview render of the same page box at ~108dpi: three quarters of the
// committing width, which is what a dense page has to be read at.
const PDF_PREVIEW_SCALE = 1.5;

const IMAGE_EXTENSIONS = /\.(jpe?g|png)$/i;
const ENCODING_EXTENSIONS = /\.(mei|musicxml|xml|mxl)$/i;

export type UploadKind = "image" | "pdf" | "encoding";

/**
 * What an uploaded file is, by MIME type where the browser supplies a useful
 * one and by extension otherwise. Returns null for anything unsupported.
 */
export function classifyUpload(file: {
  name: string;
  type?: string;
}): UploadKind | null {
  const type = file.type ?? "";
  if (type === "image/jpeg" || type === "image/png") return "image";
  if (type === "application/pdf" || /\.pdf$/i.test(file.name)) return "pdf";
  if (IMAGE_EXTENSIONS.test(file.name)) return "image";
  if (ENCODING_EXTENSIONS.test(file.name)) return "encoding";
  return null;
}

// The names files had when they were added, of those that got another.
const addedAs = new WeakMap<File, string>();

/**
 * The files of an upload with `incoming` added. One that is there already is
 * left out: a repeated drop is a slip, not a second page. A piece names the
 * encoding it starts from, so an encoding with the name of another gets a
 * number: "score.mei" and "score (2).mei".
 */
export function addToUpload(files: File[], incoming: File[]): File[] {
  const upload = [...files];
  const nameOf = (file: File) => addedAs.get(file) ?? file.name;
  for (const file of incoming) {
    if (
      upload.some(
        (f) =>
          nameOf(f) === file.name &&
          f.size === file.size &&
          f.lastModified === file.lastModified,
      )
    )
      continue;
    const taken = (name: string) => upload.some((f) => f.name === name);
    let { name } = file;
    if (classifyUpload(file) === "encoding")
      for (let n = 2; taken(name); n++)
        name = file.name.replace(/(\.[^.]*)?$/, ` (${n})$1`);
    if (name === file.name) {
      upload.push(file);
      continue;
    }
    const { type, lastModified } = file;
    const renamed = new File([file], name, { type, lastModified });
    addedAs.set(renamed, file.name);
    upload.push(renamed);
  }
  return upload;
}

/** The committed file extension for a raster: everything but PNG becomes JPEG. */
function imageExtension(file: { name: string; type?: string }): "jpg" | "png" {
  if (file.type === "image/png") return "png";
  if (file.type === "image/jpeg") return "jpg";
  return /\.png$/i.test(file.name) ? "png" : "jpg";
}

/**
 * A IIIF Image API request for a canvas, capped to `maxEdge` on its long side,
 * or at the largest size the server gives (`max`, Image API 2.1 and 3.0) when
 * `maxEdge` is null.
 * `!w,h` asks the server to fit the image inside those bounds, preserving the
 * aspect ratio, so the downscale happens server-side.
 */
export function iiifImageUrl(
  serviceId: string,
  maxEdge: number | null,
): string {
  const size = maxEdge === null ? "max" : `!${maxEdge},${maxEdge}`;
  return `${serviceId.replace(/\/$/, "")}/full/${size}/0/default.jpg`;
}

/**
 * A canvas's image source. An Image API service can serve the canvas at any
 * size, so a canvas that has one is requested small for a preview and large for
 * the commit; one without is only available whole.
 */
export interface IiifCanvas {
  /** Image API service endpoint, when the canvas has one. */
  service: string | null;
  /** The canvas image's own URL, used when there is no service. */
  url: string;
}

/** The address a canvas's image is known by: its Image API service, else its own URL. */
export const iiifAddress = (canvas: IiifCanvas): string =>
  canvas.service ?? canvas.url;

/** A canvas's image request at the wanted size, as far as the source allows. */
export function iiifCanvasUrl(
  canvas: IiifCanvas,
  maxEdge: number | null,
): string {
  return canvas.service ? iiifImageUrl(canvas.service, maxEdge) : canvas.url;
}

/**
 * Route a IIIF URL through the session broker's relay.
 *
 * Sources come from arbitrary institutions, so the browser cannot fetch them
 * directly: the host is unknown ahead of time (no CSP entry can cover it) and
 * many IIIF servers send no CORS headers. The relay is same-origin, so neither
 * applies. It attaches no credentials.
 */
export function iiifProxyUrl(url: string, brokerUrl: string): string {
  return `${brokerUrl.replace(/\/$/, "")}/iiif?url=${encodeURIComponent(url)}`;
}

/**
 * Canvas image sources from a IIIF Presentation manifest, in sequence order.
 * Handles both Presentation API v2 (`sequences[].canvases[].images[]`) and v3
 * (`items[].items[].items[]`).
 */
export function parseIiifManifest(manifest: unknown): IiifCanvas[] {
  const doc = manifest as Record<string, unknown> | null;
  if (!doc || typeof doc !== "object") return [];
  const canvases: IiifCanvas[] = [];

  // v3: Manifest → Canvas[] → AnnotationPage[] → Annotation[] → body
  for (const canvas of asArray(doc.items)) {
    for (const page of asArray(record(canvas)?.items)) {
      for (const annotation of asArray(record(page)?.items)) {
        const body = record(record(annotation)?.body);
        const source = canvasSource(body);
        if (source) canvases.push(source);
      }
    }
  }
  if (canvases.length) return canvases;

  // v2: Manifest → Sequence[] → Canvas[] → Image[] → resource
  for (const sequence of asArray(doc.sequences)) {
    for (const canvas of asArray(record(sequence)?.canvases)) {
      for (const image of asArray(record(canvas)?.images)) {
        const resource = record(record(image)?.resource);
        const source = canvasSource(resource);
        if (source) canvases.push(source);
      }
    }
  }
  return canvases;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * A resource's image source: its Image API service where it has one, and its own
 * URL otherwise.
 */
function canvasSource(
  resource: Record<string, unknown> | null,
): IiifCanvas | null {
  if (!resource) return null;
  const url = stringOf(resource["@id"]) ?? stringOf(resource.id);
  // `service` is a single object in some manifests and an array in others.
  const services = Array.isArray(resource.service)
    ? resource.service
    : resource.service
      ? [resource.service]
      : [];
  for (const entry of services) {
    const service = record(entry);
    const id = stringOf(service?.["@id"]) ?? stringOf(service?.id);
    if (id) return { service: id, url: url ?? "" };
  }
  return url ? { service: null, url } : null;
}

function stringOf(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** Called before each page of a PDF is rasterised, with its 1-based number. */
export type PdfPageFn = (page: number, pages: number) => void;

export interface PdfRenderOptions {
  /** Scale of the page's 72dpi default box. */
  scale: number;
  /** 1-based page numbers to render, in order; all pages when omitted. */
  pages?: number[];
  /** Reports the page being rendered, and how many this pass renders. */
  onPage?: PdfPageFn;
}

export interface PrepareImagesOptions {
  /** PDF rasterisation; injectable for non-browser tests. */
  renderPdf?: (file: File, options: PdfRenderOptions) => Promise<Blob[]>;
  /** Downscale a raster to fit the cap; injectable for non-browser tests. */
  downscale?: (blob: Blob, maxEdge: number) => Promise<Blob>;
  /** Re-encode a raster with its EXIF orientation applied; injectable for non-browser tests. */
  upright?: (blob: Blob) => Promise<Blob>;
  /** MusicXML/MEI → MEI conversion; injectable for non-browser tests. */
  toMei?: (file: File) => Promise<string>;
  /** Why an encoding, as MEI, cannot be used; null when it can. */
  checkEncoding?: (mei: string) => Promise<string | null>;
  /** Network access, for IIIF manifests and canvases. */
  fetchFn?: typeof fetch;
  /** Sleep, for pacing relay requests; injectable so tests cost no real time. */
  wait?: (ms: number) => Promise<void>;
  /** Long edge of the previews the first pass produces. */
  previewEdge?: number;
  /** The session broker's base URL; required to fetch IIIF canvases. */
  brokerUrl?: string;
}

/** A raster blob's pixel dimensions. */
export async function imageSize(
  blob: Blob,
): Promise<{ width: number; height: number }> {
  const bitmap = await createImageBitmap(blob);
  const size = { width: bitmap.width, height: bitmap.height };
  bitmap.close();
  return size;
}

async function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob
          ? resolve(blob)
          : reject(new Error("Could not encode page image.")),
      "image/jpeg",
      JPEG_QUALITY,
    );
  });
}

/** Rasterise a PDF's pages to one JPEG Blob each, in the order asked for. */
async function pdfToImages(
  file: File,
  options: PdfRenderOptions,
): Promise<Blob[]> {
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() })
    .promise;
  const blobs: Blob[] = [];
  try {
    const wanted =
      options.pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1);
    for (const n of wanted) {
      options.onPage?.(n, wanted.length);
      const page = await doc.getPage(n);
      const box = page.getViewport({ scale: 1 });
      const fit = Math.sqrt(MAX_CANVAS_PIXELS / (box.width * box.height));
      const viewport = page.getViewport({
        scale: Math.min(options.scale, fit),
      });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context unavailable.");
      await page.render({ canvasContext: ctx, viewport }).promise;
      blobs.push(await canvasToJpeg(canvas));
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  return blobs;
}

/**
 * Re-encode a raster so its long edge fits `maxEdge`. Images already within the
 * cap are returned unchanged, so an untouched upload is committed byte-for-byte.
 */
export async function downscaleImage(
  blob: Blob,
  maxEdge: number,
): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  const longEdge = Math.max(bitmap.width, bitmap.height);
  if (longEdge <= maxEdge) {
    bitmap.close();
    return blob;
  }
  const scale = maxEdge / longEdge;
  return bitmapToJpeg(bitmap, scale);
}

/**
 * Re-encode a raster at full size with its EXIF orientation applied. The
 * bitmap is decoded already rotated (`from-image`) and drawn as it is, so the
 * orientation is applied once, by the decoder; the JPEG written carries no
 * EXIF orientation of its own.
 */
export async function uprightImage(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob, {
    imageOrientation: "from-image",
  });
  return bitmapToJpeg(bitmap, 1);
}

/** Draw a bitmap scaled by `scale` onto a canvas and encode it as JPEG; closes the bitmap. */
async function bitmapToJpeg(bitmap: ImageBitmap, scale: number): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error("Canvas 2D context unavailable.");
  }
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvasToJpeg(canvas);
}

/** The value of the TIFF Orientation tag (0x0112) in IFD0 of a TIFF block, or 1. */
function tiffOrientation(bytes: Uint8Array, start: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (start + 8 > bytes.length) return 1;
  const order = view.getUint16(start);
  if (order !== 0x4949 && order !== 0x4d4d) return 1;
  const little = order === 0x4949;
  if (view.getUint16(start + 2, little) !== 42) return 1;
  const ifd = start + view.getUint32(start + 4, little);
  if (ifd + 2 > bytes.length) return 1;
  const entries = view.getUint16(ifd, little);
  for (let i = 0; i < entries; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > bytes.length) return 1;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    const value = view.getUint16(entry + 8, little);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

/**
 * The EXIF orientation (1–8) of a JPEG (APP1 "Exif" segment) or PNG (eXIf
 * chunk), from its bytes. Returns 1, upright, when there is none or the data
 * cannot be read.
 */
export function exifOrientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 4 && view.getUint16(0) === 0xffd8) {
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) return 1;
      const marker = bytes[offset + 1];
      // Fill bytes before a marker.
      if (marker === 0xff) {
        offset++;
        continue;
      }
      // Start of scan or end of image: no metadata segments follow.
      if (marker === 0xda || marker === 0xd9) return 1;
      const length = view.getUint16(offset + 2);
      const exif = offset + 4;
      if (
        marker === 0xe1 &&
        exif + 6 <= bytes.length &&
        String.fromCharCode(...bytes.subarray(exif, exif + 6)) === "Exif\0\0"
      ) {
        return tiffOrientation(bytes, exif + 6);
      }
      offset += 2 + length;
    }
    return 1;
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.every((b, i) => bytes[i] === b)) {
    let offset = 8;
    while (offset + 8 <= bytes.length) {
      const length = view.getUint32(offset);
      const type = String.fromCharCode(
        ...bytes.subarray(offset + 4, offset + 8),
      );
      if (type === "eXIf") return tiffOrientation(bytes, offset + 8);
      if (type === "IEND") return 1;
      offset += 12 + length;
    }
  }
  return 1;
}

/** An encoding that cannot be used; the message is the reason. */
export class EncodingUnusable extends Error {}

/**
 * The MusicXML with its pedal types "discontinue" and "resume" replaced.
 * Verovio writes both as a `<pedal>` without a direction, which MEI does not
 * allow. Where the pedal is drawn as a line they end and start it, as "stop"
 * and "start" do; elsewhere they print nothing, as "continue", which Verovio
 * leaves out.
 */
const withPlainPedals = (musicXml: string): string =>
  musicXml.replace(/<pedal\b[^>]*>/g, (tag) => {
    const line = tagAttribute(tag, "line") === "yes";
    return tag.replace(
      /(\stype\s*=\s*["'])(discontinue|resume)\b/,
      (_, before: string, type: string) =>
        before +
        (!line ? "continue" : type === "discontinue" ? "stop" : "start"),
    );
  });

/**
 * Convert an uploaded encoding to MEI. MEI files pass through as text; MusicXML
 * is converted by verovio, compressed .mxl once its score is read out. Verovio
 * converts what it can read of a file that is not well-formed, so that is
 * checked first.
 */
async function encodingToMei(file: File): Promise<string> {
  if (/\.mei$/i.test(file.name)) return file.text();
  const text = /\.mxl$/i.test(file.name)
    ? await scoreOfMxl(new Uint8Array(await file.arrayBuffer()))
    : await file.text();
  if (text === null)
    throw new EncodingUnusable(
      "The compressed file is damaged or holds no score.",
    );
  const broken = await checkWellFormed(text);
  if (broken) throw new EncodingUnusable(broken);
  if ([...startTags(text, "mei")].length) return text;
  const toolkit = await createToolkit();
  try {
    if (toolkit.loadData(withPlainPedals(text)))
      return withoutRepeatedAccidGes(toolkit.getMEI());
  } catch (e) {
    console.warn("[prepare-images] Verovio failed:", String(e));
  }
  throw new EncodingUnusable("The file cannot be read as MusicXML.");
}

/**
 * Admits its callers one at a time, `1000 / IIIF_REQUESTS_PER_SECOND` ms apart,
 * so a pass over a manifest holds to that rate however many of its requests are
 * in flight. `hold` puts a one-off wait in the same queue, which every caller
 * still waiting for a turn waits out too.
 */
function createPacer(wait: (ms: number) => Promise<void>) {
  let queue = Promise.resolve();
  const enqueue = (ms: number) => (queue = queue.then(() => wait(ms)));
  return {
    take: () => enqueue(1000 / IIIF_REQUESTS_PER_SECOND),
    hold: (ms: number) => enqueue(ms),
  };
}

type Pacer = ReturnType<typeof createPacer>;

/** A canvas image its source did not deliver; other canvases may load. */
export class CanvasFailure extends Error {}

// The relay's refusal once an account has used the day's allowance of IIIF
// downloads carries this header with the value `daily`. The relay refuses every
// further request until 00:00 UTC, so it is not re-attempted.
const LIMIT_MARKER = "x-lets-encode-limit";

/**
 * Whether a failed relay request is re-attempted, after RELAY_RETRY_WAITS_MS:
 * where the relay itself refused it, not the source.
 * The pass as a whole waits, not just the refused request: the budget a 429
 * reports exhausted is shared by every request in the pass.
 */
const reattempt = (res: Response) =>
  res.status === 429 &&
  !fromUpstream(res, "iiif") &&
  res.headers.get(LIMIT_MARKER) !== "daily";

/**
 * Why a relayed request failed, naming the server that refused it. The relay
 * caps how many requests a session may make per second, how many may be under
 * way at once and how much an account may download per day, and answers 429
 * past each, which says nothing about the source it was pointed at.
 */
function relayFailure(res: Response, what: string): string {
  if (fromUpstream(res, "iiif")) {
    return `${what}: the source server returned ${res.status}.`;
  }
  if (res.headers.get(LIMIT_MARKER) === "daily") {
    return `${what}: this account has reached today's limit for IIIF downloads; the limit is reset at 00:00 UTC.`;
  }
  if (res.status === 429) {
    return `${what}: too many requests to the image relay at once or in too short a time (429).`;
  }
  return `${what}: the image relay answered ${res.status}.`;
}

/**
 * Fetch a canvas's image at `maxEdge` (null: full size), through the broker's relay, at the rate
 * `pacer` allows. A refused request is re-attempted after a widening wait, so
 * one exhausted budget costs the pass time rather than the canvases it has
 * already fetched; every other failure is final.
 */
async function fetchIiifImage(
  canvas: IiifCanvas,
  maxEdge: number | null,
  brokerUrl: string,
  doFetch: typeof fetch,
  pacer: Pacer,
): Promise<Blob> {
  const url = iiifCanvasUrl(canvas, maxEdge);
  for (let attempt = 0; ; attempt++) {
    await pacer.take();
    let res: Response;
    try {
      res = await doFetch(iiifProxyUrl(url, brokerUrl));
    } catch {
      // fetch() rejects with an opaque TypeError on network and CORS failures.
      throw new Error(
        `Could not fetch the IIIF image at ${url}: the image relay could not be reached.`,
      );
    }
    if (res.ok) return res.blob();
    if (!reattempt(res) || attempt === RELAY_RETRY_WAITS_MS.length) {
      const why = relayFailure(res, `Could not fetch the IIIF image at ${url}`);
      // The source's own answer, or the relay's when the source was too slow
      // or out of reach, concerns this image alone.
      throw fromUpstream(res, "iiif") ||
        res.status === 502 ||
        res.status === 504
        ? new CanvasFailure(why)
        : new Error(why);
    }
    await pacer.hold(RELAY_RETRY_WAITS_MS[attempt]);
  }
}

/**
 * Fetch for every item, `IIIF_PREVIEW_REQUESTS` at a time, and return the
 * results in the items' own order. An item its source did not deliver has its
 * CanvasFailure as the result. Any other failure is thrown and stops the rest
 * from being started, and so does a source that has delivered nothing after
 * `IIIF_PREVIEW_REQUESTS` items or by the end.
 */
async function fetchInParallel<T, R>(
  items: T[],
  fetchOne: (item: T) => Promise<R>,
  onFetched: (fetched: number) => void,
): Promise<Array<R | CanvasFailure>> {
  const results = new Array<R | CanvasFailure>(items.length);
  let next = 0;
  let fetched = 0;
  let failed = 0;
  let stopped = false;
  const worker = async () => {
    for (let i = next++; i < items.length && !stopped; i = next++) {
      try {
        results[i] = await fetchOne(items[i]);
      } catch (err) {
        const nothingYet = fetched === failed;
        if (
          err instanceof CanvasFailure &&
          !(nothingYet && failed + 1 >= IIIF_PREVIEW_REQUESTS)
        ) {
          results[i] = err;
          failed++;
        } else {
          stopped = true;
          throw err;
        }
      }
      onFetched(++fetched);
    }
  };
  const workers = Math.min(IIIF_PREVIEW_REQUESTS, items.length);
  await Promise.all(Array.from({ length: workers }, worker));
  const first = results.find((r) => r instanceof CanvasFailure);
  if (first && failed === items.length) throw first;
  return results;
}

/** The upload has encodings the campaign cannot use, each with the reason. */
export class EncodingsRefused extends Error {
  constructor(readonly files: { name: string; reason: string }[]) {
    super(files.map((f) => `${f.name}: ${f.reason}`).join(" "));
  }
}

/**
 * List the pages the upload step's inputs offer, each with a preview. Every PDF
 * page and every canvas is a candidate, in the order the inputs were given —
 * uploaded files first, then the IIIF canvases. Encodings are not pages and are
 * returned converted, as they are. They are checked before any page is read;
 * one that cannot be used stops the upload (EncodingsRefused). MEI before
 * version 5 is converted and carries a warning that says so.
 */
export async function prepareCandidates(
  files: File[],
  iiifCanvases: IiifCanvas[] = [],
  onProgress?: ProgressFn,
  options: PrepareImagesOptions = {},
): Promise<PreparedUpload> {
  const renderPdf = options.renderPdf ?? pdfToImages;
  const downscale = options.downscale ?? downscaleImage;
  const toMei = options.toMei ?? encodingToMei;
  const check = options.checkEncoding ?? checkEncoding;
  const doFetch = options.fetchFn ?? brokerFetch;
  const previewEdge = options.previewEdge ?? PREVIEW_IMAGE_EDGE;

  const candidates: PageCandidate[] = [];
  const encodings: EncodingSource[] = [];
  let done = 0;

  const addCandidate = async (
    raster: Blob,
    label: string,
    source: PageSource,
  ) => {
    candidates.push({
      id: `page-${candidates.length + 1}`,
      label,
      preview: await downscale(raster, previewEdge),
      source,
    });
  };

  const nth = () => `(${++done} of ${files.length})`;
  const isEncoding = (file: File) => classifyUpload(file) === "encoding";
  const refused: { name: string; reason: string }[] = [];
  for (const file of files.filter(isEncoding)) {
    onProgress?.({ step: `Checking ${file.name} ${nth()}` });
    try {
      const mei = await toMei(file);
      const reason = await check(mei);
      if (reason) throw new EncodingUnusable(reason);
      if (!oldMeiVersion(mei)) {
        encodings.push({ name: file.name, mei });
        continue;
      }
      const converted = await convertOldMei(mei);
      if (!converted)
        throw new EncodingUnusable(
          `The file is MEI ${oldMeiVersion(mei)} and cannot be converted.`,
        );
      const invalid = await check(converted.mei);
      if (invalid) throw new EncodingUnusable(invalid);
      encodings.push({ name: file.name, ...converted });
    } catch (err) {
      if (!(err instanceof EncodingUnusable)) throw err;
      refused.push({ name: file.name, reason: err.message });
    }
  }
  if (refused.length) throw new EncodingsRefused(refused);

  for (const file of files.filter((f) => !isEncoding(f))) {
    const kind = classifyUpload(file);
    if (!kind) {
      throw new Error(
        `Unsupported file: ${file.name}. Upload JPG, PNG, PDF, MEI or MusicXML.`,
      );
    }
    onProgress?.({ step: `Reading ${file.name} ${nth()}` });
    if (kind === "pdf") {
      const rendered = await renderPdf(file, {
        scale: PDF_PREVIEW_SCALE,
        onPage: (page, pages) =>
          onProgress?.({ detail: `page ${page} of ${pages}` }),
      });
      for (const [i, blob] of rendered.entries()) {
        await addCandidate(blob, `${file.name} — page ${i + 1}`, {
          kind: "pdf-page",
          file,
          page: i + 1,
        });
      }
    } else await addCandidate(file, file.name, { kind: "file", file });
  }

  if (iiifCanvases.length) {
    if (!options.brokerUrl)
      throw new Error("A broker URL is required to fetch IIIF images.");
    onProgress?.({
      step: `Fetching ${counted(iiifCanvases.length, "page image")}`,
    });
    const pacer = createPacer(options.wait ?? sleep);
    const previews = await fetchInParallel(
      iiifCanvases,
      (canvas) =>
        fetchIiifImage(canvas, previewEdge, options.brokerUrl!, doFetch, pacer),
      (fetched) =>
        onProgress?.({ detail: `${fetched} of ${iiifCanvases.length}` }),
    );
    // Added after the fetches, so the pages follow the manifest's order rather
    // than the order the server happened to answer in.
    for (const [i, preview] of previews.entries()) {
      const source: PageSource = { kind: "iiif", canvas: iiifCanvases[i] };
      if (preview instanceof CanvasFailure) {
        candidates.push({
          id: `page-${candidates.length + 1}`,
          label: `Page ${i + 1}`,
          preview: null,
          failure: preview.message,
          source,
        });
      } else await addCandidate(preview, `Page ${i + 1}`, source);
    }
  }

  if (!candidates.length && !encodings.length) {
    throw new Error("No images or encodings to process.");
  }
  return { candidates, encodings };
}

/** Fetch the preview of a canvas whose source did not deliver it before. */
export async function fetchCanvasPreview(
  canvas: IiifCanvas,
  options: PrepareImagesOptions = {},
): Promise<Blob> {
  if (!options.brokerUrl)
    throw new Error("A broker URL is required to fetch IIIF images.");
  const previewEdge = options.previewEdge ?? PREVIEW_IMAGE_EDGE;
  const raster = await fetchIiifImage(
    canvas,
    previewEdge,
    options.brokerUrl,
    options.fetchFn ?? brokerFetch,
    createPacer(options.wait ?? sleep),
  );
  return (options.downscale ?? downscaleImage)(raster, previewEdge);
}

/**
 * The chosen pages as committable images, in the order given: each page's bytes
 * are rendered or fetched at full resolution now and numbered across the
 * sequence. Every page wanted from one PDF is rendered in a single pass over
 * that document.
 */
export async function resolvePages(
  pages: PageCandidate[],
  onProgress?: ProgressFn,
  options: PrepareImagesOptions = {},
): Promise<PageImage[]> {
  const renderPdf = options.renderPdf ?? pdfToImages;
  const upright = options.upright ?? uprightImage;
  const doFetch = options.fetchFn ?? brokerFetch;
  const pacer = createPacer(options.wait ?? sleep);

  // Opening a PDF is the expensive part of rendering one page of it, so the
  // pages wanted from each document are collected and rendered together.
  const wanted = new Map<File, number[]>();
  for (const page of pages) {
    if (page.source.kind !== "pdf-page") continue;
    const numbers = wanted.get(page.source.file) ?? [];
    numbers.push(page.source.page);
    wanted.set(page.source.file, numbers);
  }
  const rendered = new Map<File, Map<number, Blob>>();
  for (const [file, numbers] of wanted) {
    const ordered = [...new Set(numbers)].sort((a, b) => a - b);
    onProgress?.({
      step: `Rendering ${counted(ordered.length, "page")} of ${file.name}`,
    });
    const blobs = await renderPdf(file, {
      scale: PDF_RENDER_SCALE,
      pages: ordered,
      onPage: (page, count) =>
        onProgress?.({ detail: `page ${page} of ${count}` }),
    });
    rendered.set(file, new Map(ordered.map((page, i) => [page, blobs[i]])));
  }

  const images: PageImage[] = [];
  for (const page of pages) {
    const nth = `(${images.length + 1} of ${pages.length})`;
    let raster: Blob;
    // Everything but an untouched upload is committed as JPEG.
    let extension: "jpg" | "png" = "jpg";
    if (page.source.kind === "pdf-page") {
      const blob = rendered.get(page.source.file)?.get(page.source.page);
      if (!blob) throw new Error(`Could not render ${page.label}.`);
      raster = blob;
    } else if (page.source.kind === "file") {
      onProgress?.({ step: `Preparing ${page.label} ${nth}` });
      const file = page.source.file;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (exifOrientation(bytes) !== 1) {
        raster = await upright(file);
      } else {
        raster = file;
        extension = imageExtension(file);
      }
    } else {
      if (!options.brokerUrl) {
        throw new Error("A broker URL is required to fetch IIIF images.");
      }
      onProgress?.({ step: `Fetching ${page.label} ${nth}` });
      raster = await fetchIiifImage(
        page.source.canvas,
        null,
        options.brokerUrl,
        doFetch,
        pacer,
      );
      // A canvas with an Image API service is requested as default.jpg; one
      // without is fetched whole, in whatever type the server holds — the
      // fetched bytes decide the committed extension.
      if (!page.source.canvas.service && raster.type === "image/png")
        extension = "png";
    }
    images.push({
      path: `${IMAGE_DIR}/${pad2(images.length + 1)}.${extension}`,
      blob: raster,
      ...(page.source.kind === "iiif"
        ? { iiif: iiifAddress(page.source.canvas) }
        : {}),
    });
  }
  return images;
}

/**
 * The canvases of a IIIF manifest, from its URL: fetch the manifest and read
 * each canvas's image source out of it.
 */
export async function fetchIiifCanvases(
  manifestUrl: string,
  brokerUrl: string,
  options: {
    fetchFn?: typeof fetch;
    wait?: (ms: number) => Promise<void>;
  } = {},
): Promise<IiifCanvas[]> {
  const doFetch = options.fetchFn ?? brokerFetch;
  const wait = options.wait ?? sleep;
  // A request the relay refused is re-attempted, as a canvas's is.
  const fetchManifest = async (): Promise<Response> => {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await doFetch(iiifProxyUrl(manifestUrl, brokerUrl), {
          headers: { accept: "application/json" },
        });
      } catch {
        // fetch() rejects with an opaque TypeError on network and CORS failures.
        throw new Error(`Could not reach the IIIF manifest at ${manifestUrl}.`);
      }
      if (!reattempt(res) || attempt === RELAY_RETRY_WAITS_MS.length)
        return res;
      await wait(RELAY_RETRY_WAITS_MS[attempt]);
    }
  };
  const res = await fetchManifest();
  if (!res.ok) {
    throw new Error(
      relayFailure(res, `Could not fetch the IIIF manifest at ${manifestUrl}`),
    );
  }
  let manifest: unknown;
  try {
    manifest = await res.json();
  } catch {
    throw new Error(
      "This address does not lead to a IIIF manifest. Check the address.",
    );
  }
  const canvases = parseIiifManifest(manifest);
  if (!canvases.length)
    throw new Error("This IIIF manifest contains no page images.");
  return canvases;
}

/** Base64-encode a Blob's bytes (no data: prefix) for committing via the forge. */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
