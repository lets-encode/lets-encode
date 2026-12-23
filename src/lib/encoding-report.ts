// What the organiser is told about an uploaded encoding that is accepted: its
// size, and notes on what may be missing from it and what the platform does
// not keep. None of it refuses the encoding (encoding-check.ts does).
//
// Pure functions: MEI text in, sentences out. No DOM, forge or network
// access.

import {
  measuresIn,
  readMeasures,
  type MeasureInfo,
} from "./encoding-align.ts";
import { measureAt } from "./encoding-check.ts";
import { unevenMeasures } from "./encoding-durations.ts";
import {
  definitionStates,
  meterOf,
  movementStarts,
  type DefinitionState,
} from "./encoding-structure.ts";
import { encodingSurfaces, matchSurfaces } from "./encoding-surfaces.ts";
import { licenseById } from "./licenses.ts";
import type { ScoreDefModel } from "./mei-facsimile.ts";
import { parseMeiHeader } from "./mei-header.ts";
import {
  elementsNamed,
  firstElementNamed,
  startTags,
  tagAttribute,
  tagsIn,
  textOf,
} from "./mei-xml.ts";
import { transpositionFromLabel } from "./transposition.ts";

/** One note on an encoding. */
export interface ReportNote {
  text: string;
  /** What it means and what can be done, for a tooltip. */
  help: string;
  /** The places, names or reason it is about; at least one. */
  list: string[];
}

export interface EncodingReport {
  /** The size of the encoding: "2 movements", "424 measures". */
  counts: string[];
  /** What the organiser may have to correct, add or decide. */
  check: ReportNote[];
  /** What else the platform does with the encoding. */
  info: ReportNote[];
  /** The licence statement of its header; "" for none. */
  licence: string;
}

const counted = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * The report on an encoding. `pages` are the addresses of the IIIF images the
 * campaign's pages come from, "" for a page from a file.
 */
export function encodingReport(mei: string, pages: string[]): EncodingReport {
  const measures = readMeasures(mei);
  const states = definitionStates(mei, measures);
  const definitions = [...new Set(states.map(({ def }) => def))];
  const present = (notes: (ReportNote | null)[]) =>
    notes.filter((note) => note !== null);
  return {
    counts: counts(mei, measures, states),
    check: present([
      versionsNote(mei, measures),
      creditsNote(mei),
      transpositionNote(definitions),
      metersNote(mei, measures, states),
      durationsNote(mei, measures),
      numbersNote(mei, measures),
    ]),
    info: present([
      facsimileNote(mei, pages),
      playersNote(definitions),
      expansionNote(mei),
    ]),
    licence: licenceIn(mei),
  };
}

/** How many measures and staves an encoding has: "33 measures", "3 to 5
    staves" where its movements open with different numbers of staves. */
export function encodingSize(mei: string): string[] {
  const measures = readMeasures(mei);
  return sizeOf(mei, measures, definitionStates(mei, measures));
}
function sizeOf(
  mei: string,
  measures: MeasureInfo[],
  states: DefinitionState[],
): string[] {
  const opening = [0, ...movementStarts(mei, measures).keys()].flatMap((m) =>
    states[m] ? [states[m].def.staves.length] : [],
  );
  const [few, many] = [Math.min(...opening), Math.max(...opening)];
  return [
    counted(measuresIn(measures), "measure"),
    few < many ? `${few} to ${many} staves` : counted(many, "staff", "staves"),
  ];
}

/** U10: movements, sections, measures, staves, and pages where breaks give them. */
function counts(
  mei: string,
  measures: MeasureInfo[],
  states: DefinitionState[],
): string[] {
  // The movements and the innermost sections that hold measures.
  const movements = new Set<number>();
  const sections = new Set<number>();
  const open: { name: string; start: number }[] = [];
  for (const { name, kind, start } of tagsIn(mei)) {
    if (name === "measure" && kind !== "end") {
      for (const [division, holding] of [
        ["mdiv", movements],
        ["section", sections],
      ] as const) {
        const inside = open.filter((element) => element.name === division);
        if (inside.length) holding.add(inside[inside.length - 1].start);
      }
    } else if (name === "mdiv" || name === "section") {
      if (kind === "start") open.push({ name, start });
      else if (kind === "end") open.pop();
    }
  }
  const pages = measures.filter((measure) => measure.pageStart).length;
  return [
    counted(movements.size, "movement"),
    ...(sections.size > movements.size
      ? [counted(sections.size, "section")]
      : []),
    ...sizeOf(mei, measures, states),
    ...(pages > 1 ? [counted(pages, "page")] : []),
  ];
}

