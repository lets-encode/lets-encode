// Inserting a page's transcription into the piece's score: the measures of
// the converted page (an MEI document verovio made from the stitched page
// MusicXML) are matched system by system, left to right, to the skeleton's
// measures of that page, and each matched skeleton measure takes the
// converted measure's content — staves, layers and the control events
// (slurs, dynamics, ties) that reference them. The skeleton's own measure
// tags (xml:id, @n, @facs), its page and system breaks and everything outside
// the page stay as they are. Each system's staves are written as `printed`
// gives them: a printed staff takes the converted staff of its number; a
// staff the system leaves out rests (an mRest in each layer `unprinted`
// gives, else in layer 1) or, where `unprinted` says so, holds an mSpace,
// keeping any clef change verovio placed on it. Key and meter changes verovio writes
// as a `<scoreDef>` before a measure go before the skeleton measure it fills.
// What the page's first system changes against the page start (`opening`,
// from the stitching) is written by the insertion itself: a clef as the first
// element of the staff's layer in the page's first measure, a key or meter as
// a `<scoreDef>` before that measure. A printed staff's layers can be
// numbered by the parts it carries, and a system can open with a
// `<scoreDef>` of its own (which staves it shows, under which names).
// Verovio's @dur.ppq is left out: it counts in each staff's own MusicXML
// divisions, and the score declares no @ppq to read it by.
// Regex over the document text, no DOM.

import { pageOfLocator } from "./campaign-graph.ts";
import { readMeasures } from "./encoding-align.ts";
import { parseScoreDef } from "./mei-facsimile.ts";
import { keysigFor } from "./omr-musicxml.ts";
import { segmentSpan } from "./mei-page-splice.ts";
import { elementsNamed } from "./mei-xml.ts";
import type { PageOpening } from "./omr-stitch.ts";

/**
 * How a staff a system does not print is written: the layers (1-based) that
 * hold an mRest, or 'space' for an mSpace in layer 1.
 */
export type UnprintedStaff = number[] | "space";

export interface DraftInsertion {
  mei: string;
  /** Skeleton measures that received content. */
  filled: number;
  /** What did not line up: a system with more boxes than transcribed measures, or the reverse. */
  warnings: string[];
}

const MEASURE_OR_SCOREDEF =
  /<scoreDef\b[^>]*\/>|<scoreDef\b[^>]*>[\s\S]*?<\/scoreDef>|<measure\b[^>]*>[\s\S]*?<\/measure>|<measure\b[^>]*\/>/g;

/**
 * The `<measure>` elements of a converted document's sections in order, each
 * with its inner content and the `<scoreDef>` elements since the measure
 * before it.
 */
function measuresOf(
  mei: string,
): { text: string; inner: string; before: string }[] {
  const sections = mei.slice(Math.max(0, mei.search(/<section\b/)));
  const measures: { text: string; inner: string; before: string }[] = [];
  let before = "";
  for (const text of sections.match(MEASURE_OR_SCOREDEF) ?? []) {
    if (text.startsWith("<scoreDef")) {
      // Only a key or meter change, without verovio's ppq, which also makes up scoreDefs of its own.
      if (
        /<(keySig|meterSig)\b|\s(keysig|meter\.(count|unit|sym))=/.test(text)
      ) {
        before += text.replace(/^(<scoreDef\b[^>]*?)\s+ppq="[^"]*"/, "$1");
      }
      continue;
    }
    measures.push({
      text,
      inner: /\/>$/.test(text)
        ? ""
        : text.replace(/^<measure\b[^>]*>/, "").replace(/<\/measure>$/, ""),
      before,
    });
    before = "";
  }
  return measures;
}

