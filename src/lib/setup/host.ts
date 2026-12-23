// What the score definition editor is given by the page that hosts it.

import type { ParsedFacsimile } from "../mei-facsimile.ts";

/** The score to set up. */
export interface SetupInput {
  model: ParsedFacsimile;
  /** Per page (same order as model.pages), the address of its image. */
  imageUrls: string[];
  /** Whether the score holds notation, or the piece has an uploaded encoding. */
  hasNotation: boolean;
  /** Where the viewer's saved work was read from; null for the campaign's score. */
  workSource?: object | null;
}
