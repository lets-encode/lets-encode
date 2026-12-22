// Stitching the staff model's per-staff MusicXML into one page-level MusicXML
// document: one part per staff of the score definition, the systems following
// one another with a system break at each start. Each system places its
// staves on the parts given for it (the score setup's staff assignment), and
// the parts a system leaves out get empty measures. Regex over the document
// text, no DOM.
//
// Clefs: every clef the staff model read is kept. Each part carries the clef
// in force from the page start (the caller's clef per part) through the
// systems; a system's opening clef equal to it is the repeated system clef
// and is dropped, a different one is a change and is kept, and a staff
// without a clef continues in the clef in force. A part a system leaves out
// keeps its clef. The page opens at its first system with measures. Where
// that system's opening clef differs from the clef in force at the page
// start, the stitched part opens in the recognised clef
// and `opening.clefs` names it, since verovio writes a part's first clef into
// its staff definition, which the draft does not take over. Every part opens
// with an <attributes> block holding at least its clef: verovio drops a part
// whose first measure has none and numbers the remaining staves
// consecutively, which would shift every staff below it.
//
// Key and meter: the staff model reads an unprinted signature as none and
// misreads printed ones at times, reading a signature on a single staff where
// none is printed. A system changes the key or the meter only when more than
// half of its transcribed staves read the same value, different from the
// value in force, and no staff reads another. Otherwise the value in force
// stays; a staff without a signature never changes it. Every part's first
// measure of the page holds the key and meter in force after the opening
// system; later systems hold them only where they change. A change in the
// opening system is reported in `opening` for the same reason as its clefs.
//
// In a score divided by segment the score sets the key and the meter
// (`given`, per measure): they are written as given, and a system or measure
// where more than half of the transcribed staves read another value alike is
// only reported in `changes`.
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
// are padded with empty measures so the parts stay aligned, and the count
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

/** Key (fifths, negative for flats) and meter in force at the page start. */
export interface PageSignatures {
  /** The score's key: that of the staves that do not transpose. */
  fifths: number;
  /** Per part, the key it is written in (a transposing staff's differs); absent, every part has `fifths`. */
  keys?: number[];
  time: Meter | null;
}

/** What the page's opening system (its first with measures) changes against the page start. */
export interface PageOpening {
  /** Per part: the clef token the opening system reads where it differs from the clef in force, else null. */
  clefs: (string | null)[];
  /** The new key, or null when the key in force stays. */
  fifths: number | null;
  /** With a new key, the key each part is written in from there. */
  keys?: number[];
  /** The new meter, or null when the meter in force stays. */
  time: Meter | null;
}

/**
 * A change the stitching keeps: a key or meter change, or a clef differing
 * from the one in force at a system start. With the key and meter given, a
 * key or meter read other than given, which is not kept.
 */
export interface StitchChange {
  /** System index on the page. */
  system: number;
  /** With the key and meter given, the measure's index in the system. */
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
  opening: PageOpening;
  /** The changes against what is in force, in system order; the page opening's included. */
  changes: StitchChange[];
  /** The clef per part, key and meter in force at the end of the page: the next page's start. */
  end: { clefs: string[]; keys: number[] } & PageSignatures;
}

const keyXml = (fifths: number): string =>
  `<key><fifths>${fifths}</fifths></key>`;

/** A difference in fifths as the nearest of its enharmonic equivalents: -5 to 6. */
const wrapFifths = (d: number): number => ((((d + 5) % 12) + 12) % 12) - 5;

/** A key in fifths within seven sharps or flats, by its enharmonic equivalent. */
const inKeyRange = (f: number): number =>
  f > 7 ? f - 12 : f < -7 ? f + 12 : f;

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
const sameMeter = (a: Meter | null, b: Meter | null): boolean =>
  !!a && !!b && a.beats === b.beats && a.beatType === b.beatType;

/** The `<measure>` elements of a single-part MusicXML document, in order. */
function measuresOf(musicxml: string): string[] {
  const part = /<part\b[^>]*>([\s\S]*?)<\/part>/.exec(musicxml)?.[1] ?? "";
  return (
    part.match(/<measure\b[^>]*>[\s\S]*?<\/measure>|<measure\b[^>]*\/>/g) ?? []
  );
}

/** How many measures a staff's transcription holds; 0 for none. */
export const measureCount = (musicxml: string | null): number =>
  musicxml ? measuresOf(musicxml).length : 0;

/**
 * A staff's transcription limited to its measures from index `from` up to but
 * excluding `to`, the first of them with the divisions in force there; null
 * when it holds none of them.
 */
export function measureSlice(
  musicxml: string | null,
  from: number,
  to: number,
): string | null {
  const measures = musicxml ? measuresOf(musicxml) : [];
  const kept = measures.slice(from, to);
  if (!kept.length) return null;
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
    return editAttributes(bare, {
      ...(key !== keyOf(before, k) ? { key: keyXml(key) } : {}),
      ...(now.time && !sameMeter(now.time, before.time)
        ? { time: timeXml(now.time) }
        : {}),
    });
  });

/**
 * What more than half of a system's `transcribed` staves read alike in the
 * opening attributes of measure `m`, against the keys (per part) and the
 * meter in force there: the shift of the key in fifths with the keys read,
 * and the meter; null for each that stays.
 */
