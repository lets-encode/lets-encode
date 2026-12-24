// The names of the files that stand beside a piece's score, in its directory.

const beside = (fragment: string, name: string): string =>
  `${fragment.slice(0, fragment.lastIndexOf("/") + 1)}${name}`;

/** The layout model's raw output. */
export const layoutRecordPath = (fragment: string): string =>
  beside(fragment, "layout.json");

/** The corrected layout boxes. */
export const correctedLayoutPath = (fragment: string): string =>
  beside(fragment, "layout-corrected.json");

/** The recognition record. */
export const omrRecordPath = (fragment: string): string =>
  beside(fragment, "omr.xml");

/** The alignment record of an uploaded encoding. */
export const alignmentPath = (fragment: string): string =>
  beside(fragment, "alignment.json");
