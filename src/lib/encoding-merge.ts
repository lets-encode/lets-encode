// Merging an uploaded encoding into a piece's layout skeleton along an
// alignment (encoding-align.ts). The skeleton keeps its structure: measure
// zones, page and system breaks, labels, repeats, endings and signs. Each
// layout measure with a file measure takes that measure's staves and control
// events; staves the file leaves empty stay empty.
// Every staff filled from the file records the upload in its @resp.
//
// Pure string handling: MEI text in, MEI text out. No DOM, forge or network
// access.

import {
  alignMeasures,
  alignmentRecord,
  applyFileEdits,
  labelRanges,
  labelsHaveJumps,
  readMeasures,
  summariseAlignment,
  type Alignment,
  type AlignmentSummary,
  type FileEdits,
  type MeasureInfo,
  type Pin,
} from "./encoding-align.ts";
import { boxChanges, joinedChanges, type BoxChanges } from "./align/boxes.ts";
import {
  buildFacsimileMei,
  DEFAULT_SCORE_DEF,
  measureIdsIn,
  parseFacsimileMei,
  parseScoreDef,
  replaceScoreDef,
  type PageModel,
  type ScoreDefModel,
  type StaffModel,
} from "./mei-facsimile.ts";
import { withMeasureEdits } from "./encoding-measures.ts";
import {
  findPassages,
  matchingIds,
  repeatedMeasures,
  type Passage,
} from "./encoding-passages.ts";
import {
  changesStaff,
  definitionStates,
  dividingBars,
  fileSignOf,
  isDividingBar,
  movementStarts,
  withoutStaffKeys,
} from "./encoding-structure.ts";
import { addXmlIds } from "./mei-ids.ts";
import { applicationId, recordApplications } from "./mei-provenance.ts";
import {
  children,
  elementsNamed,
  escapeRegex,
  firstElementNamed,
  startTags,
  tagAttribute,
  tagsIn,
  textOf,
  withAttr,
  xmlUnescape,
  type Child,
} from "./mei-xml.ts";
import { keepFitting } from "./staff-groups.ts";

export { children, withAttr };

/** The <appInfo> entry the staves filled from an uploaded file point to. */
export const UPLOAD_APPLICATION = "Uploaded encoding";

export interface MergeResult {
  mei: string;
  /** Layout measures (indices) with at least one staff from the file. */
  filled: number[];
  /** Layout measures with no staff from the file. */
  empty: number[];
  /** File measures placed in no layout measure. */
  droppedMeasures: number;
  /**
   * The names of the measure-level elements dropped, one for each: a control
   * event that holds for its staff only and none of whose staves has a place,
   * or one an element it points to is gone from; an `<ossia>` whose staff has
   * no place.
   */
  droppedEvents: string[];
  /**
   * Score-definition changes between measures that could not be carried,
   * staff definitions that change a staff without a place among them.
   */
  droppedDefinitions: number;
  /**
   * `@staff` attributes inside a staff's content (cross-staff notes, chords,
   * rests, beams …) removed because the staff they name has no place.
   */
  crossStaffRemoved: number;
  /**
   * `@beam.with` and `@stem.with` attributes removed because the neighbouring
   * staff in their direction is no longer the same file staff.
   */
  neighbourRemoved: number;
  /**
   * Control events that hold for the whole score (holdsForScore) moved to the
   * first score staff from the file because none of their staves has a place.
   */
  movedEvents: number;
  /**
   * The layout measures (indices) where control events were dropped or moved,
   * and where a cross-staff or neighbour attribute was removed.
   */
  changedAt: { dropped: number[]; moved: number[]; crossStaff: number[] };
}

/**
 * The layout measures (indices) whose score definition the score sets itself:
 * where a movement's is set (`redefined`), the file's definitions before the
 * measure are left out. At every other measure the keys of single staves are
 * taken out of them, as the score sets those with its changes.
 */
export interface DefinedAt {
  redefined: ReadonlySet<number>;
}

/** The tag (or element) with its start tag's attribute `name` removed. */
const withoutAttr = (element: string, name: string): string =>
  element.replace(
    new RegExp(`^(<[^>]*?)\\s${escapeRegex(name)}="[^"]*"`),
    "$1",
  );

/** `xml` with each start and empty-element tag replaced by `rewrite`'s result. */
function rewriteTags(
  xml: string,
  rewrite: (tag: string, name: string) => string,
): string {
  let out = "";
  let last = 0;
  for (const tag of tagsIn(xml)) {
    if (tag.kind === "end") continue;
    out +=
      xml.slice(last, tag.start) +
      rewrite(xml.slice(tag.start, tag.end), tag.name);
    last = tag.end;
  }
  return out + xml.slice(last);
}