/** An MEI `<clef>` for a clef token (`G2`, `F4`, `G2-1`, `perc`, `TAB`; see `clefXml`). */
function meiClef(token: string): string {
  const m = /^([A-Z])(\d)([+-]\d)?$/.exec(token);
  if (!m) return `<clef shape="${token === "TAB" ? "TAB" : "perc"}"/>`;
  const octaves = Math.abs(Number(m[3] ?? 0));
  const dis = octaves
    ? ` dis="${octaves === 1 ? 8 : octaves === 2 ? 15 : 22}" dis.place="${Number(m[3]) < 0 ? "below" : "above"}"`
    : "";
  return `<clef shape="${m[1]}" line="${m[2]}"${dis}/>`;
}

/**
 * A `<scoreDef>` for the key and meter the page's first system changes, or ''
 * when it changes neither. A staff written in another key than the score's
 * (a transposing instrument) gets its own in a `<staffDef>`.
 */
function openingScoreDef(opening: PageOpening): string {
  const fifths = opening.fifths;
  const own =
    fifths === null
      ? []
      : (opening.keys ?? []).flatMap((k, i) =>
          k === fifths
            ? []
            : [
                `<staffDef n="${i + 1}"><keySig sig="${keysigFor(k)}"/></staffDef>`,
              ],
        );
  const key = fifths !== null ? `<keySig sig="${keysigFor(fifths)}"/>` : "";
  const staves = own.length ? `<staffGrp>${own.join("")}</staffGrp>` : "";
  const time = opening.time
    ? opening.time.symbol
      ? `<meterSig sym="${opening.time.symbol}"/>`
      : `<meterSig count="${opening.time.beats}" unit="${opening.time.beatType}"/>`
    : "";
  return key || time ? `<scoreDef>${key}${time}${staves}</scoreDef>` : "";
}

/** Staff content with `clef` as the first element of its first layer. */
const withLeadingClef = (content: string, clef: string): string =>
  /^\s*<layer\b[^>]*\/>/.test(content)
    ? content.replace(/^\s*<layer\b([^>]*?)\s*\/>/, `<layer$1>${clef}</layer>`)
    : content.replace(/<layer\b[^>]*>/, (tag) => `${tag}${clef}`);

// The self-closing form comes first, so it never runs on to the next </staff>.
const STAFF = /<staff\b[^>]*\/>|<staff\b[^>]*>[\s\S]*?<\/staff>/g;

/**
 * Staff content with every `<clef>` inside a `<bTrem>` or `<fTrem>` moved to
 * just after it. Verovio's MusicXML import puts the next system's clef change
 * inside a tremolo that ends an overfull measure, where MEI allows only notes
 * and chords.
 */
function clefsOutOfTremolos(content: string): string {
  return content.replace(/<(bTrem|fTrem)\b[^>]*>[\s\S]*?<\/\1>/g, (tremolo) => {
    const clefs = tremolo.match(/<clef\b[^>]*\/>/g);
    return clefs
      ? tremolo.replace(/\s*<clef\b[^>]*\/>/g, "") + clefs.join("")
      : tremolo;
  });
}

/**
 * Staff content with its layers numbered by `parts` (0-based part indices,
 * ascending): converted layer k becomes layer parts[k − 1] + 1; a layer
 * beyond the parts follows the last part's number on.
 */
