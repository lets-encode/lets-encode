// A score as the app builds it for a new piece named "Lied", shared by the
// tests that need one to submit, join or align.

import {
  buildFacsimileMei,
  initialFacsimileModel,
  type FacsimileModel,
} from "../mei-facsimile.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";

export const LIED_HEAD = buildPieceHead(
  { title: "Lied", composer: "" },
  emptySourceMetadata(),
  { date: "2026-11-06" },
);

/** The model of a piece with one page per number, the number of its measures. */
export const liedModel = (...measures: number[]): FacsimileModel =>
  initialFacsimileModel(
    measures.map((count, p) => ({
      image: `img/0${p + 1}.jpg`,
      width: 100 * Math.max(4, count),
      height: 200,
      measures: Array.from({ length: count }, (_, k) => ({
        ulx: k * 100,
        uly: 10,
        lrx: k * 100 + 90,
        lry: 90,
      })),
    })),
  );

/** The score of `model` with its page and system breaks written. */
export const scoreOf = (model: FacsimileModel): string =>
  buildFacsimileMei({ ...model, headXml: LIED_HEAD }, { withBreaks: true });
