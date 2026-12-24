// The score an encoding alignment shows beside the pages. Each movement of the
// encoding stands with its own staves, names, braces, key and time signature,
// and the encoding's changes of key and time signature stand at their measures,
// as the score definition task proposes them later. The measures are those the
// alignment merged (AlignedEncoding.merged), so nothing is merged again. It is
// not written into the campaign.
//
// Pure functions: MEI text and the alignment in, MEI text out. No DOM, forge or
// network access.

import type { AlignedEncoding } from "../encoding-merge.ts";
import { readMeasures } from "../encoding-align.ts";
import {
  encodingMovement,
  withoutSources,
  type PlacedEncoding,
} from "../encoding-movements.ts";
import { proposalOf } from "../encoding-proposal.ts";
import { definitionStates, withoutStaffKeys } from "../encoding-structure.ts";
import {
  buildFacsimileMei,
  DEFAULT_SCORE_DEF,
  parseFacsimileMei,
  type ScoreDefModel,
  type StaffModel,
  type ZoneModel,
} from "../mei-facsimile.ts";
import { children, tagAttribute, withAttr } from "../mei-xml.ts";
import { proposedChanges } from "../setup/segment-definitions.ts";

/** `measure` of the merged score, which has every staff of the encoding, with
    the staves up to `count` and what stands on them. */
function withStaves(measure: string, count: number): string {
  const open = /^<[^>]*>/.exec(measure)![0];
  const inner = measure.slice(open.length).replace(/<\/measure>$/, "");
  const kept = children(inner).flatMap((child) => {
    if (child.name === "staff")
      return Number(tagAttribute(child.tag, "n")) > count ? [] : [child.text];
    const staves = tagAttribute(child.tag, "staff");
    if (!staves) return [child.text];
    const own = staves.split(/\s+/).filter((n) => Number(n) <= count);
    return own.length ? [withAttr(child.text, "staff", own.join(" "))] : [];
  });
  return `${open}${kept.join("")}</measure>`;
}

/** What the encoding's `definitions` before a measure (DefinitionState.kept)
    say of the staves up to `count` beside their keys, which the changes hold. */
const definitionsFor = (definitions: string[], count: number): string =>
  definitions
    .map((text) =>
      withoutStaffKeys(
        text.replace(
          /<staffDef\b[^>]*?(?:\/>|>[\s\S]*?<\/staffDef>)/g,
          (def) => (Number(tagAttribute(def, "n")) > count ? "" : def),
        ),
      ),
    )
    .join("");

/** The score of `aligned` with the encoding's movements, their definitions and
    its changes; the merged score itself where the encoding or the pages have no
    measure. */
export function alignedPreview({
  upload,
  file: measures,
  alignment: { matches },
  passages,
  repeated,
  score,
  merged,
}: Pick<
  AlignedEncoding,
  "upload" | "file" | "alignment" | "passages" | "repeated" | "score" | "merged"
>): string {
  if (!measures.length || !matches.length) return merged.mei;
  const placed: PlacedEncoding = {
    upload,
    measures,
    matches,
    passages,
    repeated,
    states: definitionStates(upload, measures),
  };
  const proposal = proposalOf(placed);
  const parsed = parseFacsimileMei(score);
  const starts = parsed.pages
    .flatMap((page) => page.zones)
    .flatMap(({ division }, i) =>
      i === 0 || division === "mdiv" || proposal[i].division === "mdiv"
        ? [i]
        : [],
    );
  // Every staff up to the last the encoding has in the movement, also one only
  // noted there; each is that of the same number in the merged score.
  const movements = starts.map((from, k) => {
    const held = encodingMovement(placed, {
      from,
      to: starts[k + 1] ?? matches.length,
    });
    const staves = new Map(held.staves.map(({ n, staff }) => [n, staff]));
    const def: ScoreDefModel = {
      ...held.def,
      staves: Array.from(
        { length: Math.max(...staves.keys()) },
        (_, i): StaffModel => ({
          ...(staves.get(i + 1) ?? DEFAULT_SCORE_DEF.staves[0]),
          source: i + 1,
        }),
      ),
    };
    return { from, def };
  });
  const changes = proposedChanges(
    proposal,
    movements.map(({ from, def }) => ({ measure: from, staves: def.staves })),
  );
  let i = 0;
  const pages = parsed.pages.map((page) => ({
    ...page,
    zones: page.zones.map((zone): ZoneModel => {
      const at = i++;
      const starting = at > 0 && starts.includes(at);
      const name = proposal[at].mdivName ?? zone.mdivName;
      return {
        ...zone,
        ...(starting ? { division: "mdiv" as const } : {}),
        ...(name ? { mdivName: name } : {}),
        defChange: changes.has(at),
      };
    }),
  }));
  const [first, ...later] = movements;
  const empty = buildFacsimileMei(
    {
      headXml: parsed.headXml,
      scoreDef: withoutSources(first.def),
      movementDefs: Object.fromEntries(
        later.map(({ from, def }) => [from, withoutSources(def)]),
      ),
      defChanges: Object.fromEntries(changes),
      pages,
    },
    { withBreaks: true, emptyMeasures: true },
  );
  const notes = readMeasures(merged.mei);
  let out = "";
  let last = 0;
  let k = 0;
  readMeasures(empty).forEach(({ start, end }, at) => {
    if (movements[k + 1]?.from === at) k++;
    const { from, def } = movements[k];
    const slot = matches[at];
    const before =
      slot?.part === 0 && at !== from
        ? definitionsFor(placed.states[slot.measure].kept, def.staves.length)
        : "";
    out +=
      empty.slice(last, start) +
      before +
      withStaves(
        merged.mei.slice(notes[at].start, notes[at].end),
        def.staves.length,
      );
    last = end;
  });
  return out + empty.slice(last);
}
