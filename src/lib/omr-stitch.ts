// Stitching the staff model's per-staff MusicXML into one page-level MusicXML
// document: one part per staff of the score definition, the systems following
// one another with a system break at each start. Each system places its
// staves on the parts given for it (the staff naming's), and the parts a system
// leaves out get empty measures. Regex over the document text, no DOM.
//
// Clefs: every clef the staff model read is kept. Each part carries the clef
// in force from the page start (the caller's clef per part) through the
// systems; a system's opening clef equal to it is the repeated system clef
// and is dropped, a different one is a change and is kept, and a staff
// without a clef continues in the clef in force. A part a system leaves out
// keeps its clef. The page opens at its first system with measures. Where
// that system's opening clef differs from the clef in force at the page
// start, the stitched part opens in the recognised clef
// and `openingClefs` names it, since verovio writes a part's first clef into
// its staff definition, which the draft does not take over. Every part opens
// with an <attributes> block holding at least its clef: verovio drops a part
// whose first measure has none and numbers the remaining staves
// consecutively, which would shift every staff below it.
//
// Key and meter: the score sets them (`given`, per measure), and they are
// written as given: at every part's first measure of the page, later only
// where they change. The staff model reads an unprinted signature as none and
// misreads printed ones at times, so a measure is reported in `changes` only
// where more than half of the system's transcribed staves read another value,
// all the same one.
//
// Pitches: the staff model spells a note without a printed accidental by
// the key it read on that staff. Each such note is spelled again by the key
// in force on its part (a key the staff reads after its opening included),
// an accidental printed earlier in the measure on the same step and octave,
// or the note its tie continues. A note with a printed accidental keeps the
// model's spelling; the accidental is cautionary exactly when the note would
// sound the same without it, by the same key and earlier accidentals. The
// staff model has no cautionary accidentals of its own: its MusicXML marks
// them by the key the model read on the staff.
//
// Staves of one system may disagree on their measure count; the shorter ones
// are padded with empty measures so the parts stay aligned. A staff box that
// starts later than its system has empty measures before those transcribed
// (withLateStart); its opening clef is written where it starts. The count
// each system ends up with is reported for the draft insertion to check
// against the measure boxes.

import { clefXml, staffClefToken } from "./omr-musicxml.ts";

/** One system's transcriptions, top staff first; null for a staff that was not transcribed. */
export type SystemTranscriptions = (string | null)[];

/** A MusicXML time signature: `symbol` is 'common', 'cut' or ''. */
export interface Meter {
  beats: string;
  beatType: string;
  symbol: string;
}

/** Key (fifths, negative for flats) and meter in force at a measure. */
export interface PageSignatures {
  /** The score's key: that of the staves that do not transpose. */
  fifths: number;
  /** Per part, the key it is written in (a transposing staff's differs); absent, every part has `fifths`. */
  keys?: number[];
  time: Meter | null;
  /** Per part, its meter; absent, every part has `time`. */
  times?: (Meter | null)[];
}

/**
 * What a system reads other than in force: a clef at its start, which is kept,
 * or a key or meter at a measure, which is not.
 */
export interface StitchChange {
  /** System index on the page. */
  system: number;
  /** For a key or meter, the measure's index in the system. */
  measure?: number;
  kind: "clef" | "key" | "meter";
  /** For a clef, the part (0-based). */
  part?: number;
}

export interface StitchedPage {
  musicxml: string;
  /** Measures per system after padding, in system order. */
  measuresPerSystem: number[];
  /** How many parts (staves per system) the page has. */
  parts: number;
  /** Per part, the clef token the page's opening system (its first with
      measures) reads where it differs from the clef in force, else null. */
  openingClefs: (string | null)[];
  /** What is read other than in force, in system order; the page opening's included. */
  changes: StitchChange[];
  /** The clef per part in force at the end of the page. */
  clefs: string[];
}

const keyXml = (fifths: number): string =>
  `<key><fifths>${fifths}</fifths></key>`;

/** A difference in fifths as the nearest of its enharmonic equivalents: -5 to 6. */
const wrapFifths = (d: number): number => ((((d + 5) % 12) + 12) % 12) - 5;