/** The xml:ids an XML fragment declares. */
const idsIn = (xml: string): string[] =>
  [...tagsIn(xml)].flatMap((tag) => {
    const id = tag.attributes?.get("xml:id");
    return id === undefined ? [] : [xmlUnescape(id)];
  });

/** The ids a control event refers to through its pointing attributes. */
function referencesOf(tag: string): string[] {
  return ["startid", "endid", "plist"].flatMap((name) =>
    (tagAttribute(tag, name) ?? "")
      .split(/\s+/)
      .filter((ref) => ref.startsWith("#"))
      .map((ref) => ref.slice(1)),
  );
}

/** The element with the xml:ids its start tag points to replaced as in `ids`. */
const withReferences = (element: string, ids: Map<string, string>): string =>
  element.replace(/^<[^>]*>/, (tag) =>
    tag.replace(
      /\b(startid|endid|plist)="([^"]*)"/g,
      (_, name: string, value: string) =>
        `${name}="${value.replace(/#(\S+)/g, (ref, id: string) =>
          ids.has(id) ? `#${ids.get(id)}` : ref,
        )}"`,
    ),
  );

/**
 * The upload with every xml:id the skeleton already uses renamed, and the
 * references to them inside attribute values with it.
 */
function withoutClashes(upload: string, taken: Set<string>): string {
  const renamed = new Map<string, string>();
  const own = idsIn(upload);
  const used = new Set([...taken, ...own]);
  for (const id of own) {
    if (!taken.has(id) || renamed.has(id)) continue;
    let fresh = `u-${id}`;
    for (let k = 2; used.has(fresh); k++) fresh = `u${k}-${id}`;
    used.add(fresh);
    renamed.set(id, fresh);
  }
  if (!renamed.size) return upload;
  return upload.replace(/(\s[\w.:-]+=")([^"]*)(")/g, (all, a, value, b) => {
    const name = a.trim();
    if (name === 'xml:id="')
      return renamed.has(value) ? `${a}${renamed.get(value)}${b}` : all;
    if (!value.includes("#")) return all;
    const mapped = value.replace(/#([^\s#]+)/g, (ref: string, id: string) =>
      renamed.has(id) ? `#${renamed.get(id)}` : ref,
    );
    return `${a}${mapped}${b}`;
  });
}

/**
 * A score definition from the file's: per staff, the file staff mapped to it,
 * else the skeleton's own; the skeleton's staff ids are kept.
 * A file group is carried, renumbered, where its staves all have a place and
 * stand next to each other in the same order, and where a definition can hold
 * it (keepFitting).
 */
export function mergedScoreDef(
  skeleton: ScoreDefModel,
  file: ScoreDefModel,
  staffMap: (number | null)[],
  staffCount: number,
): ScoreDefModel {
  const staves = Array.from({ length: staffCount }, (_, t) => {
    const s = staffMap.indexOf(t + 1);
    const own = skeleton.staves[t];
    const staff =
      (s >= 0 && file.staves[s]) || own || DEFAULT_SCORE_DEF.staves[0];
    const id = own?.id ?? (s >= 0 ? file.staves[s]?.id : undefined);
    return id ? { ...staff, id } : { ...staff, id: undefined };
  });
  const placed = file.groups.flatMap((group) => {
    const first = staffMap[group.start - 1] ?? null;
    const kept =
      first !== null &&
      Array.from(
        { length: group.end - group.start + 1 },
        (_, k) => staffMap[group.start - 1 + k],
      ).every((t, k) => t === first + k);
    return kept
      ? [{ ...group, start: first, end: first + group.end - group.start }]
      : [];
  });
  return { ...file, staves, groups: keepFitting(placed) };
}

/** The control events that hold for the whole score, on whatever staff they
    are written. */
const SCORE_EVENTS = new Set(["tempo", "reh", "repeatMark", "mNum"]);

/** The words by which a `<dir>` is a navigation sign, a tempo or a general
    pause. */
const SCORE_WORDS =
  /[𝄋𝄌]|(?<!\p{L})(?:D\.\s?[CS]\.|G\.\s?P\.|(?:da capo|dal segno|fine|coda|tempo|rit(?:ard(?:ando)?|en(?:uto)?)?|rall(?:entando)?|accel(?:erando)?|string(?:endo)?|allarg(?:ando)?)(?!\p{L}))/iu;

/**
 * Whether a control event holds for the whole score and not only for the
 * staff it is written on: a tempo, a rehearsal mark, a navigation sign, a
 * measure number, or a `<dir>` with the words of one of these.
 */
const holdsForScore = ({ name, text }: Child): boolean =>
  SCORE_EVENTS.has(name) || (name === "dir" && SCORE_WORDS.test(textOf(text)));

