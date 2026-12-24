import type { MeasureBox } from "../mei-facsimile.ts";
import type { OmrRecord } from "../omr-record.ts";

/**
 * The recognition record of a piece: per page, each staff's box and its
 * transcription, null for a failed one. Staff k of page p is the zone
 * `staff-zone-<p>-<k>`, both from 1.
 */
export const omrRecord = (
  pages: { box: MeasureBox; musicxml: string | null }[][],
): OmrRecord => ({
  cropMargin: 0.9,
  staffPipeline: { name: "mzk-staff", version: "1" },
  staffModel: null,
  transcribed: "",
  pages: pages.map((staves, p) => ({
    n: p + 1,
    image: `img/${p + 1}.jpg`,
    staves: staves.map(({ box, musicxml }, k) => ({
      zone: `staff-zone-${p + 1}-${k + 1}`,
      box,
      musicxml,
      error: "",
    })),
  })),
});