function layersByPart(content: string, parts: number[]): string {
  return content.replace(
    /(<layer\b[^>]*?\sn=")(\d+)"/g,
    (_, head: string, k: string) => {
      const i = Number(k) - 1;
      const n =
        i < parts.length
          ? parts[i] + 1
          : parts[parts.length - 1] + 1 + i - parts.length + 1;
      return `${head}${n}"`;
    },
  );
}

/**
 * A measure's staves 1…staffCount from converted content: a staff in
 * `printed` (staff numbers) takes the converted staff's content, with
 * `leadingClefs` (staff n → MEI clef) put first in its layer and its layers
 * numbered by `layerParts` (staff n → the parts it carries) where given; the
 * others are written as `unprinted` gives (an mRest in layer 1 where it
 * gives nothing), followed in their first layer by the clefs their converted
 * content holds. The converted control events follow.
 */
function measureStaves(
  content: string,
  staffCount: number,
  printed: Set<number>,
  leadingClefs: Map<number, string> = new Map(),
  unprinted: Map<number, UnprintedStaff> = new Map(),
  layerParts: Map<number, number[]> = new Map(),
): string {
  const convertedStaves = content.match(STAFF) ?? [];
  const byN = new Map(
    convertedStaves.map((staff) => [
      Number(/\bn="(\d+)"/.exec(staff)?.[1]),
      staff,
    ]),
  );
  const staves = Array.from({ length: staffCount }, (_, i) => {
    const n = i + 1;
    const converted = byN.get(n);
    if (!printed.has(n)) {
      const clefs = converted?.match(/<clef\b[^>]*\/>/g)?.join("") ?? "";
      const how = unprinted.get(n) ?? [1];
      const layers =
        how === "space"
          ? `<layer n="1"><mSpace/>${clefs}</layer>`
          : how
              .map(
                (l, k) =>
                  `<layer n="${l}"><mRest/>${k === 0 ? clefs : ""}</layer>`,
              )
              .join("");
      return `<staff n="${n}">${layers}</staff>`;
    }
    const inner =
      !converted || /\/>$/.test(converted)
        ? '<layer n="1"/>'
        : clefsOutOfTremolos(
            converted.replace(/^<staff\b[^>]*>/, "").replace(/<\/staff>$/, ""),
          );
    const clef = leadingClefs.get(n);
    const parts = layerParts.get(n);
    const layered = parts?.length ? layersByPart(inner, parts) : inner;
    return `<staff n="${n}">${clef ? withLeadingClef(layered, clef) : layered}</staff>`;
  });
  const controlEvents = convertedStaves
    .reduce((rest, staff) => rest.replace(staff, ""), content)
    .trim();
  return staves.join("\n") + (controlEvents ? `\n${controlEvents}` : "");
}

/**
 * A skeleton measure with `content` in place of its inner content, keeping
 * its start tag (repeat barlines) and the navigation signs the measure
 * correction wrote (<repeatMark>, a To Coda <dir>).
 */
function withContent(measure: string, content: string): string {
  const open = /^<measure\b[^>]*?>/.exec(measure)![0].replace(/\/>$/, ">");
  const signs = (
    measure.match(
      /<repeatMark\b[^>]*\/>|<repeatMark\b[^>]*>[^<]*<\/repeatMark>|<dir\b[^>]*>[^<]*<\/dir>/g,
    ) ?? []
  ).map((sign) => `                  ${sign}`);
  return `${open}\n${[content, ...signs].join("\n")}\n               </measure>`;
}

/**
 * Put the converted page's measures into the skeleton's measures of the page
 * `locator` (`surface-N`) names. Systems are the runs of skeleton measures
 * opened by a `<pb>` or `<sb>`; the converted document's systems are given by
 * `measuresPerSystem` (what the stitching produced), one entry per skeleton
 * system, and a different system count is refused. `printed` gives, per
 * system, the staff numbers it prints, and `unprinted`, per system, how the
 * staves it does not print are written. `opening` is what the page's first
 * system changes against the page start. `layerParts` gives, per system, the
 * parts each printed staff carries, which number its layers; `systemScoreDefs`
 * a `<scoreDef>` to open each system with ('' for none). With `segment`, only
 * the measures of that larger segment (mei-segments.ts) on the page are
 * filled, its systems being those with such measures, with `staffCount`
 * staves; the score's own changes of key and meter stay the only ones.
 */
export function insertPageDraft(
  skeleton: string,
  locator: string,
  converted: string,
  measuresPerSystem: number[],
  printed: Set<number>[],
  opening: PageOpening = { clefs: [], fifths: null, time: null },
  unprinted: Map<number, UnprintedStaff>[] = [],
  layerParts: Map<number, number[]>[] = [],
  systemScoreDefs: string[] = [],
  segment?: { id: string; staffCount: number },
): DraftInsertion {
  const warnings: string[] = [];
  const page = pageOfLocator(locator);
  const pbTag = new RegExp(`<pb\\b[^>]*\\bfacs="#${locator}"[^>]*>`);
  const pb = pbTag.exec(skeleton);
  if (!pb) throw new Error(`No page break found for ${locator}.`);
  let from = pb.index + pb[0].length;
  const nextPb = /<pb\b[^>]*>/g;
  nextPb.lastIndex = from;
  const next = nextPb.exec(skeleton);
  let to = next ? next.index : skeleton.length;
  if (segment) {
    const own = segmentSpan(skeleton, segment.id);
    if (!own) throw new Error(`The score has no segment ${segment.id}.`);
    from = Math.max(from, own.from);
    to = Math.max(from, Math.min(to, own.to));
  }
  const span = skeleton.slice(from, to);

  // The skeleton's systems on this page: measures grouped at each <sb>.
  const systems: { text: string; inner: string }[][] = [[]];
  for (const token of span.match(
    /<sb\b[^>]*>|<measure\b[^>]*>[\s\S]*?<\/measure>|<measure\b[^>]*\/>/g,
  ) ?? []) {
    if (token.startsWith("<sb")) {
      if (systems[systems.length - 1].length) systems.push([]);
      continue;
    }
    systems[systems.length - 1].push({
      text: token,
      inner: /\/>$/.test(token)
        ? ""
        : token.replace(/^<measure\b[^>]*>/, "").replace(/<\/measure>$/, ""),
    });
  }
  if (!systems[0].length) systems.shift();

  const staffCount =
    segment?.staffCount ?? parseScoreDef(skeleton).staves.length;
  const convertedMeasures = measuresOf(
    converted.replace(/\s+dur\.ppq="[^"]*"/g, ""),
  );
  if (systems.length !== measuresPerSystem.length) {
    throw new Error(
      `Page ${page}: ${systems.length} system(s) of measure boxes, ${measuresPerSystem.length} transcribed.`,
    );
  }

  const leadingClefs = new Map<number, string>();
  opening.clefs.forEach((token, k) => {
    if (token) leadingClefs.set(k + 1, meiClef(token));
  });
  const startScoreDef = openingScoreDef(opening);

  // `opening` describes the first system with transcribed measures.
  const opens = measuresPerSystem.findIndex((count) => count > 0);
  let filled = 0;
  let cursor = 0;
  let result = span;
  for (const [s, system] of systems.entries()) {
    const available = measuresPerSystem[s] ?? 0;
    const take = Math.min(system.length, available);
    if (system.length !== available) {
      warnings.push(
        `Page ${page}, system ${s + 1}: ${system.length} measure box(es), ${available} measure(s) transcribed.`,
      );
    }
    for (let i = 0; i < take; i++) {
      const measure = convertedMeasures[cursor + i];
      if (!measure) break;
      const content = measure.inner;
      const first = s === opens && i === 0;
      const staves = measureStaves(
        content,
        staffCount,
        printed[s] ?? new Set(),
        first ? leadingClefs : undefined,
        unprinted[s],
        layerParts[s],
      );
      const before =
        (i === 0 ? (systemScoreDefs[s] ?? "") : "") +
        (first ? startScoreDef : "") +
        (segment ? "" : measure.before);
      result = result.replace(
        system[i].text,
        () => before + withContent(system[i].text, staves),
      );
      filled++;
    }
    cursor += available;
  }
  return {
    mei: skeleton.slice(0, from) + result + skeleton.slice(to),
    filled,
    warnings,
  };
}

/**
 * Whether one of the measures `from` up to, not including, `to` of `mei` (by
 * ordinal) has content in a layer. The measures of a piece prepared by OMR
 * have empty layers until an encoding of them is accepted.
 */
export const holdsEncoding = (mei: string, from: number, to: number): boolean =>
  readMeasures(mei)
    .slice(from, to)
    .some(({ start, end }) =>
      [...elementsNamed(mei.slice(start, end), "layer", true)].some(
        (layer) => layer.inner.trim() !== "",
      ),
    );