/** The editorial elements that can stand around control events in a measure. */
const EDITORIAL = new Set(
  "add app choice corr damage del lem orig rdg reg restore sic subst supplied unclear".split(
    " ",
  ),
);
/** Those whose children are alternatives, of which an empty one says that
    nothing stands there. */
const ALTERNATIVES = new Set(["app", "choice", "subst"]);

/** The elements directly inside `element`. */
const childrenOf = ({ tag, text }: Child): Child[] =>
  children(text.slice(tag.length).replace(/<\/[^>]*>$/, ""));

/** The whitespace a line holding the element at `start` begins with. */
function indentAt(xml: string, start: number): string {
  const lineStart = xml.lastIndexOf("\n", start) + 1;
  return /^[ \t]*/.exec(xml.slice(lineStart, start))![0];
}

/**
 * Merge `upload` into `skeleton` along `alignment` (computed on
 * readMeasures of both). `staffMap` gives, per file staff, its layout staff
 * or null; `staffCount` is the layout's staves per system. The skeleton keeps
 * its score definitions.
 *
 * References to staves are rewritten through the map: `@staff` inside a
 * staff's content, removed where its staff has no place; `@beam.with` and
 * `@stem.with`, removed where the neighbouring staff changes; `@staff` on
 * control events, which keep the staves that have a place. A control event
 * none of whose staves has a place moves to the first score staff from the
 * file when it holds for the whole score (holdsForScore) and points to no
 * note, else it is dropped. An editorial element around control events, such
 * as `<app>` or `<supplied>`, is dropped when none of them is left. Staff
 * definitions between measures and the staves of an `<ossia>` are renumbered;
 * those without a place are dropped, and an ossia with them.
 *
 * The file's changes of key and meter and its navigation signs are left out:
 * the tasks after the alignment set them (encoding-proposal.ts). Its double and
 * final barlines (dividingBars) and its other ones but repeats are kept where
 * the layout has none.
 *
 * The measures of `repeated` (repeatedMeasures) are not written: the score
 * holds the measures they repeat. A control event that leads from one of them
 * to a measure outside, as a slur into a second ending, starts or ends at the
 * matching elements of the measure it repeats.
 *
 * With `within` only the layout measures from `from` up to but excluding `to`
 * are written, the others stay as the skeleton has them, and the counts are
 * those of the measures written. `defined` names the measures whose definition
 * the score sets (DefinedAt).
 */