/**
 * U11: places where a measure's number does not follow on the one before.
 * Numbers start again with a movement, a second ending may repeat those of
 * the first and be followed by the number after the longer one, and the two
 * halves of a divided measure may share theirs. A measure numbered with text
 * ("X1") is not counted.
 */
function numbersNote(mei: string, measures: MeasureInfo[]): ReportNote | null {
  const movements = movementStarts(mei, measures);
  const jumps: string[] = [];
  let before: MeasureInfo | null = null;
  /** The number before the first of a row of endings, and their highest. */
  let beforeEndings = NaN;
  let highest = NaN;
  measures.forEach((measure, i) => {
    if (movements.has(i)) before = null;
    if (!/^\d+$/.test(measure.label)) return;
    const n = Number(measure.label);
    if (before) {
      const last = Number(before.label);
      if (measure.ending !== null && before.ending === null)
        beforeEndings = highest = last;
      if (before.ending !== null) highest = Math.max(highest, last);
      const next =
        n === last + before.span ||
        (n === last && (measure.pickup || before.pickup)) ||
        (measure.ending !== null &&
          before.ending !== null &&
          measure.ending !== before.ending &&
          n === beforeEndings + 1) ||
        (measure.ending === null &&
          before.ending !== null &&
          n === highest + 1);
      if (!next) jumps.push(`${last} → ${n}`);
    }
    before = measure;
  });
  return jumps.length
    ? {
        text: `The measure numbers do not follow on at ${counted(jumps.length, "place")}`,
        help: "A gap can mean that measures are missing from the file, a repeated number that they are in it twice. Numbers that start again can mean that a new movement is not marked.",
        list: jumps,
      }
    : null;
}

/** U12: measures whose durations do not add up. */
function durationsNote(
  mei: string,
  measures: MeasureInfo[],
): ReportNote | null {
  const uneven = unevenMeasures(mei, measures);
  if (!uneven.length) return null;
  const list = uneven.map(({ label, staves }) => {
    const parts = (["short", "long"] as const).flatMap((kind) => {
      const which = [...staves].flatMap(([n, k]) => (k === kind ? [n] : []));
      return which.length
        ? [
            `${which.length > 1 ? "staves" : "staff"} ${which.join(", ")} too ${kind}`,
          ]
        : [];
    });
    return `${label}: ${parts.join("; ")}`;
  });
  return {
    text: `The durations of ${counted(uneven.length, "measure")} do not add up to the time signature`,
    help: "Pickups and measures divided by a repeat or a break are not counted. The measures can be corrected in the file before the upload or in the encoding tasks.",
    list,
  };
}

/** A time signature in words: "3/4", "common time". */
const meterText = ({
  meterCount,
  meterUnit,
  meterSym,
}: Pick<ScoreDefModel, "meterCount" | "meterUnit" | "meterSym">): string =>
  meterSym ? `${meterSym} time` : `${meterCount}/${meterUnit}`;

/**
 * Staves with another time signature than the one the platform keeps for all
 * of them, at the opening of a movement and at each change. A staff has the
 * signature of the last definition that states one for it or for the score; a
 * staff for which none is stated is not named.
 */
function metersNote(
  mei: string,
  measures: MeasureInfo[],
  states: DefinitionState[],
): ReportNote | null {
  const movements = movementStarts(mei, measures);
  const list: string[] = [];
  const named = new Set<number>();
  let movement = 0;
  /** The signature stated for the score, and those of single staves. */
  let score: string | null = null;
  const own = new Map<number, string>();
  let before = "";
  measures.forEach(({ leading, label }, m) => {
    const opens = m === 0 || movements.has(m);
    if (opens) {
      movement++;
      score = null;
      own.clear();
      before = "";
    }
    if (!leading.length) return;
    for (const definition of leading) {
      const [tag] = /^<[^>]*>/.exec(definition)!;
      if (tag.startsWith("<scoreDef")) {
        const staves = definition.search(/<staff(?:Grp|Def)\b/);
        const stated = meterOf(
          tag,
          definition.slice(tag.length, staves < 0 ? undefined : staves),
        );
        if (stated) {
          score = meterText(stated);
          own.clear();
        }
      }
      for (const staff of elementsNamed(definition, "staffDef", true)) {
        const stated = meterOf(staff.tag, staff.inner);
        if (stated)
          own.set(Number(tagAttribute(staff.tag, "n")), meterText(stated));
      }
    }
    const { def } = states[m];
    const kept = meterText(def);
    /** The staves of each signature that is not kept. */
    const others = new Map<string, number[]>();
    def.staves.forEach((_, i) => {
      const meter = own.get(i + 1) ?? score;
      if (meter === null || meter === kept) return;
      others.set(meter, [...(others.get(meter) ?? []), i + 1]);
    });
    const parts = [...others].map(
      ([meter, staves]) =>
        `${staves.length > 1 ? "staves" : "staff"} ${staves.join(", ")} in ${meter}`,
    );
    const place = parts.length ? `${parts.join("; ")}; kept: ${kept}` : "";
    if (place && place !== before) {
      for (const staves of others.values())
        for (const n of staves) named.add(n);
      const at = opens ? "opening" : `measure ${label || m + 1}`;
      list.push(
        movements.size > 1
          ? `Movement ${movement}, ${at}: ${place}`
          : `${at[0].toUpperCase()}${at.slice(1)}: ${place}`,
      );
    }
    before = place;
  });
  return list.length
    ? {
        text: `${counted(named.size, "staff has a time signature of its own", "staves have time signatures of their own")}, which ${named.size === 1 ? "is" : "are"} not kept`,
        help: "The platform keeps one time signature for all staves, the one named as kept; the notes stay as they are. If the file is wrong, correct it and add it again. If it is right, the other time signatures have to be added to the finished score after the campaign.",
        list,
      }
    : null;
}