function readAt(
  staffMeasures: string[][],
  transcribed: number,
  m: number,
  keys: number[],
  time: Meter | null,
): {
  key: { by: number; read: Map<number, number> } | null;
  time: Meter | null;
} {
  const openings = staffMeasures.map((measures) =>
    measures[m] ? openingAttributes(measures[m]) : null,
  );
  const shifts = openings.flatMap((a, k) => {
    const read = a ? fifthsOf(element(a, "key") ?? "") : null;
    return read === null ? [] : [{ k, read, by: wrapFifths(read - keys[k]) }];
  });
  const times = openings
    .map((a) => (a ? element(a, "time") : null))
    .filter((t): t is string => !!t)
    .map(meterOf);
  return {
    key:
      shifts.length * 2 > transcribed &&
      shifts.every((x) => x.by === shifts[0].by) &&
      shifts[0].by !== 0
        ? { by: shifts[0].by, read: new Map(shifts.map((x) => [x.k, x.read])) }
        : null,
    time:
      times.length * 2 > transcribed &&
      times.every((t) => sameMeter(t, times[0])) &&
      !sameMeter(times[0], time)
        ? times[0]
        : null,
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
 * or a part beyond the definition, leaves the staff out. `start` is the key
 * and meter in force at the page start. `given[s][m]` is the key and meter
 * the score sets at measure m of system s; absent, they follow the
 * transcriptions. `ties[s][i]` are the notes tied into staff i of system s
 * where its transcription starts within the system (tiesInto).
 */
export function stitchPage(
  systems: SystemTranscriptions[],
  partClefs: string[],
  placements: number[][],
  start: PageSignatures = { fifths: 0, time: null },
  given?: PageSignatures[][],
  ties: Ties[][] = [],
): StitchedPage {
  const parts = partClefs.length;
  const perPart: string[][] = Array.from({ length: parts }, () => []);
  const measuresPerSystem: number[] = [];
  const clefs = [...partClefs];
  let fifths = start.fifths;
  const keysOf = (at: PageSignatures) =>
    Array.from({ length: parts }, (_, k) => keyOf(at, k));
  let keys = keysOf(start);
  let time = start.time;
  const opening: PageOpening = {
    clefs: Array.from({ length: parts }, () => null),
    fifths: null,
    time: null,
  };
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
    const count = Math.max(0, ...staffMeasures.map((m) => m.length));
    measuresPerSystem.push(count);
    const opens: boolean = !opened && count > 0;
    opened ||= opens;

    // Key and meter change only on a majority of the transcribed staves, none
    // reading another. A key change moves every part's key by the same number
    // of fifths (a transposing staff keeps its distance from the others);
    // enharmonic spellings, twelve fifths apart, count as the same.
    const transcribed = byPart.filter((xml) => xml !== null).length;
    const ofSystem = given?.[s];
    const before = { keys, time };
    if (ofSystem) {
      for (const [m, at] of ofSystem.entries()) {
        const read = readAt(staffMeasures, transcribed, m, keysOf(at), at.time);
        if (read.key) changes.push({ system: s, measure: m, kind: "key" });
        if (read.time) changes.push({ system: s, measure: m, kind: "meter" });
      }
      staffMeasures = staffMeasures.map((measures, k) =>
        withGiven(measures, ofSystem, k),
      );
      if (ofSystem[0]) {
        keys = keysOf(ofSystem[0]);
        ({ fifths, time } = ofSystem[0]);
      }
    }
    const read = ofSystem
      ? { key: null, time: null }
      : readAt(staffMeasures, transcribed, 0, keys, time);
    if (read.key) {
      const { by, read: own } = read.key;
      keys = keys.map((key, k) => own.get(k) ?? inKeyRange(key + by));
    }
    const newFifths = read.key ? inKeyRange(fifths + read.key.by) : null;
    const newTime = read.time;
    if (newFifths !== null) {
      fifths = newFifths;
      changes.push({ system: s, kind: "key" });
    }
    if (newTime) {
      time = newTime;
      changes.push({ system: s, kind: "meter" });
    }
    if (opens) {
      opening.fifths = newFifths;
      if (newFifths !== null) opening.keys = [...keys];
      opening.time = newTime;
    }
    const signatures: AttributeEdits = {
      time:
        time && (opens || newTime || !sameMeter(time, before.time))
          ? timeXml(time)
          : null,
    };

    for (let k = 0; k < parts; k++) {
      const { measures } = respelled(
        staffMeasures[k] ?? [],
        keys[k],
        tiesOf.get(k),
      );
      const inForce = clefs[k];
      const clefRead = measures[0]
        ? element(openingAttributes(measures[0]) ?? "", "clef")
        : null;
      const token = clefRead ? staffClefToken(clefRead) : null;
      let clef: string | null | undefined;
      if (token && token !== inForce)
        changes.push({ system: s, kind: "clef", part: k });
      if (opens) {
        if (token && token !== inForce) opening.clefs[k] = token;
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
        opens || newFifths !== null || keys[k] !== before.keys[k]
          ? keyXml(keys[k])
          : null;
      if (measures.length)
        measures[0] = editAttributes(
          measures[0],
          { ...signatures, key, clef },
          opens,
        );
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
    const last = ofSystem?.at(-1);
    if (last) {
      keys = keysOf(last);
      ({ fifths, time } = last);
    }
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
    opening,
    changes,
    end: { clefs, fifths, keys, time },
  };
}