export function mergeEncoding(
  skeleton: string,
  upload: string,
  alignment: Alignment,
  staffMap: (number | null)[],
  staffCount: number,
  {
    repeated = new Map(),
    within,
    defined,
  }: {
    repeated?: ReadonlyMap<number, number>;
    within?: { from: number; to: number };
    defined?: DefinedAt;
  } = {},
): MergeResult {
  const skeletonIds = idsIn(skeleton);
  const file = withoutClashes(upload, new Set(skeletonIds));
  const layout = readMeasures(skeleton);
  let fileMeasures = readMeasures(file);
  const states = definitionStates(file, fileMeasures);
  fileMeasures = fileMeasures.map((m, i) => ({
    ...m,
    leading: states[i].kept,
  }));
  const resp = `#${applicationId(UPLOAD_APPLICATION)}`;
  const mapStaff = (n: number) => staffMap[n - 1] ?? null;
  /** The file staff at score staff `t`, or null. */
  const fileStaffAt = (t: number) => {
    const s = staffMap.indexOf(t);
    return s < 0 ? null : s + 1;
  };
  const placedStaves = staffMap.filter((t): t is number => t !== null);
  const top = placedStaves.length ? Math.min(...placedStaves) : null;
  /** A list of file staff numbers as the score staves of those with a place. */
  const mapList = (value: string) =>
    value.split(/\s+/).flatMap((n) => {
      const t = n ? mapStaff(Number(n)) : null;
      return t === null ? [] : [t];
    });
  let crossStaffRemoved = 0;
  let neighbourRemoved = 0;
  let movedEvents = 0;
  const droppedAt = new Set<number>();
  const movedAt = new Set<number>();
  const crossStaffAt = new Set<number>();
  /** The tag with its `@staff` mapped, or removed when no staff has a place. */
  const mapStaffAttr = (tag: string) => {
    const staves = tagAttribute(tag, "staff");
    if (staves === null) return tag;
    const mapped = mapList(staves);
    if (mapped.length) return withAttr(tag, "staff", mapped.join(" "));
    crossStaffRemoved++;
    return withoutAttr(tag, "staff");
  };
  /** File staff `s`'s content as score staff `t`. */
  const placeStaff = (text: string, s: number, t: number) =>
    rewriteTags(text, (tag) => {
      let out = mapStaffAttr(tag);
      for (const name of ["beam.with", "stem.with"]) {
        const side = tagAttribute(out, name);
        const step = side === "above" ? -1 : side === "below" ? 1 : 0;
        if (step && fileStaffAt(t + step) !== s + step) {
          out = withoutAttr(out, name);
          neighbourRemoved++;
        }
      }
      return out;
    });

  // First the staves of every layout measure, so the ids they carry are
  // known before the control events referring to them are kept or dropped.
  const plans = layout.flatMap((box, i) => {
    if (within && (i < within.from || i >= within.to)) return [];
    const removedBefore = crossStaffRemoved + neighbourRemoved;
    const slot = alignment.matches[i];
    const measure = slot ? fileMeasures[slot.measure] : null;
    const fileChildren = measure
      ? children(
          file
            .slice(measure.start, measure.end)
            .replace(/^<[^>]*>|<\/measure>$/g, ""),
        )
      : [];
    const staves: string[] = [];
    let fromFile = false;
    for (let t = 1; t <= staffCount; t++) {
      const source = fileChildren.find(
        (child) =>
          child.name === "staff" &&
          mapStaff(Number(tagAttribute(child.tag, "n"))) === t,
      );
      const n = source && Number(tagAttribute(source.tag, "n"));
      const events = measure && n ? (measure.events.get(n) ?? 0) : 0;
      if (source && events > 0 && measure!.span > 1) {
        staves.push(
          `<staff n="${t}" resp="${resp}"><layer n="1"><mRest/></layer></staff>`,
        );
        fromFile = true;
      } else if (source && events > 0) {
        staves.push(
          withAttr(
            withAttr(placeStaff(source.text, n!, t), "n", String(t)),
            "resp",
            resp,
          ),
        );
        fromFile = true;
      } else staves.push(`<staff n="${t}"><layer n="1"/></staff>`);
    }
    if (crossStaffRemoved + neighbourRemoved > removedBefore)
      crossStaffAt.add(i);
    return [{ i, box, slot, measure, fileChildren, staves, fromFile }];
  });

  const present = new Set([
    ...skeletonIds,
    ...plans.flatMap((plan) => plan.staves.flatMap(idsIn)),
  ]);
  const droppedEvents: string[] = [];
  let droppedDefinitions = 0;
  // Per file measure, the control events of the measures that repeat it which
  // lead to an element of the score, with their references in it.
  const onward = new Map<number, Child[]>();
  for (const [from, to] of repeated) {
    const text = (m: number) =>
      file.slice(fileMeasures[m].start, fileMeasures[m].end);
    const ids = matchingIds(text(to), text(from));
    const events = children(
      text(from).replace(/^<[^>]*>|<\/measure>$/g, ""),
    ).filter(
      (child) =>
        child.name !== "staff" &&
        referencesOf(child.tag).some((id) => present.has(id)),
    );
    const own = [...(onward.get(to) ?? [])];
    for (const child of events) {
      const references = referencesOf(child.tag);
      if (!references.every((id) => present.has(ids.get(id) ?? id))) continue;
      // Into an earlier measure it would end before it starts.
      const ends = tagAttribute(child.tag, "endid")?.slice(1);
      if (ends && ids.has(ends)) continue;
      own.push({
        ...child,
        tag: withReferences(child.tag, ids),
        text: withReferences(child.text, ids),
      });
    }
    if (own.length) onward.set(to, own);
  }
  /**
   * A score-definition change with its staff definitions renumbered, those
   * without a place and staff groups left empty removed; null when it is
   * left without attributes and content. `before` is the definition in force
   * until then.
   */
  const scoreDefChange = (
    definition: string,
    before: ScoreDefModel,
  ): string | null => {
    let out = "";
    let last = 0;
    for (const def of elementsNamed(definition, "staffDef", true)) {
      const t = mapStaff(Number(tagAttribute(def.tag, "n")));
      const between = definition.slice(last, def.start);
      if (t === null) {
        out += between.replace(/\s*$/, "");
        if (changesStaff(before, def)) droppedDefinitions++;
      } else
        out +=
          between +
          withAttr(definition.slice(def.start, def.end), "n", String(t));
      last = def.end;
    }
    out += definition.slice(last);
    for (let previous = ""; previous !== out; ) {
      previous = out;
      out = out.replace(/\s*<staffGrp\b[^>]*?(?:\/>|>\s*<\/staffGrp>)/g, "");
    }
    const open = /^<[^>]*>/.exec(out)![0];
    const content = out
      .slice(open.length)
      .replace(/<\/scoreDef>$/, "")
      .trim();
    const attributes = [...tagsIn(open)][0].attributes ?? new Map();
    return content || [...attributes.keys()].some((name) => name !== "xml:id")
      ? out
      : null;
  };
  const leadingOf = (measure: MeasureInfo, index: number): string[] =>
    index === 0
      ? []
      : measure.leading.flatMap((definition) => {
          const name = /^<(\w+)/.exec(definition)![1];
          const before = states[index - 1].def;
          if (name === "scoreDef") {
            const kept = scoreDefChange(definition, before);
            return kept === null ? [] : [kept];
          }
          const t =
            name === "staffDef"
              ? mapStaff(Number(tagAttribute(definition, "n")))
              : null;
          if (t !== null) return [withAttr(definition, "n", String(t))];
          if (
            name !== "staffDef" ||
            changesStaff(
              before,
              firstElementNamed(definition, "staffDef", true)!,
            )
          )
            droppedDefinitions++;
          return [];
        });
  /** An `<ossia>` with its staves renumbered; null when one has no place. */
  const ossiaOf = (text: string): string | null =>
    [...startTags(text, "staff")].some(
      ({ tag }) => mapStaff(Number(tagAttribute(tag, "n"))) === null,
    )
      ? null
      : rewriteTags(text, (tag, name) =>
          name === "staff"
            ? withAttr(
                tag,
                "n",
                String(mapStaff(Number(tagAttribute(tag, "n")))),
              )
            : mapStaffAttr(tag),
        );

  /**
   * A measure-level element of the file at layout measure `i` with its staves
   * mapped; empty when it is dropped or is a sign the score's tasks set.
   */
  const placeEvent = (child: Child, i: number): string[] => {
    const drop = () => {
      droppedEvents.push(child.name);
      droppedAt.add(i);
      return [];
    };
    if (EDITORIAL.has(child.name)) {
      const inside = childrenOf(child);
      if (!inside.length) return [child.text];
      let rest = child.text.slice(child.tag.length);
      let out = child.tag;
      let left = false;
      for (const event of inside) {
        const at = rest.indexOf(event.text);
        const placed = placeEvent(event, i);
        const empty =
          ALTERNATIVES.has(child.name) && EDITORIAL.has(event.name)
            ? [`${event.tag.replace(/\s*\/?>$/, "")}/>`]
            : [];
        left ||=
          placed.length > 0 &&
          (!EDITORIAL.has(event.name) || childrenOf(event).length > 0);
        out += rest.slice(0, at) + (placed.length ? placed : empty).join("");
        rest = rest.slice(at + event.text.length);
      }
      return left ? [out + rest] : [];
    }
    if (fileSignOf(child.text)) return [];
    if (child.name === "ossia") {
      const ossia = ossiaOf(child.text);
      return ossia === null ? drop() : [ossia];
    }
    const references = referencesOf(child.tag);
    if (references.some((id) => !present.has(id))) return drop();
    const staves = tagAttribute(child.tag, "staff");
    if (!staves) return [child.text];
    const mapped = mapList(staves);
    if (mapped.length) return [withAttr(child.text, "staff", mapped.join(" "))];
    if (references.length || top === null || !holdsForScore(child))
      return drop();
    movedEvents++;
    movedAt.add(i);
    return [withAttr(child.text, "staff", String(top))];
  };

  const starts = movementStarts(file, fileMeasures);
  const bars = dividingBars(file, fileMeasures, alignment.matches, repeated);
  let out = "";
  let last = 0;
  for (const plan of plans) {
    const { i, box, slot, measure } = plan;
    const own = children(
      skeleton.slice(box.start, box.end).replace(/^<[^>]*>|<\/measure>$/g, ""),
    ).filter((child) => child.name !== "staff");
    const events =
      measure && slot!.part === 0
        ? [...plan.fileChildren, ...(onward.get(slot!.measure) ?? [])].flatMap(
            (child) => (child.name === "staff" ? [] : placeEvent(child, i)),
          )
        : [];
    const pad = indentAt(skeleton, box.start);
    const inner = `${pad}   `;
    let open = /^<[^>]*>/
      .exec(skeleton.slice(box.start, box.end))![0]
      .replace(/\/>$/, ">");
    // The file's barlines are kept where the layout has none; repeats come from
    // the layout alone, double and final ones stand at the end of a measure
    // (dividingBars). A multi-measure rest's left barline goes to its first
    // measure, its right to its last.
    if (!tagAttribute(open, "right") && bars.has(i))
      open = withAttr(open, "right", bars.get(i)!);
    const fileOpen = measure
      ? /^<[^>]*>/.exec(file.slice(measure.start))![0]
      : "";
    const sides = [
      ...(slot?.part === 0 ? ["left"] : []),
      ...(measure && slot!.part === measure.span - 1 ? ["right"] : []),
    ];
    for (const side of sides) {
      const barline = tagAttribute(fileOpen, side);
      if (
        !tagAttribute(open, side) &&
        barline &&
        !barline.startsWith("rpt") &&
        !(
          isDividingBar(barline) &&
          (side === "right" || !starts.has(slot!.measure))
        )
      )
        open = withAttr(open, side, barline);
    }
    const carried =
      measure && slot!.part === 0 && !defined?.redefined.has(i)
        ? leadingOf(measure, slot!.measure)
        : [];
    const leading = defined
      ? carried.map(withoutStaffKeys).filter(Boolean)
      : carried;
    out +=
      skeleton.slice(last, box.start) +
      leading.map((definition) => `${definition}\n${pad}`).join("") +
      `${open}\n` +
      [
        // A measure's number stands before its staves (MEI schema).
        ...events.filter((text) => text.startsWith("<mNum")),
        ...plan.staves,
        ...events.filter((text) => !text.startsWith("<mNum")),
        ...own.map((child) => child.text),
      ]
        .map((line) => `${inner}${line}\n`)
        .join("") +
      `${pad}</measure>`;
    last = box.end;
  }
  out += skeleton.slice(last);

  // A file measure's definitions are written with its first slot; when that
  // slot has no place, they are lost.
  const firstPlaced = new Set(
    alignment.matches.flatMap((slot) =>
      slot && slot.part === 0 ? [slot.measure] : [],
    ),
  );
  const placed = new Set(
    alignment.matches.flatMap((slot) => (slot ? [slot.measure] : [])),
  );
  fileMeasures.forEach((measure, m) => {
    if (!within && m > 0 && !firstPlaced.has(repeated.get(m) ?? m))
      droppedDefinitions += measure.leading.length;
  });

  const filled = plans.flatMap((plan) => (plan.fromFile ? [plan.i] : []));
  const mei = filled.length
    ? recordApplications(out, [{ name: UPLOAD_APPLICATION }])
    : out;
  return {
    mei: addXmlIds(mei),
    filled,
    empty: plans.flatMap((plan) => (plan.fromFile ? [] : [plan.i])),
    droppedMeasures: within
      ? 0
      : fileMeasures.filter((_, m) => !placed.has(repeated.get(m) ?? m)).length,
    droppedEvents,
    droppedDefinitions,
    crossStaffRemoved,
    neighbourRemoved,
    movedEvents,
    changedAt: {
      dropped: [...droppedAt],
      moved: [...movedAt],
      crossStaff: [...crossStaffAt],
    },
  };
}