/** The names on a staff: those of the groups it stands in, and its own. */
function staffNames({ staves, groups }: ScoreDefModel, index: number): string {
  return [
    ...groups
      .filter(({ start, end }) => start <= index + 1 && index + 1 <= end)
      .map(({ label }) => label),
    staves[index].label,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Whether a staff name names several instruments ("Flöte II, Piccolo"). */
const severalInstruments = (name: string): boolean =>
  name
    .split(/[,/&+]|\s(?:und|and|e|ed|et|u\.)\s/i)
    .filter((part) =>
      /\p{L}{3,}/u.test(part.replace(/\b(?:[IVX]+|flat|sharp)\b/g, "")),
    ).length > 1;

/**
 * U13: staves named as one transposing instrument that have no transposition
 * in any definition of the file, neither the staff nor its layers. A clef
 * that displaces the octave counts as one.
 */
function transpositionNote(definitions: ScoreDefModel[]): ReportNote | null {
  const missing = new Map<number, string>();
  const stated = new Set<number>();
  for (const definition of definitions)
    definition.staves.forEach((staff, i) => {
      const name = staffNames(definition, i);
      if (
        [staff, ...(staff.layers ?? [])].some(
          ({ transDiat, transSemi }) => transDiat || transSemi,
        ) ||
        staff.clefDis
      )
        stated.add(i);
      else if (
        !missing.has(i) &&
        !severalInstruments(name) &&
        transpositionFromLabel(name.replaceAll("ß", "ss"))
      )
        missing.set(i, name);
    });
  const list = [...missing].flatMap(([i, name]) =>
    stated.has(i) ? [] : [`Staff ${i + 1} (${name})`],
  );
  return list.length
    ? {
        text: `${counted(list.length, "staff", "staves")} of transposing instruments ${list.length === 1 ? "has" : "have"} no transposition`,
        help: "The notes then sound as they are written. The transposition can be entered in the score definition task.",
        list,
      }
    : null;
}

/**
 * U14: the people the header credits with the encoding. The composer and the
 * lyricist belong to the piece, and a name without a role (a publisher) to
 * its source.
 */
function creditsNote(mei: string): ReportNote | null {
  const people = (parseMeiHeader(mei)?.contributors ?? []).filter(
    ({ role }) => role && role !== "composer" && role !== "lyricist",
  );
  return people.length
    ? {
        text: `${counted(people.length, "credit")} in the file's header ${people.length === 1 ? "is" : "are"} not carried over`,
        help: "The platform writes the header from what is entered in the next steps. To keep a name, add it there under “Other contributors”, in the view “Detailed”.",
        list: people.map(({ name, role }) => `${name} (${role})`),
      }
    : null;
}

/**
 * U15: several versions of whole measures or staves. The encoding alignment
 * reads all of them; versions inside a staff it keeps as they are.
 */
function versionsNote(mei: string, measures: MeasureInfo[]): ReportNote | null {
  const places = new Map<number, string>();
  const open: { name: string; start: number }[] = [];
  for (const { name, kind, start } of tagsIn(mei, mei.indexOf("<music"))) {
    if (name === "app" || name === "choice") {
      if (kind === "start") open.push({ name, start });
      else if (kind === "end") open.pop();
    } else if (
      open.length &&
      kind !== "end" &&
      (name === "measure" || name === "staff") &&
      !places.has(open[0].start)
    ) {
      const label = measureAt(measures, start);
      places.set(
        open[0].start,
        `<${open[0].name}>${label ? `, measure ${label}` : ""}`,
      );
    }
  }
  return places.size
    ? {
        text: `${counted(places.size, "passage")} ${places.size === 1 ? "has" : "have"} several versions of whole measures or staves`,
        help: "The encoding alignment cannot choose between versions: it reads those of a measure as measures one after the other. Keep one version in the file and add it again.",
        list: [...places.values()],
      }
    : null;
}

/**
 * U15: the playing orders, which the alignment leaves out. Verovio
 * adds one to every file it converts from MusicXML; alone, it is not noted.
 */
function expansionNote(mei: string): ReportNote | null {
  const names = [...startTags(mei, "expansion")].map(
    ({ tag }) =>
      tagAttribute(tag, "label") ??
      tagAttribute(tag, "xml:id") ??
      "without a name",
  );
  const converted = mei.includes("Transcoded from MusicXML");
  return names.length > (converted ? 1 : 0)
    ? {
        text: `${counted(names.length, "playing order")} (<expansion>) ${names.length === 1 ? "is" : "are"} not carried over`,
        help: "Repeats and endings are kept as proposals for their own task.",
        list: names,
      }
    : null;
}

/** U17: the encoding's facsimile, and which of its images are the campaign's. */
function facsimileNote(mei: string, pages: string[]): ReportNote | null {
  const facsimile = [...elementsNamed(mei, "facsimile")]
    .map(({ inner }) => inner)
    .join("");
  const surfaces = [...startTags(facsimile, "surface")].length;
  if (!surfaces) return null;
  const images = [...startTags(facsimile, "graphic")].length;
  const withBoxes = encodingSurfaces(mei);
  const boxes = withBoxes.reduce((sum, { boxes }) => sum + boxes.length, 0);
  const others = [...startTags(facsimile, "zone")].length - boxes;
  const { pages: matched, byAddress } = matchSurfaces(
    withBoxes,
    pages.map((iiif) => ({ iiif, hasMeasures: false })),
  );
  const shown = matched.filter((page) => page !== null).length;
  return {
    text: `The file has a facsimile of ${counted(surfaces, "page")} with ${boxes ? counted(boxes, "measure box", "measure boxes") : "no measure boxes"}`,
    help: !boxes
      ? "Only measure boxes are used, so the measure correction starts from the detected ones."
      : byAddress
        ? "The measure correction shows the boxes on the pages they belong to. They are used only if a volunteer takes them over."
        : "The images of the file are not recognised as pages of this upload. The measure correction shows the boxes on the pages with measures, in order, or from the page a volunteer names. They are used only if a volunteer takes them over.",
    list: [
      `${counted(images, "image")} named`,
      ...(byAddress
        ? [
            `${shown} of ${counted(withBoxes.length, "page")} with measure boxes ${shown === 1 ? "is" : "are"} in this upload`,
          ]
        : []),
      ...(others
        ? [`${counted(others, "other box", "other boxes")} not used`]
        : []),
    ],
  };
}

/** The numbers of the players a staff name gives: 1 and 2 in "1., 2. Oboe", "Horn I II". */
const playersIn = (name: string): string[] => [
  ...new Set(name.match(/\b(?:\d+|[IVX]+)\b/g) ?? []),
];

const VIOLINS = /violin|violons?\b|viol\.|vl\.|geige/i;

/**
 * U18: staves that differ from the Digital Mozart Edition model, in which
 * each instrument has one staff and each of its players a `<layerDef>`: a
 * staff named with several players without a `<layerDef>`, and neighbouring
 * staves named with players of one instrument. First and second violins are
 * instruments of their own.
 */
function playersNote(definitions: ScoreDefModel[]): ReportNote | null {
  const list: string[] = [];
  for (const definition of definitions) {
    const named = definition.staves.map((staff, i) => {
      const name = staffNames(definition, i);
      return {
        n: i + 1,
        name,
        players: playersIn(staff.label),
        layers: staff.layers?.length ?? 0,
        instrument: name
          .replace(/\b(?:\d+|[IVX]+)\b\.?/g, " ")
          .replace(/[\s,]+/g, " ")
          .replace(/ (?:und|and|e|et)(?= |$)/g, "")
          .trim(),
      };
    });
    for (const { n, name, players, layers } of named)
      if (players.length > 1 && !layers)
        list.push(
          `Staff ${n} (${name}): ${players.length} players, no <layerDef>`,
        );
    for (let i = 0; i < named.length; ) {
      const { instrument, players } = named[i];
      let end = i + 1;
      while (
        players.length &&
        instrument &&
        !VIOLINS.test(instrument) &&
        named[end]?.instrument === instrument &&
        named[end].players.length
      )
        end++;
      if (end - i > 1)
        list.push(
          `Staves ${i + 1} ${end - i > 2 ? "to" : "and"} ${end} (${instrument}): one instrument on ${end - i} staves`,
        );
      i = end;
    }
  }
  const once = [...new Set(list)];
  return once.length
    ? {
        text: `The staves differ from the Digital Mozart Edition model at ${counted(once.length, "place")}`,
        help: "In this model each instrument has one staff, and each of its players a layer that is named in the score definition (<layerDef>). The encoding is used as it is.",
        list: once,
      }
    : null;
}

// ----------------------------------------------------------------- licence

/** The licence statement of the header: its text, or the address it points to. */
function licenceIn(mei: string): string {
  const head = firstElementNamed(mei, "meiHead")?.inner ?? "";
  const { inner = "" } = firstElementNamed(head, "availability") ?? {};
  const targets = [...tagsIn(inner)].flatMap(
    ({ attributes }) => attributes?.get("target") ?? [],
  );
  return [textOf(inner), ...targets].filter(Boolean).join(" ");
}

interface Terms {
  name: string;
  credit: boolean;
  nonCommercial: boolean;
  shareAlike: boolean;
  noDerivatives: boolean;
}

/** The Creative Commons licence a statement names; null when it names none. */
function termsOf(statement: string): Terms | null {
  if (/publicdomain\/(?:zero|mark)|\bCC[ -]?0\b|public domain/i.test(statement))
    return {
      name: "CC0",
      credit: false,
      nonCommercial: false,
      shareAlike: false,
      noDerivatives: false,
    };
  const [, code] =
    /(?:creativecommons\.org\/licenses\/|\bCC[ -])(by(?:[ -](?:nc|sa|nd))*)\b/i.exec(
      statement,
    ) ?? [];
  const words = statement.toLowerCase();
  if (!code && !/creative commons.*attribution/.test(words)) return null;
  const has = (short: string, long: RegExp) =>
    code ? new RegExp(`\\b${short}\\b`, "i").test(code) : long.test(words);
  const nonCommercial = has("nc", /non-?\s?commercial/);
  const shareAlike = has("sa", /share\s?-?alike/);
  const noDerivatives = has("nd", /no\s?-?deriv/);
  const version = /\b[1-4]\.0\b/.exec(statement)?.[0];
  return {
    name:
      `CC BY${nonCommercial ? "-NC" : ""}${shareAlike ? "-SA" : ""}${noDerivatives ? "-ND" : ""}` +
      (version ? ` ${version}` : ""),
    credit: true,
    nonCommercial,
    shareAlike,
    noDerivatives,
  };
}

/** The encoding's licence as one more entry of its counts. */
export function licenceName(statement: string): string {
  return statement
    ? (termsOf(statement)?.name ?? "own terms of use")
    : "no licence named";
}

/**
 * U16: whether an encoding under the licence `statement` can be published
 * under the campaign's licence (an id of LICENSES); null where it can, and
 * where the header names no licence.
 */
export function licenceNote(
  statement: string,
  campaign: string,
): ReportNote | null {
  if (!statement) return null;
  const { id, name } = licenseById(campaign);
  const [own] = name.split(" — ");
  const terms = termsOf(statement);
  if (!terms)
    return {
      text: "The file states its own terms of use",
      help: `Check that they allow publishing under the campaign's licence, ${own}.`,
      list: [statement],
    };
  const code = id.toLowerCase();
  const [nc, sa] = [/-nc/.test(code), /-sa/.test(code)];
  const reason = terms.noDerivatives
    ? "does not allow changed versions to be published"
    : terms.shareAlike && !(sa && nc === terms.nonCommercial)
      ? "asks for changed versions to be published under the same licence"
      : terms.nonCommercial && !nc
        ? "does not allow commercial use"
        : terms.credit && code.startsWith("cc0")
          ? "asks for credit to its authors"
          : null;
  return reason
    ? {
        text: `The file's licence, ${terms.name}, does not fit the campaign's licence, ${own}`,
        help: "The campaign's licence is chosen in the step “Licence”.",
        list: [`${terms.name} ${reason}.`],
      }
    : null;
}
