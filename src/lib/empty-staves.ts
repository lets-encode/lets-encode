// Whether the systems of a score leave out the staves without notes, which
// MEI says with @optimize on a score definition.
//
// Pure functions: MEI text in, plain data out. No DOM, forge or network
// access.

import { startTags } from "./mei-xml.ts";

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

/**
 * The score `mei` for rendering, with the page break a later movement opens
 * with at the end of the movement before it. A break inside the movement has
 * Verovio 6.4 count its first system as a later one, which leaves out staves.
 */
export function withBreaksBeforeMovements(mei: string): string {
  let out = mei;
  // From the last movement on, so the offsets before it hold.
  for (const { start } of [...startTags(mei, "mdiv")].slice(1).reverse()) {
    const measure = out.indexOf("<measure", start);
    const end = out.lastIndexOf("</section>", start);
    if (measure < 0 || end < 0) continue;
    const pb = [...startTags(out.slice(start, measure), "pb")][0];
    if (!pb?.tag.endsWith("/>")) continue;
    const at = start + pb.start;
    out =
      out.slice(0, end) +
      pb.tag +
      out.slice(end, at) +
      out.slice(at + pb.tag.length);
  }
  return out;
}
