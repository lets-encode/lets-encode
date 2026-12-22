// Converting an uploaded MEI file of a version before 5 with Verovio, and
// naming what Verovio does not carry over.

import { readMeasures } from "./encoding-align.ts";
import { measureAt } from "./encoding-check.ts";
import { addXmlIds } from "./mei-ids.ts";
import { startTags, tagAttribute, tagsIn, type TagAt } from "./mei-xml.ts";
import { createToolkit } from "./verovio-toolkit.ts";

/**
 * The MEI version before 5 a file declares ("4.0.1", "2013"); null for a
 * later one, and for a file that declares none.
 */
export function oldMeiVersion(mei: string): string | null {
  const root = [...startTags(mei, "mei")][0]?.tag ?? "";
  const version = tagAttribute(root, "meiversion") ?? "";
  // The versions before 3.0.0 are named by year.
  const major = parseInt(version, 10);
  return major < 5 || major > 2000 ? version : null;
}

/**
 * The file as Verovio writes it, and a sentence that says it was converted
 * and what is missing from it; null when Verovio cannot read it.
 */
export async function convertOldMei(
  original: string,
): Promise<{ mei: string; warning: string } | null> {
  const toolkit = await createToolkit();
  const withIds = addXmlIds(original);
  let mei: string;
  try {
    // Without mdivAll only the first movement is written.
    toolkit.setOptions({ mdivAll: true });
    if (!toolkit.loadData(withIds)) return null;
    mei = toolkit.getMEI();
  } catch (e) {
    console.warn("[mei-convert] Verovio failed:", String(e));
    return null;
  }
  const lost = lostIn(withIds, mei);
  return {
    mei,
    warning:
      `Converted from MEI ${oldMeiVersion(original)} to the current version.` +
      (lost.length ? ` Not carried over: ${lost.join("; ")}.` : ""),
  };
}

/**
 * What of the music of `before` is missing from `after`, by the elements'
 * xml:ids: whole elements, and attributes of an element that got no other
 * attribute in their place. Each kind is named once, with its number and the
 * first measure it is missing from.
 */
export function lostIn(before: string, after: string): string[] {
  const kept = new Map<string, TagAt>();
  for (const tag of tagsIn(after)) {
    const id = tag.attributes?.get("xml:id");
    if (id !== undefined) kept.set(id, tag);
  }
  const measures = readMeasures(before);
  const lost = new Map<string, { count: number; measure: string }>();
  const add = (what: string, at: number) => {
    const known = lost.get(what);
    if (known) known.count++;
    else lost.set(what, { count: 1, measure: measureAt(measures, at) });
  };
  const [body] = startTags(before, "body");
  for (const tag of tagsIn(before, body.start + body.tag.length)) {
    if (tag.name === "body") break;
    if (tag.kind === "end") continue;
    const now = kept.get(tag.attributes?.get("xml:id") ?? "");
    if (!now) {
      add(`<${tag.name}>`, tag.start);
      continue;
    }
    const names = [...(tag.attributes?.keys() ?? [])];
    const renamed = [...now.attributes!.keys()].some((n) => !names.includes(n));
    if (renamed) continue;
    for (const name of names)
      if (!now.attributes!.has(name))
        add(
          `${name}="${tag.attributes!.get(name)}" on <${tag.name}>`,
          tag.start,
        );
  }
  return [...lost].map(([what, { count, measure }]) => {
    const times = count > 1 ? `, ${count} times` : "";
    const where = measure
      ? ` (${count > 1 ? "first in " : ""}measure ${measure})`
      : "";
    return what + times + where;
  });
}
