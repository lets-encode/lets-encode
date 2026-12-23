// Whether the systems of a score leave out the staves without notes, which
// MEI says with @optimize on a score definition.
//
// Pure functions: MEI text in, plain data out. No DOM, forge or network
// access.

/** Whether the systems of the score `mei` leave out staves (@optimize). */
export const optimizes = (mei: string): boolean =>
  /<scoreDef\b[^>]*\soptimize="true"/.test(mei);

/** The score `mei` with @optimize on each of its score definitions. */
export const optimized = (mei: string): string =>
  mei.replace(
    /<scoreDef\b([^>]*)>/g,
    (_, attributes: string) =>
      `<scoreDef optimize="true"${attributes.replace(/\soptimize="[^"]*"/, "")}>`,
  );