/** Each `<score>`'s own score definition: the first `<scoreDef>` after it. */
function opening(mei: string): { start: number; end: number }[] {
  return [...startTags(mei, "score")].flatMap(({ start }) => {
    for (const element of elementsNamed(mei.slice(start), "scoreDef", true))
      return [{ start: start + element.start, end: start + element.end }];
    return [];
  });
}

/**
 * The layout skeleton of a piece's score and the pages it is built from: the
 * score's own, or `own` where its boxes were corrected in the alignment. Its
 * measures are rebuilt empty from the zones, breaks and marks the score
 * records, with its header and each `<score>`'s score definition carried over
 * as written. A score that already holds an uploaded encoding's notation gives
 * the skeleton it was merged into.
 */
function skeletonWithPages(
  current: string,
  own?: PageModel[],
): { mei: string; pages: PageModel[]; before: PageModel[] } {
  const parsed = parseFacsimileMei(current);
  const before = parsed.pages;
  const pages = own ?? before;
  const rebuilt = buildFacsimileMei(
    { headXml: parsed.headXml, scoreDef: parsed.scoreDef, pages },
    {
      withBreaks: true,
      emptyMeasures: true,
      taken: measureIdsIn(current),
    },
  );
  const from = opening(current);
  const to = opening(rebuilt);
  if (from.length !== to.length) return { mei: rebuilt, pages, before };
  let out = "";
  let last = 0;
  to.forEach((at, k) => {
    out +=
      rebuilt.slice(last, at.start) + current.slice(from[k].start, from[k].end);
    last = at.end;
  });
  return { mei: out + rebuilt.slice(last), pages, before };
}

