// Passages an uploaded encoding writes out again where the pages print them
// once, with repeat signs: the measures of a later time go to the layout
// measures that hold the first time. A passage is kept as pairs of file
// measures by xml:id, so it holds when boxes, placements or other file
// measures change.
//
// Pure functions: MEI text and plain data in, plain data out.

import type { MeasureInfo } from "./encoding-align.ts";
import { elementsNamed, tagsIn } from "./mei-xml.ts";

/** A passage written out again: `second[k]` repeats `first[k]`, both xml:ids of file measures. */
export interface Passage {
  first: string[];
  second: string[];
}

/** The fewest measures that count as a passage. */
const PASSAGE_MIN = 3;
/** The most measures at a passage's end that may be endings of their own. */
const ENDING_MAX = 2;
/** Of a passage's measures, at most one in this many may have other notes. */
const DIFFERING = 4;

/** Per file measure that repeats another, the index of the measure it repeats,
    the first time for a third or later one. Pairs naming no measure, a measure
    after itself or a measure twice are left out. */
export function repeatedMeasures(
  file: MeasureInfo[],
  passages: Passage[],
): Map<number, number> {
  const at = new Map(file.map((m, i) => [m.id, i]));
  const pairs = new Map<number, number>();
  for (const { first, second } of passages)
    second.forEach((id, k) => {
      const [from, to] = [at.get(id), at.get(first[k] ?? "")];
      if (from !== undefined && to !== undefined && to < from)
        if (!pairs.has(from)) pairs.set(from, to);
    });
  const root = (i: number): number => (pairs.has(i) ? root(pairs.get(i)!) : i);
  return new Map([...pairs].map(([from, to]) => [from, root(to)]));
}

/** What a measure sounds: the events of each staff and layer with their pitch and duration. */
function notesOf(measure: string): string {
  let out = "";
  for (const tag of tagsIn(measure)) {
    if (tag.kind === "end") continue;
    if (tag.name === "staff" || tag.name === "layer") {
      out += `|${tag.name}${tag.attributes?.get("n") ?? ""}`;
      continue;
    }
    if (
      !["note", "chord", "rest", "mRest", "multiRest", "mRpt"].includes(
        tag.name,
      )
    )
      continue;
    const values = ["pname", "oct", "dur", "dots", "grace", "num"].map(
      (name) => tag.attributes?.get(name) ?? "",
    );
    out += ` ${tag.name}:${values.join(",")}`;
  }
  return out;
}

/** The syllables of a measure, in order. */
const lyricsOf = (measure: string): string =>
  [...elementsNamed(measure, "syl")]
    .map((el) => el.inner.replace(/<[^>]*>/g, "").trim())
    .join(" ");

/** A measure's content without its own tag, the ids and the pointers. */
const contentOf = (measure: string): string =>
  measure
    .replace(/^<[^>]*>/, "")
    .replace(
      /\s(?:xml:id|startid|endid|plist|corresp|sameas|facs)="[^"]*"/g,
      "",
    )
    .replace(/>\s+</g, "><")
    .replace(/\s+/g, " ");

/** What differs between a measure and the one it repeats; null for nothing. */
export type Difference = "notes" | "lyrics" | "marks";

export function differenceOf(a: string, b: string): Difference | null {
  if (notesOf(a) !== notesOf(b)) return "notes";
  if (lyricsOf(a) !== lyricsOf(b)) return "lyrics";
  return contentOf(a) !== contentOf(b) ? "marks" : null;
}

/** A place where the file may repeat the measures directly before it. */
interface Candidate {
  first: number;
  second: number;
  length: number;
  /** How far its measures differ from the first time's, each from 0 to 1. */
  distance: number;
}

/** How far the notes of two measures (notesOf) differ: 0 for the same, 1 for nothing in common. */
function distanceOf(a: string, b: string): number {
  if (a === b) return 0;
  const [x, y] = [a.split(" "), b.split(" ")];
  const left = new Map<string, number>();
  for (const event of x) left.set(event, (left.get(event) ?? 0) + 1);
  let shared = 0;
  for (const event of y) {
    const n = left.get(event) ?? 0;
    if (n > 0) shared++;
    left.set(event, n - 1);
  }
  return 1 - shared / Math.max(x.length, y.length);
}

/**
 * The passages of `file` written out again directly after their first time.
 * The second time may leave the first at its end, as before a second ending,
 * or differ in single measures, its first one among them. A passage has several
 * different measures, so that a run of rests or an unchanging accompaniment is
 * none.
 */
function candidates(upload: string, file: MeasureInfo[]): Candidate[] {
  const notes = file.map((m) => notesOf(upload.slice(m.start, m.end)));
  const out: Candidate[] = [];
  for (let second = PASSAGE_MIN; second < file.length; second++)
    for (let first = second - PASSAGE_MIN; first >= 0; first--) {
      if (
        notes[first] !== notes[second] &&
        notes[first + 1] !== notes[second + 1]
      )
        continue;
      const period = second - first;
      if (new Set(notes.slice(first, second)).size < PASSAGE_MIN) continue;
      const equal: boolean[] = [];
      for (let k = 0; k < period && second + k < file.length; k++)
        equal.push(notes[first + k] === notes[second + k]);
      const last = equal.lastIndexOf(true) + 1;
      if (period - last > ENDING_MAX) continue;
      for (const length of new Set([last, equal.length])) {
        const differing = equal.slice(0, length).filter((e) => !e).length;
        if (length < PASSAGE_MIN || differing * DIFFERING > length) continue;
        let distance = 0;
        for (let k = 0; k < length; k++)
          distance += distanceOf(notes[first + k], notes[second + k]);
        out.push({ first, second, length, distance });
      }
    }
  return out;
}