const timeXml = (time: Meter): string =>
  `<time${time.symbol ? ` symbol="${time.symbol}"` : ""}><beats>${time.beats}</beats><beat-type>${time.beatType}</beat-type></time>`;

function fifthsOf(key: string): number | null {
  const fifths = /<fifths>\s*(-?\d+)\s*<\/fifths>/.exec(key)?.[1];
  return fifths === undefined ? null : Number(fifths);
}

function meterOf(time: string): Meter | null {
  const beats = /<beats>\s*([^<]*?)\s*<\/beats>/.exec(time)?.[1];
  const beatType = /<beat-type>\s*([^<]*?)\s*<\/beat-type>/.exec(time)?.[1];
  if (!beats || !beatType) return null;
  const symbol = /\bsymbol="(common|cut)"/.exec(time)?.[1] ?? "";
  return { beats, beatType, symbol };
}

// Common and cut time are 4/4 and 2/2 with a symbol; the staff model writes
// the numbers without it, so the symbol does not make a meter another one.
export const sameMeter = (a: Meter | null, b: Meter | null): boolean =>
  !!a && !!b && a.beats === b.beats && a.beatType === b.beatType;

/** The `<measure>` elements of a single-part MusicXML document, in order. */
function measuresOf(musicxml: string): string[] {
  const part = /<part\b[^>]*>([\s\S]*?)<\/part>/.exec(musicxml)?.[1] ?? "";
  return (
    part.match(/<measure\b[^>]*>[\s\S]*?<\/measure>|<measure\b[^>]*\/>/g) ?? []
  );
}

/** How many of `measures` stand empty before the first with content. */
const lateStart = (measures: string[]): number =>
  Math.max(
    0,
    measures.findIndex((measure) => inner(measure) !== ""),
  );

/** How many measures a staff's transcription holds, from where it starts; 0
    for none. */
export const measureCount = (musicxml: string | null): number => {
  const measures = musicxml ? measuresOf(musicxml) : [];
  return measures.length - lateStart(measures);
};

/** A staff's transcription that starts at measure `late` (0-based) of its
    system, with an empty measure for each one before it. */
export const withLateStart = (musicxml: string, late: number): string =>
  musicxml.replace(
    /<part(?=[\s>])[^>]*>/,
    (tag) => tag + "<measure></measure>".repeat(late),
  );

/**
 * A staff's transcription limited to its measures from index `from` up to but
 * excluding `to`, the first of them with the divisions in force there; null
 * when it holds none of them, or only some before it starts.
 */
export function measureSlice(
  musicxml: string | null,
  from: number,
  to: number,
): string | null {
  const measures = musicxml ? measuresOf(musicxml) : [];
  const kept = measures.slice(from, to);
  if (!kept.length || to <= lateStart(measures)) return null;
  const opening = openingAttributes(kept[0]);
  const divisions = measures
    .slice(0, from)
    .join("")
    .match(/<divisions>[^<]*<\/divisions>/g)
    ?.pop();
  if (divisions && !(opening && element(opening, "divisions"))) {
    const attributes = `<attributes>${divisions}${opening ? opening.replace(/^<attributes\b[^>]*>|<\/attributes>$/g, "") : ""}</attributes>`;
    const body = inner(kept[0]);
    const open = /^<measure\b[^>]*>/.exec(kept[0])![0].replace(/\/>$/, ">");
    kept[0] = `${open}${opening ? body.replace(opening, () => attributes) : attributes + body}</measure>`;
  }
  return `<score-partwise version="3.1"><part id="P1">${kept.join("")}</part></score-partwise>`;
}

const inner = (measure: string): string =>
  /<measure\b[^>]*\/>/.test(measure)
    ? ""
    : measure.replace(/^<measure\b[^>]*>/, "").replace(/<\/measure>$/, "");