/**
 * The one-line record of a merge, for its commit message and the change it
 * enters in the score's header.
 */
export function alignmentMessage(
  taskId: string,
  layout: MeasureInfo[],
  result: MergeResult,
): string {
  const parts = [
    result.filled.length
      ? `measures ${labelRanges(layout, result.filled)} from the encoding`
      : "no measures from the encoding",
    ...(result.empty.length
      ? [`${labelRanges(layout, result.empty)} empty`]
      : []),
    ...(result.droppedMeasures
      ? [
          `${result.droppedMeasures} encoding measure${result.droppedMeasures === 1 ? "" : "s"} dropped`,
        ]
      : []),
  ];
  return `Align the uploaded encoding (${taskId}): ${parts.join(", ")}`;
}

/** A problem checkScore finds: the measure it is in (index in score order), if any. */
export interface ScoreProblem {
  measure: number | null;
  text: string;
}

/**
 * What is wrong with a merged score's references: a `@staff` value that
 * names no staff 1..`staffCount`, and a `#id` in `@startid`, `@endid` or
 * `@plist` that no element of the score carries. The number of staves may be
 * given per measure (its index in score order), as movements can differ; what
 * stands before a measure has that measure's. With `within` only the measures
 * from `from` up to but excluding `to` are read, with what stands before each.
 */
