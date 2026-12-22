// Transcribing staves with the Musibot staff pipeline: crop each staff box
// out of the page image (browser canvas), upload the crops to one ephemeral
// page, run the pipeline once over all of them and collect the MusicXML each
// staff produced. A staff the pipeline fails on yields null, not an error: one
// failed staff must not fail a page.

import type { MeasureBox } from "./mei-facsimile.ts";
import {
  OMR_UPLOAD_MAX_BYTES,
  type OmrClient,
  type OmrPipeline,
} from "./omr-client.ts";

// The crops go to the staff model as JPEGs, like the pipeline's own crops.
const CROP_JPEG_QUALITY = 0.95;

// An image over the service's upload limit is re-encoded at this quality.
const REDUCED_JPEG_QUALITY = 0.85;

const toJpeg = (canvas: HTMLCanvasElement, quality: number): Promise<Blob> =>
  new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob
          ? resolve(blob)
          : reject(new Error("Could not encode an image for the OMR service.")),
      "image/jpeg",
      quality,
    ),
  );

/**
 * The image as the service accepts it: unchanged up to its upload limit, else
 * as a JPEG of fewer pixels, reduced until it fits. The layout model reports
 * the size of the image it read, by which layoutBoxes scales its boxes back
 * to the page. Browser only.
 */
export async function withinUploadLimit(image: Blob): Promise<Blob> {
  if (image.size <= OMR_UPLOAD_MAX_BYTES) return image;
  const bitmap = await createImageBitmap(image);
  try {
    const canvas = document.createElement("canvas");
    let scale = 1;
    let reduced: Blob;
    do {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context unavailable.");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      reduced = await toJpeg(canvas, REDUCED_JPEG_QUALITY);
      scale *=
        0.95 * Math.min(1, Math.sqrt(OMR_UPLOAD_MAX_BYTES / reduced.size));
    } while (reduced.size > OMR_UPLOAD_MAX_BYTES);
    return reduced;
  } finally {
    bitmap.close();
  }
}

/** Cut the given rectangles (page pixels, see staffCrops) out of a page image. Browser only. */
export async function cropStaves(
  image: Blob,
  crops: MeasureBox[],
): Promise<Blob[]> {
  const bitmap = await createImageBitmap(image);
  try {
    const out: Blob[] = [];
    for (const crop of crops) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(crop.lrx - crop.ulx));
      canvas.height = Math.max(1, Math.round(crop.lry - crop.uly));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context unavailable.");
      ctx.drawImage(
        bitmap,
        crop.ulx,
        crop.uly,
        canvas.width,
        canvas.height,
        0,
        0,
        canvas.width,
        canvas.height,
      );
      out.push(
        await withinUploadLimit(await toJpeg(canvas, CROP_JPEG_QUALITY)),
      );
    }
    return out;
  } finally {
    bitmap.close();
  }
}

const cropPath = (k: number) => `Staves/${k + 1}/image.jpg`;
const resultPath = (k: number) => `Staves/${k + 1}/transcription.musicxml`;

/**
 * Run the staff pipeline once over all crops, on one page, and return each
 * staff's MusicXML in crop order; null where the pipeline wrote nothing. The
 * pipeline writes no file for a staff it failed on, and the execution fails
 * only when every staff failed; `error` is then the execution's reason.
 */
export async function transcribeStaves(
  client: OmrClient,
  pipeline: OmrPipeline,
  crops: Blob[],
): Promise<{ xmls: (string | null)[]; error: string | null }> {
  if (!crops.length) return { xmls: [], error: null };
  return client.withPage(async (pageId) => {
    await client.upload(
      pageId,
      Object.fromEntries(crops.map((crop, k) => [cropPath(k), crop])),
    );
    const execution = await client.run(
      pageId,
      pipeline,
      crops.map((_, k) => cropPath(k)),
    );
    if (execution.state !== "completed")
      return {
        xmls: crops.map(() => null),
        error: execution.error ?? `the run ended as ${execution.state}`,
      };
    const written = new Set(await client.files(pageId));
    const files = await client.download(
      pageId,
      crops.map((_, k) => resultPath(k)).filter((path) => written.has(path)),
    );
    const xmls = await Promise.all(
      crops.map(async (_, k) => {
        const file = files[resultPath(k)];
        return file ? file.text() : null;
      }),
    );
    return { xmls, error: null };
  });
}