const element = (xml: string, tag: string): string | null =>
  new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>|<${tag}\\b[^>]*/>`).exec(
    xml,
  )?.[0] ?? null;

/** The first `<attributes>` of a measure, when it comes before the measure's first note. */
function openingAttributes(measure: string): string | null {
  const body = inner(measure);
  const attributes = element(body, "attributes");
  if (!attributes) return null;
  const note = body.search(/<note\b/);
  return note < 0 || body.indexOf(attributes) < note ? attributes : null;
}

/** The clef a staff's transcription reads as in force at its measure `at`, or
    where it starts after that; null without one. */
export function clefReadAt(musicxml: string, at: number): string | null {
  const measures = measuresOf(musicxml);
  const from = Math.max(at, lateStart(measures));
  const opening = openingAttributes(measures[from] ?? "");
  const own = opening && element(opening, "clef");
  const before = measures.slice(0, from).join("");
  const last = before.match(/<clef\b[^>]*>[\s\S]*?<\/clef>/g)?.pop();
  return staffClefToken(own ?? last ?? null);
}

/** `musicxml` with its measures from index `from` up to but excluding `to` as
    `change` gives them. */
export function withMeasures(
  musicxml: string,
  from: number,
  to: number,
  change: (measures: string) => string,
): string {
  const measures = measuresOf(musicxml);
  if (from >= measures.length) return musicxml;
  return musicxml.replace(
    /(<part\b[^>]*>)[\s\S]*?(<\/part>)/,
    (_, open: string, close: string) =>
      open +
      measures.slice(0, from).join("") +
      change(measures.slice(from, to).join("")) +
      measures.slice(to).join("") +
      close,
  );
}

/** The key and meter a staff's transcription reads at the start of each of its
    measures; null for what it does not read, and for a measure before it
    starts. */
export function signaturesRead(
  musicxml: string,
): ({ fifths: number | null; time: Meter | null } | null)[] {
  const measures = measuresOf(musicxml);
  const late = lateStart(measures);
  return measures.map((measure, m) => {
    if (m < late) return null;
    const attributes = openingAttributes(measure) ?? "";
    const time = element(attributes, "time");
    return {
      fifths: fifthsOf(element(attributes, "key") ?? ""),
      time: time ? meterOf(time) : null,
    };
  });
}

/** Per element: undefined leaves it, null removes it, a string sets it. */
interface AttributeEdits {
  key?: string | null;
  time?: string | null;
  clef?: string | null;
}

/**
 * A measure with its opening `<attributes>` edited, in MusicXML's element
 * order (divisions, key, time, the rest, clef last). A measure without
 * opening attributes gets a block when an edit sets something, with
 * divisions 1 when `divisions` is set. A block left empty is removed.
 */
function editAttributes(
  measure: string,
  edits: AttributeEdits,
  divisions = false,
): string {
  const attributes = openingAttributes(measure);
  if (!attributes && !edits.key && !edits.time && !edits.clef) return measure;
  const current = attributes
    ? attributes
        .replace(/^<attributes\b[^>]*>/, "")
        .replace(/<\/attributes>$/, "")
    : "";
  const pick = (tag: "key" | "time" | "clef") => {
    const edit = edits[tag];
    return edit === undefined ? (element(current, tag) ?? "") : (edit ?? "");
  };
  const ownDivisions =
    element(current, "divisions") ??
    (divisions ? "<divisions>1</divisions>" : "");
  const rest = ["divisions", "key", "time", "clef"].reduce(
    (xml, tag) =>
      xml.replace(
        new RegExp(
          `<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>|<${tag}\\b[^>]*/>`,
          "g",
        ),
        "",
      ),
    current,
  );
  const content = `${ownDivisions}${pick("key")}${pick("time")}${rest}${pick("clef")}`;
  const rebuilt = content ? `<attributes>${content}</attributes>` : "";
  const body = inner(measure);
  const open = /^<measure\b[^>]*>/.exec(measure)![0].replace(/\/>$/, ">");
  const newBody = attributes
    ? body.replace(attributes, rebuilt)
    : rebuilt + body;
  return newBody ? `${open}${newBody}</measure>` : `${open.slice(0, -1)}/>`;
}

/** The key of part `k`, in fifths. */
const keyOf = (at: PageSignatures, k: number): number =>
  at.keys?.[k] ?? at.fifths;

/** The meter of part `k`. */
const timeAt = (at: PageSignatures, k: number): Meter | null =>
  at.times ? at.times[k] : at.time;

/**
 * Part `k`'s measures of a system with the keys and meters they hold replaced
 * by the given ones (`given`, per measure): written at each measure after the
 * first where they change, as the first measure's are the system's.
 */
const withGiven = (
  measures: string[],
  given: PageSignatures[],
  k: number,
): string[] =>
  measures.map((measure, m) => {
    const bare = measure.replace(
      /<attributes\b[^>]*>[\s\S]*?<\/attributes>/g,
      (attributes) =>
        attributes.replace(
          /<(key|time)(?=[\s>])[^>]*>[\s\S]*?<\/\1>|<(?:key|time)(?=[\s/])[^>]*\/>/g,
          "",
        ),
    );
    const [before, now] = [given[m - 1], given[m]];
    if (!before || !now) return bare;
    const key = keyOf(now, k);
    const time = timeAt(now, k);
    return editAttributes(bare, {
      ...(key !== keyOf(before, k) ? { key: keyXml(key) } : {}),
      ...(time && !sameMeter(time, timeAt(before, k))
        ? { time: timeXml(time) }
        : {}),
    });
  });

/**
 * Whether more than half of a system's `transcribed` staves read alike another
 * key, or another meter, in the opening attributes of measure `m` than `at`,
 * in force there. Each staff's are compared with its part's; enharmonic
 * spellings, twelve fifths apart, count as the same.
 */
function readsOther(
  staffMeasures: string[][],
  transcribed: number,
  m: number,
  at: PageSignatures,
): { key: boolean; meter: boolean } {
  const openings = staffMeasures.map((measures) =>
    measures[m] ? openingAttributes(measures[m]) : null,
  );
  const shifts = openings.flatMap((a, k) => {
    const read = a ? fifthsOf(element(a, "key") ?? "") : null;
    return read === null ? [] : [wrapFifths(read - keyOf(at, k))];
  });
  const times = openings.flatMap((a, k) => {
    const read = a && element(a, "time");
    return read ? [{ read: meterOf(read), own: timeAt(at, k) }] : [];
  });
  return {
    key:
      shifts.length * 2 > transcribed &&
      shifts[0] !== 0 &&
      shifts.every((by) => by === shifts[0]),
    meter:
      times.length * 2 > transcribed &&
      times.every(({ read }) => sameMeter(read, times[0].read)) &&
      times.some(({ read, own }) => !sameMeter(read, own)),
  };
}

// The order sharps and flats enter a key signature.
const SHARP_STEPS = "FCGDAEB";
const FLAT_STEPS = "BEADGCF";

/** The alteration a key of `fifths` gives `step`. */
const keyAlter = (fifths: number, step: string): number =>
  fifths > 0 && SHARP_STEPS.indexOf(step) < fifths
    ? 1
    : fifths < 0 && FLAT_STEPS.indexOf(step) < -fifths
      ? -1
      : 0;

/** A `<pitch>` with its `<alter>` set to `alter`, or removed for 0. */
function withAlter(pitch: string, alter: number): string {
  const without = pitch.replace(/\s*<alter>[^<]*<\/alter>/, "");
  return alter
    ? without.replace(/(<step>[^<]*<\/step>)/, `$1<alter>${alter}</alter>`)
    : without;
}

/** Notes whose ties run into a measure: step and octave to alteration. */
export type Ties = Map<string, number>;

/** A note with its `<accidental>` marked cautionary, or unmarked. */
const withCautionary = (note: string, cautionary: boolean): string =>
  note.replace(/<accidental\b[^>]*>/, (tag) =>
    tag
      .replace(/\s+(cautionary|parentheses)="[^"]*"/g, "")
      .replace(
        /^<accidental/,
        cautionary ? '<accidental cautionary="yes" parentheses="no"' : "$&",
      ),
  );

/**
 * A staff's measures with every note that has no printed accidental spelled
 * by the key in force (`fifths`, then any `<key>` the measures hold after the
 * first measure's opening attributes), an accidental printed earlier in its
 * measure on the same step and octave, or the note its tie continues; a
 * printed accidental marked cautionary where it changes nothing by those.
 * `ties` are the notes tied into the first measure and, in the result, those
 * tied out of the last one.
 */
function respelled(
  measures: string[],
  fifths: number,
  ties: Ties = new Map(),
): { measures: string[]; ties: Ties } {
  let key = fifths;
  let tied = ties;
  const spelled = measures.map((measure, m) => {
    const opening = m === 0 ? openingAttributes(measure) : null;
    const printed = new Map<string, number>();
    const nextTied = new Map<string, number>();
    const out = measure.replace(
      /<attributes\b[\s\S]*?<\/attributes>|<note\b[\s\S]*?<\/note>/g,
      (token) => {
        if (token.startsWith("<attributes")) {
          const read = fifthsOf(element(token, "key") ?? "");
          if (read !== null && token !== opening) key = read;
          return token;
        }
        const pitch = element(token, "pitch");
        if (!pitch) return token;
        const step = /<step>\s*([A-G])\s*<\/step>/.exec(pitch)?.[1];
        const octave = /<octave>\s*(-?\d+)\s*<\/octave>/.exec(pitch)?.[1];
        if (!step || octave === undefined) return token;
        const at = step + octave;
        const own = Number(
          /<alter>\s*(-?[\d.]+)\s*<\/alter>/.exec(pitch)?.[1] ?? 0,
        );
        let alter: number;
        let note = token;
        if (/<accidental\b/.test(token)) {
          alter = own;
          note = withCautionary(
            token,
            own === (printed.get(at) ?? keyAlter(key, step)),
          );
          printed.set(at, alter);
        } else if (/<tie\b[^>]*type="stop"/.test(token) && tied.has(at))
          alter = tied.get(at)!;
        else alter = printed.get(at) ?? keyAlter(key, step);
        if (/<tie\b[^>]*type="start"/.test(token)) nextTied.set(at, alter);
        return alter === own
          ? note
          : note.replace(pitch, withAlter(pitch, alter));
      },
    );
    tied = nextTied;
    return out;
  });
  return { measures: spelled, ties: tied };
}

/**
 * The notes of a staff's transcription tied into its measure `at`, as spelled
 * on part `k` by the keys the score sets at the measures before it (`given`).
 */
export function tiesInto(
  musicxml: string | null,
  at: number,
  given: PageSignatures[],
  k: number,
): Ties {
  if (!musicxml || !given[0]) return new Map();
  const measures = withGiven(measuresOf(musicxml).slice(0, at), given, k);
  return respelled(measures, keyOf(given[0], k)).ties;
}

/**
 * Stitch the systems of one page into a page-level score with one part per
 * entry of `partClefs` (the clef in force on each staff of the score
 * definition at the page start, top to bottom, as clef tokens).
 * `placements[s][i]` is the part (0-based) staff i of system s goes to; -1,
 * or a part beyond the definition, leaves the staff out. `given[s][m]` is the
 * key and meter the score sets at measure m of system s. `ties[s][i]` are the
 * notes tied into staff i of system s where its transcription starts within
 * the system (tiesInto).
 */
export function stitchPage(
  systems: SystemTranscriptions[],
  partClefs: string[],
  placements: number[][],
  given: PageSignatures[][],
  ties: Ties[][] = [],
): StitchedPage {
  const parts = partClefs.length;
  const perPart: string[][] = Array.from({ length: parts }, () => []);
  const measuresPerSystem: number[] = [];
  const clefs = [...partClefs];
  // The key and meter in force at the end of the system before.
  let before: PageSignatures = { fifths: 0, time: null };
  const openingClefs: (string | null)[] = partClefs.map(() => null);
  const changes: StitchChange[] = [];
  // The page opens at the first system with measures: its measures hold each
  // part's opening attributes, and its changes are the page's opening.
  let opened = false;
  for (const [s, system] of systems.entries()) {
    const byPart: (string | null)[] = Array.from({ length: parts }, () => null);
    const tiesOf = new Map<number, Ties>();
    (placements[s] ?? []).forEach((p, i) => {
      if (p >= 0 && p < parts) byPart[p] = system[i] ?? null;
      if (ties[s]?.[i]) tiesOf.set(p, ties[s][i]);
    });
    let staffMeasures = byPart.map((xml) => (xml ? measuresOf(xml) : []));
    const late = staffMeasures.map(lateStart);
    const count = Math.max(0, ...staffMeasures.map((m) => m.length));
    measuresPerSystem.push(count);
    const opens: boolean = !opened && count > 0;
    opened ||= opens;

    const transcribed = byPart.filter((xml) => xml !== null).length;
    const ofSystem = given[s];
    const [start] = ofSystem;
    for (const [m, at] of ofSystem.entries()) {
      const other = readsOther(staffMeasures, transcribed, m, at);
      if (other.key) changes.push({ system: s, measure: m, kind: "key" });
      if (other.meter) changes.push({ system: s, measure: m, kind: "meter" });
    }
    staffMeasures = staffMeasures.map((measures, k) =>
      withGiven(measures, ofSystem, k),
    );
    for (let k = 0; k < parts; k++) {
      const { measures } = respelled(
        staffMeasures[k] ?? [],
        keyOf(start, k),
        tiesOf.get(k),
      );
      const inForce = clefs[k];
      const first = late[k];
      const clefRead = measures[first]
        ? element(openingAttributes(measures[first]) ?? "", "clef")
        : null;
      const token = clefRead ? staffClefToken(clefRead) : null;
      let clef: string | null | undefined;
      if (token && token !== inForce)
        changes.push({ system: s, kind: "clef", part: k });
      if (first) {
        // The clef it starts with stands there; a repeated one is dropped.
        if (token === inForce)
          measures[first] = editAttributes(measures[first], { clef: null });
        clef = opens ? clefXml(inForce) : undefined;
      } else if (opens) {
        if (token && token !== inForce) openingClefs[k] = token;
        clef = token ? clefRead : clefXml(inForce);
      } else {
        clef = token === inForce ? null : undefined;
      }
      // Every clef the staff holds, in order, leaves the last one in force.
      for (const c of measures
        .join("")
        .match(/<clef\b[^>]*>[\s\S]*?<\/clef>/g) ?? []) {
        clefs[k] = staffClefToken(c) ?? clefs[k];
      }
      while (measures.length < count) measures.push("<measure/>");
      const key =
        opens || keyOf(start, k) !== keyOf(before, k)
          ? keyXml(keyOf(start, k))
          : null;
      const own = timeAt(start, k);
      const time =
        own && (opens || !sameMeter(own, timeAt(before, k)))
          ? timeXml(own)
          : null;
      if (measures.length)
        measures[0] = editAttributes(measures[0], { time, key, clef }, opens);
      // The system break sits on the first measure of the first part.
      if (k === 0 && s > 0 && measures.length) {
        measures[0] = measures[0]
          .replace(
            /^<measure\b[^>]*\/>$/,
            (tag) => `${tag.slice(0, -2)}></measure>`,
          )
          .replace(/^(<measure\b[^>]*>)/, '$1<print new-system="yes"/>');
      }
      perPart[k].push(...measures);
    }
    before = ofSystem.at(-1) ?? before;
  }
  const partList = perPart
    .map(
      (_, k) =>
        `<score-part id="P${k + 1}"><part-name>Staff ${k + 1}</part-name></score-part>`,
    )
    .join("");
  const partXml = perPart
    .map(
      (measures, k) =>
        `<part id="P${k + 1}">` +
        measures
          .map((m, i) =>
            m.replace(
              /^<measure\b([^>]*?)(\/?)>/,
              (_tag, attrs: string, slash: string) => {
                const rest = attrs.replace(/\s+number="[^"]*"/, "");
                return `<measure number="${i + 1}"${rest}${slash}>`;
              },
            ),
          )
          .join("") +
        `</part>`,
    )
    .join("");
  return {
    musicxml:
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<score-partwise version="3.1"><part-list>${partList}</part-list>${partXml}</score-partwise>`,
    measuresPerSystem,
    parts,
    openingClefs,
    changes,
    clefs,
  };
}