export function checkScore(
  mei: string,
  staffCount: number | ((measure: number) => number),
  within: { from: number; to: number } | null = null,
): ScoreProblem[] {
  const countAt =
    typeof staffCount === "number" ? () => staffCount : staffCount;
  const bodyAt = mei.indexOf("<body");
  if (bodyAt < 0) return [];
  const ids = new Set(idsIn(mei));
  const problems: ScoreProblem[] = [];
  let measure: number | null = null;
  let count = 0;
  let label = "";
  for (const tag of tagsIn(mei, bodyAt)) {
    if (tag.kind === "end") {
      if (tag.name === "measure") measure = null;
      continue;
    }
    if (tag.name === "measure") {
      measure = count++;
      label = xmlUnescape(tag.attributes?.get("n") ?? String(count));
    }
    const at = measure ?? count;
    if (within && (at < within.from || at >= within.to)) continue;
    const where = measure === null ? "Between measures" : `Measure ${label}`;
    const staves = tag.attributes?.get("staff");
    const available = countAt(at);
    for (const n of staves?.split(/\s+/).filter(Boolean) ?? [])
      if (!/^\d+$/.test(n) || Number(n) < 1 || Number(n) > available)
        problems.push({
          measure,
          text: `${where}: <${tag.name}> names staff ${n}, the score has ${available}`,
        });
    for (const name of ["startid", "endid", "plist"])
      for (const ref of tag.attributes?.get(name)?.split(/\s+/) ?? [])
        if (ref.startsWith("#") && !ids.has(xmlUnescape(ref.slice(1))))
          problems.push({
            measure,
            text: `${where}: <${tag.name}> points to ${ref}, which is not in the score`,
          });
  }
  return problems;
}

/** What alignEncoding works from: the piece's files and the volunteer's choices. */
export interface EncodingInput {
  /** The piece's score as the campaign holds it. */
  current: string;
  /** The uploaded encoding, as committed. */
  upload: string;
  pins: Pin[];
  /** Changes to the uploaded file's measure sequence; absent: none. */
  fileEdits?: FileEdits;
  /**
   * The passages the file writes out again where the pages print them once;
   * absent: those found (findPassages) where they make both sides hold the
   * same number of measures, else none.
   */
  passages?: Passage[];
  /** The pages where their boxes were corrected (numberedPages); absent: the score's. */
  pages?: PageModel[];
  /** The boxes earlier submissions of the alignment corrected. */
  boxChanges?: BoxChanges;
}

export interface AlignedEncoding {
  /**
   * The upload with an xml:id on every element and the file edits applied,
   * as merged and rendered.
   */
  upload: string;
  /** The layout skeleton's measures, in score order. */
  layout: MeasureInfo[];
  /** The upload's measures after the file edits. */
  file: MeasureInfo[];
  /**
   * The upload with its measures divided and merged, before any is removed or
   * added: the text a further division or merge is made on.
   */
  uploadChanged: string;
  /** The xml:ids of the upload's measures before the file edits (shiftPins). */
  fileIds: string[];
  /** Their labels, '' for none. */
  fileLabels: string[];
  /** The file measures the edits removed, with their labels ('' for none). */
  fileRemoved: { id: string; label: string }[];
  /** The empty file measures the edits added, as the edits name them. */
  fileAdded: FileEdits["added"];
  alignment: Alignment;
  /** The passages written out again, and per file measure of a later time the measure it repeats. */
  passages: Passage[];
  repeated: Map<number, number>;
  /** The boxes corrected in the alignment, of measures the pages have. */
  boxChanges: BoxChanges;
  /** Passages found that are not among them. */
  foundPassages: Passage[];
  summary: AlignmentSummary;
  /**
   * The score with the file's notation in every staff the file has in any
   * movement, in its order, under the definition it opens with: what the merge
   * leaves out or moves is read from it. It is not written into the campaign.
   */
  merged: MergeResult;
  /** The score the alignment writes into the campaign: the campaign's, with its corrected boxes. */
  score: string;
  /** What checkScore finds in the merged score; empty when it is sound. */
  problems: ScoreProblem[];
  /** The alignment record, as `alignment.json` is written. */
  record: string;
}

