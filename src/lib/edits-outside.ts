// What a submission of one part of a score changes outside that part. Such
// changes are not taken over (mei-page-splice.ts); the acceptance names them.
// Pure functions: MEI text and a unified diff in, text out.

import { pageOfLocator, segmentOfLocator } from "./campaign-graph.ts";
import { labelRanges, readMeasures } from "./encoding-align.ts";
import { pageSpan, segmentSpan } from "./mei-page-splice.ts";

/**
 * `text` before the changes of `patch`, the hunks of a unified diff that led
 * to it; null when the patch does not fit the text.
 */
export function beforePatch(text: string, patch: string): string | null {
  const after = text.split("\n");
  const before: string[] = [];
  let at = 0;
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      // A hunk without lines after it names the line before it.
      const start = Number(hunk[1]) - (hunk[2] === "0" ? 0 : 1);
      if (start < at) return null;
      before.push(...after.slice(at, start));
      at = start;
    } else if (line.startsWith("-")) before.push(line.slice(1));
    else if (line.startsWith("+") || line.startsWith(" ")) {
      if (after[at] !== line.slice(1)) return null;
      if (line.startsWith(" ")) before.push(line.slice(1));
      at++;
    }
  }
  return [...before, ...after.slice(at)].join("\n");
}

/**
 * The numbers of the measures outside the page or segment `locator` that the
 * submitted score `fork` changes, adds or removes against the score it
 * started from (`patch`, the pull request's diff of it), as ranges ("12–14,
 * 20"); "" for none, for a task of another kind, and where the diff is
 * missing or does not fit. The xml:ids and the whitespace between tags are
 * not compared.
 */
export function editsOutside(
  fork: string,
  patch: string | undefined,
  locator: string,
): string {
  const segment = segmentOfLocator(locator);
  if (segment === null && pageOfLocator(locator) === null) return "";
  const start = patch ? beforePatch(fork, patch) : null;
  if (start === null) return "";
  const outside = (mei: string) => {
    const span =
      segment === null ? pageSpan(mei, locator) : segmentSpan(mei, segment);
    return readMeasures(mei).map((measure) => ({
      measure,
      outside: !!span && (measure.end <= span.from || measure.start >= span.to),
      content: mei
        .slice(measure.start, measure.end)
        .replace(/\s+xml:id="[^"]*"/g, "")
        .replace(/>\s+</g, "><"),
    }));
  };
  const [was, is] = [outside(start), outside(fork)];
  const differing = (list: typeof was, other: typeof was, missing: boolean) => {
    const contents = new Map(other.map((m) => [m.measure.id, m.content]));
    return labelRanges(
      list.map((m) => m.measure),
      list.flatMap((m, i) => {
        const content = contents.get(m.measure.id);
        return m.outside &&
          (missing ? content === undefined : content !== m.content)
          ? [i]
          : [];
      }),
    );
  };
  return [differing(is, was, false), differing(was, is, true)]
    .filter(Boolean)
    .join(", ");
}