/**
 * The passages of the file that explain why it has more measures than the
 * pages: a choice from the candidates, none over another, that takes as many
 * of the `surplus` measures as it can and no more, with the fewest passages
 * and the smallest differences. `exact` when it takes all of them, so that both
 * sides then have the same number of measures.
 */
export function findPassages(
  upload: string,
  file: MeasureInfo[],
  boxes: number,
): { passages: Passage[]; exact: boolean } {
  const surplus = file.reduce((n, m) => n + m.span, 0) - boxes;
  if (surplus < PASSAGE_MIN) return { passages: [], exact: false };
  const at = new Map<number, Candidate[]>();
  for (const c of candidates(upload, file))
    at.set(c.second, [...(at.get(c.second) ?? []), c]);
  // Per number of measures taken so far, the cheapest choice, at each measure.
  type Choice = {
    cost: number;
    taken: Candidate | null;
    before: Choice | null;
  };
  const best: Map<number, Choice>[] = file.map(() => new Map());
  best.push(new Map());
  best[0].set(0, { cost: 0, taken: null, before: null });
  const offer = (i: number, taken: number, choice: Choice) => {
    const have = best[i].get(taken);
    if (!have || choice.cost < have.cost) best[i].set(taken, choice);
  };
  for (let i = 0; i < file.length; i++)
    for (const [taken, choice] of best[i]) {
      offer(i + 1, taken, choice);
      for (const c of at.get(i) ?? []) {
        const spans = file
          .slice(i, i + c.length)
          .reduce((n, m) => n + m.span, 0);
        if (taken + spans <= surplus)
          offer(i + c.length, taken + spans, {
            cost: choice.cost + 1 + c.distance,
            taken: c,
            before: choice,
          });
      }
    }
  const most = Math.max(...best[file.length].keys());
  const passages: Passage[] = [];
  for (
    let choice: Choice | null = best[file.length].get(most)!;
    choice;
    choice = choice.before
  )
    if (choice.taken) {
      const { first, second, length } = choice.taken;
      const ids = (from: number) =>
        file.slice(from, from + length).map((m) => m.id);
      passages.unshift({ first: ids(first), second: ids(second) });
    }
  return { passages, exact: most === surplus };
}

/** The end of one time of a passage, as the pages print it. */
export interface PassageEnd {
  /** The file measures between this time and the next one: an ending of their own. */
  ending: number[];
  /** The last file measure of this time, its ending included. */
  last: number;
  /** A later time follows: a repeat end stands after this one. */
  repeats: boolean;
}

/**
 * How the pages print passages written out directly after one another: the
 * file measure a repeat starts at, and the end of each time. A passage that
 * returns later (a written-out da capo) has no repeat signs and is left out.
 */
export function repeatStructure(
  file: MeasureInfo[],
  passages: Passage[],
): { start: number; ends: PassageEnd[] }[] {
  const at = new Map(file.map((m, i) => [m.id, i]));
  const spans = passages
    .flatMap(({ first, second }) => {
      const [a, b] = [at.get(first[0]), at.get(second[0])];
      return a === undefined || b === undefined || a >= b
        ? []
        : [{ first: a, second: b, length: second.length }];
    })
    .filter(
      ({ first, second, length }) => second - first - length <= ENDING_MAX,
    )
    .sort((a, b) => a.second - b.second);
  const runs: (typeof spans)[] = [];
  for (const span of spans) {
    const run = runs.find((r) => r.at(-1)!.second === span.first);
    if (run) run.push(span);
    else runs.push([span]);
  }
  const range = (from: number, to: number) =>
    Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k);
  return runs.map((run) => {
    const ends = run.map(
      (span): PassageEnd => ({
        ending: range(span.first + span.length, span.second),
        last: span.second - 1,
        repeats: true,
      }),
    );
    const final = run.at(-1)!;
    const tail = final.second + final.length;
    const ending = range(
      tail,
      Math.min(file.length, tail + final.second - final.first - final.length),
    );
    ends.push({ ending, last: tail + ending.length - 1, repeats: false });
    return { start: run[0].first, ends };
  });
}

/** The elements with an xml:id in a measure's staves, in order. */
function identified(measure: string): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  for (const staff of elementsNamed(measure, "staff", true))
    for (const tag of tagsIn(measure.slice(staff.start, staff.end)))
      if (tag.kind !== "end") {
        const id = tag.attributes?.get("xml:id");
        if (id) out.push({ id, name: tag.name });
      }
  return out;
}

/**
 * Per xml:id in the measure `second`, that of the element at its place in
 * `first`; empty unless both hold the same elements in the same order.
 */
export function matchingIds(
  first: string,
  second: string,
): Map<string, string> {
  const [a, b] = [identified(first), identified(second)];
  return a.length === b.length && a.every((el, i) => el.name === b[i].name)
    ? new Map(b.map((el, i) => [el.id, a[i].id]))
    : new Map();
}