/**
 * The score definition of the file `upload` with every staff it has in any of
 * its movements: that of its opening and, for further staves, that of the
 * first movement that has them, or a plain one for a staff that is only noted.
 */
function withEveryStaff(upload: string, file: MeasureInfo[]): ScoreDefModel {
  const def = parseScoreDef(upload);
  const states = definitionStates(upload, file);
  const count = Math.max(
    def.staves.length,
    ...states.map((state) => state.def.staves.length),
    ...file.flatMap((m) =>
      [...m.events].flatMap(([n, events]) => (events > 0 ? [n] : [])),
    ),
  );
  const further = Array.from(
    { length: count - def.staves.length },
    (_, i): StaffModel => {
      const at = def.staves.length + i;
      const { id: _id, ...staff } =
        states.find((state) => state.def.staves[at])?.def.staves[at] ??
        DEFAULT_SCORE_DEF.staves[0];
      return staff;
    },
  );
  return { ...def, staves: [...def.staves, ...further] };
}

/**
 * Align an uploaded encoding, after its file edits (withMeasureEdits,
 * applyFileEdits), with the piece's measures, and merge it into the layout
 * skeleton for the preview. The alignment and its record say nothing of the
 * staves: the score definition task chooses them per movement and merges the
 * notation (encoding-movements.ts). Throws when a measure cannot be divided or
 * merged as the file edits say.
 */
export function alignEncoding(input: EncodingInput): AlignedEncoding {
  const {
    mei: skeleton,
    pages,
    before,
  } = skeletonWithPages(input.current, input.pages);
  const withIds = addXmlIds(input.upload, "u-");
  const fileEdits = input.fileEdits ?? { removed: [], added: [] };
  const uploadChanged = withMeasureEdits(withIds, fileEdits.changed ?? []);
  const upload = applyFileEdits(uploadChanged, fileEdits);
  const unedited = readMeasures(withIds);
  const removed = new Set(fileEdits.removed);
  const layout = readMeasures(skeleton);
  const file = readMeasures(upload);
  const measures = new Set(layout.map((m) => m.id));
  const changes = joinedChanges(
    input.boxChanges ?? { changed: [], removed: [] },
    boxChanges(before, pages),
  );
  changes.changed = changes.changed.filter((id) => measures.has(id));
  const fileDef = withEveryStaff(upload, file);
  const staffCount = fileDef.staves.length;
  const found = findPassages(upload, file, layout.length);
  const passages = input.passages ?? (found.exact ? found.passages : []);
  const repeated = repeatedMeasures(file, passages);
  const alignment = alignMeasures(layout, file, input.pins, {
    // With a passage taken out, the file counts on where the pages do not.
    labels: !repeated.size && labelsHaveJumps(unedited),
    repeated,
  });
  const merged = mergeEncoding(
    replaceScoreDef(skeleton, fileDef),
    upload,
    alignment,
    fileDef.staves.map((_, s) => s + 1),
    staffCount,
    { repeated },
  );
  return {
    upload,
    layout,
    file,
    uploadChanged,
    fileIds: unedited.map((m) => m.id),
    fileLabels: unedited.map((m) => m.label),
    fileRemoved: readMeasures(uploadChanged).flatMap((m) =>
      removed.has(m.id) ? [{ id: m.id, label: m.label }] : [],
    ),
    fileAdded: fileEdits.added.filter((a) => file.some((m) => m.id === a.id)),
    alignment,
    passages,
    repeated,
    boxChanges: changes,
    foundPassages: found.passages.filter(
      ({ second }) =>
        !second.some((id) => repeated.has(file.findIndex((m) => m.id === id))),
    ),
    summary: summariseAlignment(file, alignment),
    merged,
    score: input.pages
      ? buildFacsimileMei(
          {
            headXml: parseFacsimileMei(input.current).headXml,
            scoreDef: parseScoreDef(skeleton),
            pages,
          },
          { withBreaks: true, taken: measureIdsIn(input.current) },
        )
      : input.current,
    problems: checkScore(merged.mei, staffCount),
    record: alignmentRecord(
      input.pins,
      alignment,
      { fileEdits: input.fileEdits, passages: input.passages },
      passages,
      changes,
    ),
  };
}
