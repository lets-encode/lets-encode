// The encoding alignment as it is edited: the fixed links and the file measure
// edits, the alignment computed from them, the measure selected on the score,
// and the changes to the file's measures.

import { untrack } from "svelte";
import {
  addFileMeasure,
  boxChangesOf,
  changedFileIds,
  fileEditsOf,
  labelRanges,
  passagesOf,
  pinPlaced,
  pinsOf,
  pinTo,
  readMeasures,
  shiftPins,
  withoutAddedMeasure,
  type FileEdits,
  type FileSlot,
  type Pin,
} from "../encoding-align.ts";
import {
  alignEncoding,
  type AlignedEncoding,
  type EncodingInput,
} from "../encoding-merge.ts";
import {
  dividedMeasureId,
  divisionPoints,
  mergeMeasures,
  withMeasureEdits,
  type MeasureEdit,
} from "../encoding-measures.ts";
import {
  differenceOf,
  type Difference,
  type Passage,
} from "../encoding-passages.ts";
import { recorded } from "../box-editor-rules.ts";
import { addXmlIds } from "../mei-ids.ts";
import { scoreSegments } from "../mei-segments.ts";
import {
  boxPages,
  movedPins,
  numberedPages,
  type BoxChanges,
} from "./boxes.ts";
import { parseFacsimileMei, type PageModel } from "../mei-facsimile.ts";
import {
  measureName,
  withEdits,
  withoutEdits,
  type MeasureChoices,
} from "./measure-edits.ts";
import { movementNames, numberingText, sharedLabels } from "./labels.ts";
import { alignedPreview } from "./preview.ts";
import { alignmentProblems, emptyTexts } from "./problems.ts";

/** What is aligned: the campaign's score and the uploaded file. */
export type AlignSource = Pick<EncodingInput, "current" | "upload">;

/** The choices of an alignment, as its record and its draft keep them. */
export type AlignEdits = Pick<
  EncodingInput,
  "pins" | "fileEdits" | "passages" | "pages"
>;

export interface AlignEditorHost {
  /** The scores to align; null while they are not loaded. */
  source(): AlignSource | null;
  canEdit(): boolean;
}

export class AlignEditor {
  // The fixed links and the file measure edits chosen.
  pins = $state<Pin[]>([]);
  fileEdits = $state<FileEdits>({ removed: [], added: [] });
  // The passages written out again, once chosen by hand; undefined: found
  // automatically (findPassages).
  passages = $state<Passage[] | undefined>();
  // The pages with corrected boxes; undefined: the campaign's. And the boxes
  // the loaded record says were corrected.
  pages = $state.raw<PageModel[] | undefined>();
  #recorded = $state.raw<BoxChanges>({ changed: [], removed: [] });
  // The measure selected on the score: a layout measure label and, where
  // the viewer knows it, its position among the layout measures.
  selectedMeasure = $state<string | null>(null);
  selectedAt = $state<number | null>(null);
  #host: AlignEditorHost;

  // Undo: the choices after each change, up to the one shown (#at).
  #history = $state.raw<AlignEdits[]>([]);
  #at = $state(0);
  #current = "";

  /** Constructed during a component's initialisation. */
  constructor(host: AlignEditorHost) {
    this.#host = host;
    // The choices one action changes are one step.
    $effect(() => {
      if (!this.#host.source()) return;
      const edits = this.edits();
      untrack(() => this.#record(edits));
    });
  }

  #record(edits: AlignEdits) {
    const json = JSON.stringify(edits);
    if (json === this.#current) return;
    this.#current = json;
    const next = recorded(this.#history, this.#at, edits);
    this.#history = next.history;
    this.#at = next.index;
  }
  #restore(i: number) {
    const edits = this.#history[i];
    this.#at = i;
    this.#current = JSON.stringify(edits);
    this.pins = edits.pins ?? [];
    this.fileEdits = edits.fileEdits ?? { removed: [], added: [] };
    this.passages = edits.passages;
    this.pages = edits.pages;
    this.forgetEmptied();
  }
  canUndo = $derived(this.#at > 0);
  canRedo = $derived(this.#at < this.#history.length - 1);
  undo = () => {
    if (this.canUndo) this.#restore(this.#at - 1);
  };
  redo = () => {
    if (this.canRedo) this.#restore(this.#at + 1);
  };

  /** Take the choices of an alignment record (`alignment.json`) and the
      pages of the score saved with it. */
  load(record: string | null, saved?: PageModel[]) {
    // Edits of the file's measures that cannot be made again are an error here.
    const fileEdits = fileEditsOf(record);
    const source = this.#host.source();
    if (source && fileEdits.changed)
      withMeasureEdits(addXmlIds(source.upload, "u-"), fileEdits.changed);
    const own = this.#campaignPages();
    const pages = saved && boxPages(saved);
    this.pages =
      pages && own && JSON.stringify(pages) !== JSON.stringify(own)
        ? pages
        : undefined;
    this.#recorded = boxChangesOf(record);
    this.pins = pinsOf(record);
    this.fileEdits = fileEdits;
    const { passages, chosen } = passagesOf(record);
    this.passages = chosen ? passages : undefined;
    const edits = this.edits();
    this.#history = [edits];
    this.#at = 0;
    this.#current = JSON.stringify(edits);
  }

  /** The choices as plain values. */
  edits(): AlignEdits {
    return {
      pins: $state.snapshot(this.pins),
      fileEdits: $state.snapshot(this.fileEdits),
      passages: $state.snapshot(this.passages),
      pages: this.pages,
    };
  }

  #campaignPages = (): PageModel[] | null => {
    const source = this.#host.source();
    return source && boxPages(parseFacsimileMei(source.current).pages);
  };
  /** The pages with their boxes as they are aligned. */
  boxes = (): PageModel[] => this.pages ?? this.#campaignPages() ?? [];

  /** The choices with the boxes of `pages`, the fixed links on the measures
      they were on. */
  editsWith(pages: PageModel[]): AlignEdits {
    const { current } = this.#host.source()!;
    const idsOf = (list: PageModel[]) =>
      list.flatMap((page) => page.zones.map((zone) => zone.id));
    const next = numberedPages(current, pages);
    const same = JSON.stringify(next) === JSON.stringify(this.#campaignPages());
    return {
      ...this.edits(),
      pins: movedPins(
        $state.snapshot(this.pins),
        idsOf(this.boxes()),
        idsOf(next),
      ),
      pages: same ? undefined : next,
    };
  }
  /** Align with the boxes of `pages`. */
  useBoxes = (pages: PageModel[]) => {
    const { pins, pages: next } = this.editsWith(pages);
    this.selectedMeasure = this.selectedAt = null;
    this.pages = next;
    this.pins = pins;
  };
  /** Take back the boxes corrected since the last submission. */
  dropBoxes = () => this.useBoxes(this.#campaignPages()!);
  // The boxes corrected in the alignment, for the panel and the review.
  boxList = $derived.by(() => {
    const { aligned } = this;
    if (!aligned) return null;
    const { changed, removed } = aligned.boxChanges;
    if (!changed.length && !removed.length) return null;
    const ids = new Set(changed);
    const at = aligned.layout.flatMap((m, i) => (ids.has(m.id) ? [i] : []));
    return {
      text: [
        ...(at.length
          ? [
              `Corrected in measure${at.length === 1 ? "" : "s"} ${labelRanges(aligned.layout, at)}`,
            ]
          : []),
        ...(removed.length ? [`${removed.length} removed`] : []),
      ].join(" · "),
      measures: at,
    };
  });

  input = $derived.by((): EncodingInput | null => {
    const source = this.#host.source();
    return source
      ? { ...source, ...this.edits(), boxChanges: this.#recorded }
      : null;
  });
  aligned = $derived.by((): AlignedEncoding | null =>
    this.input ? alignEncoding(this.input) : null,
  );
  /** The score to show beside the pages (alignedPreview). */
  preview = $derived(this.aligned ? alignedPreview(this.aligned) : null);

  selectedBox = $derived.by(() => {
    const aligned = this.aligned;
    if (this.selectedMeasure === null || !aligned) return null;
    if (this.selectedAt !== null)
      return this.selectedAt < aligned.layout.length ? this.selectedAt : null;
    const i = aligned.layout.findIndex((m) => m.label === this.selectedMeasure);
    return i < 0 ? null : i;
  });
  selectedMatch = $derived(
    this.selectedBox === null
      ? null
      : (this.aligned?.alignment.matches[this.selectedBox] ?? null),
  );

  // The layout measures the last action at the selected one left empty.
  #emptied = $state.raw<number[]>([]);
  /** Carry out `action` at the selected measure and note what it empties. */
  act = <T>(action: () => T): T => {
    const before = this.aligned?.alignment.matches ?? [];
    const result = action();
    const after = this.aligned?.alignment.matches ?? [];
    this.#emptied = after.flatMap((s, i) => (!s && before[i] ? [i] : []));
    return result;
  };
  /** Forget what the last action emptied: another measure is selected. */
  forgetEmptied = () => {
    this.#emptied = [];
  };
  /** Why the selected measure, and those the last action emptied, hold no
      measure of the encoding. */
  emptyLines = $derived.by((): string[] => {
    const { aligned, selectedBox } = this;
    if (!aligned || selectedBox === null) return [];
    const { matches } = aligned.alignment;
    const at = [...new Set([selectedBox, ...this.#emptied])];
    return emptyTexts(
      at.filter((box) => !matches[box]),
      aligned.layout,
      matches,
      this.pins,
      this.#host.canEdit(),
    );
  });

  // The file measures some layout measure holds, those repeating one included.
  held = $derived.by(() => {
    const held = new Set(
      (this.aligned?.alignment.matches ?? []).flatMap((s) =>
        s ? [s.measure] : [],
      ),
    );
    for (const [from, to] of this.aligned?.repeated ?? [])
      if (held.has(to)) held.add(from);
    return held;
  });
  // The file measures that repeat the one the selected measure holds.
  selectedRepeats = $derived(
    [...(this.aligned?.repeated ?? [])]
      .filter(([, to]) => to === this.selectedMatch?.measure)
      .map(([from]) => from),
  );

  // The empty measures added to the file.
  addedIds = $derived(new Set(this.aligned?.fileAdded.map((a) => a.id)));

  // Per measure of the file its movement's name; null with one movement.
  #movements = $derived.by(() =>
    this.aligned ? movementNames(this.aligned.upload, this.aligned.file) : null,
  );
  // The measures of the file before the edits, by xml:id: the movement of each,
  // none with one movement, and what tells those with the same label apart.
  #names = $derived.by(() => {
    const upload = addXmlIds(this.#host.source()?.upload ?? "", "u-");
    const file = readMeasures(upload);
    const movements = movementNames(upload, file);
    return {
      movement: new Map(movements?.map((name, i) => [file[i].id, name])),
      shared: sharedLabels(file, movements),
    };
  });
  /** A file measure's label; where others carry it too, or in a `row` of a list
      of all, with its movement, and where that does not tell it apart with its
      place in the file before the edits; that place alone without a label. */
  #placedLabel = (id: string, label: string, row: boolean) => {
    const place = (this.aligned?.fileIds.indexOf(id) ?? 0) + 1;
    const { movement, shared } = this.#names;
    const other = label ? shared.get(id) : undefined;
    const more = [
      row ? movement.get(id) : other,
      other === null ? `no. ${place}` : "",
    ].filter(Boolean);
    return `${label || place}${more.length ? ` (${more.join(", ")})` : ""}`;
  };
  /** The same, for a divided or merged measure as measureName words it. */
  ownLabel = (id: string, label: string, row = false) => {
    const { changed } = this.fileEdits;
    if (!changed) return this.#placedLabel(id, label, row);
    return measureName(id, changed, (m) =>
      this.#placedLabel(
        m,
        this.aligned?.fileLabels[this.aligned.fileIds.indexOf(m)] ?? "",
        row,
      ),
    );
  };
  // The file's measures with the labels shown for them.
  #named = $derived(
    (this.aligned?.file ?? []).map((m) => ({
      ...m,
      label: this.ownLabel(m.id, m.label),
    })),
  );

  fileLabel = (slot: FileSlot): string => {
    const m = this.aligned?.file[slot.measure];
    if (!m) return "";
    const label = this.ownLabel(m.id, m.label);
    return m.span > 1 ? `${label}·${slot.part + 1}` : label;
  };

  /** Change the file measure edits; the fixed links stay on their measures. */
  editFile = (next: FileEdits) => {
    if (!this.aligned) return;
    this.pins = shiftPins(
      this.pins,
      this.aligned.fileIds,
      this.fileEdits,
      next,
    );
    this.fileEdits = next;
  };

  /** Take the file measures `list` (of the edited file) out of the file. */
  leaveOut = (list: number[]) => {
    const { file } = this.aligned!;
    const ids = list.map((i) => file[i].id);
    let next = this.fileEdits;
    for (const id of ids)
      next = this.addedIds.has(id)
        ? withoutAddedMeasure(next, id)
        : { ...next, removed: [...next.removed, id] };
    this.editFile(next);
  };

  /** The file measures that change with the measure `m`: it and those of the
      passages that repeat the same one. */
  #together = (m: number): number[] => {
    const { file, repeated } = this.aligned!;
    const root = (i: number) => repeated.get(i) ?? i;
    return file.flatMap((_, i) => (root(i) === root(m) ? [i] : []));
  };
  /** Take the choices with other edits of the file's measures; the fixed links
      stay on their measures. */
  #useMeasures = (next: MeasureChoices) => {
    this.editFile(next.fileEdits);
    this.passages = next.passages;
  };
  /** The choices naming file measures; the passages found automatically are kept
      as they are from here on. */
  #measureChoices = (): MeasureChoices => ({
    fileEdits: $state.snapshot(this.fileEdits),
    passages:
      $state.snapshot(this.passages) ??
      (this.aligned?.passages.length ? this.aligned.passages : undefined),
  });
  #undoEdits = (edits: MeasureEdit[]) =>
    this.#useMeasures(
      withoutEdits(
        this.#measureChoices(),
        edits,
        addXmlIds(this.#host.source()!.upload, "u-"),
      ),
    );

  // Whether the file measure the selected measure holds can be divided or
  // merged at all: one of the file's own that stands for one measure.
  #whole = (m: number): boolean => {
    const measure = this.aligned?.file[m];
    return !!measure && measure.span === 1 && !this.addedIds.has(measure.id);
  };
  canDivide = $derived(
    !!this.selectedMatch && this.#whole(this.selectedMatch.measure),
  );
  canMerge = $derived(
    this.canDivide && this.#whole(this.selectedMatch!.measure + 1),
  );

  /** The beats the file measure of the selected measure can be asked to be
      divided at, with the reason where it cannot. */
  divisions = (): { beat: number; refused: string | null }[] => {
    const { file, uploadChanged } = this.aligned!;
    const [own, ...others] = this.#together(this.selectedMatch!.measure).map(
      (i) => ({
        name: this.ownLabel(file[i].id, file[i].label),
        points: divisionPoints(uploadChanged, file[i].id),
      }),
    );
    return own.points.map(({ beat, refused }) => {
      for (const { name, points } of others) {
        if (refused) break;
        const there = points.find((p) => p.beat === beat);
        if (!there || there.refused)
          refused = `Encoding measure ${name}, which repeats it, cannot be split at beat ${beat}.`;
      }
      return { beat, refused };
    });
  };

  /** Divide the file measure of the selected measure at `beat`; its later part
      goes to the measure after it. */
  divide = (beat: number) => {
    const { aligned, selectedBox: box, selectedMatch } = this;
    if (!aligned || box === null || !selectedMatch) return;
    const { measure } = selectedMatch;
    const choices = this.#measureChoices();
    const edits: MeasureEdit[] = [];
    for (const i of this.#together(measure))
      edits.push({
        kind: "divide",
        id: aligned.file[i].id,
        beat,
        newId: dividedMeasureId([
          ...(choices.fileEdits.changed ?? []),
          ...edits,
        ]),
      });
    this.#useMeasures(withEdits(choices, edits));
    this.fix({ measure, part: 0 }, box);
    if (box + 1 < aligned.layout.length)
      this.fix({ measure: measure + 1, part: 0 }, box + 1);
  };

  /** Merge the file measure of the selected measure with the next one; a text
      when that is not possible. */
  merge = (): string | null => {
    const { aligned, selectedBox: box, selectedMatch } = this;
    if (!aligned || box === null || !selectedMatch) return null;
    const { file } = aligned;
    const { measure } = selectedMatch;
    const firsts = this.#together(measure);
    if (firsts.map((i) => i + 1).join() !== this.#together(measure + 1).join())
      return "The two measures cannot be merged: a written-out repeat starts or ends between them.";
    const edits = firsts.map((i): MeasureEdit => {
      return { kind: "merge", first: file[i].id, second: file[i + 1].id };
    });
    const choices = this.#measureChoices();
    const changed = choices.fileEdits.changed ?? [];
    // The two parts of a divided measure: the division is taken back.
    const last = changed.slice(-edits.length);
    if (
      last.length === edits.length &&
      edits.every((e) =>
        last.some(
          (d) =>
            d.kind === "divide" &&
            e.kind === "merge" &&
            d.id === e.first &&
            d.newId === e.second,
        ),
      )
    )
      this.#undoEdits(last);
    else {
      let mei = aligned.uploadChanged;
      for (const i of firsts) {
        const result = mergeMeasures(mei, file[i].id, file[i + 1].id);
        if ("refused" in result) return result.refused;
        mei = result.mei;
      }
      this.#useMeasures(withEdits(choices, edits));
    }
    this.fix({ measure, part: 0 }, box);
    return null;
  };

  /** The divisions and merges, those made together as one, worded. */
  #changedGroups = (): { edits: MeasureEdit[]; text: string }[] => {
    const changed = $state.snapshot(this.fileEdits.changed) ?? [];
    const { file, repeated } = this.aligned!;
    const groups = new Map<string, MeasureEdit[]>();
    for (const edit of changed) {
      const id = edit.kind === "divide" ? edit.id : edit.first;
      const at = file.findIndex((m) => m.id === id);
      const root = at < 0 ? id : (repeated.get(at) ?? at);
      const key = `${edit.kind} ${edit.kind === "divide" ? edit.beat : ""} ${root}`;
      groups.set(key, [...(groups.get(key) ?? []), edit]);
    }
    const name = (id: string) => this.ownLabel(id, "");
    return [...groups.values()].map((edits) => {
      const [edit] = edits;
      const names = [
        ...new Set(
          edits.map((e) => name(e.kind === "divide" ? e.id : e.first)),
        ),
      ];
      return {
        edits,
        text:
          edit.kind === "divide"
            ? `Encoding measure${names.length > 1 ? "s" : ""} ${names.join(" and ")} split at beat ${edit.beat}`
            : `Encoding measures ${names.join(" and ")} merged`,
      };
    });
  };

  #index = $derived(new Map(this.aligned?.file.map((m, i) => [m.id, i])));
  /** A passage's two times as ranges of file measures. */
  #passageText = ({ first, second }: Passage): string => {
    const range = (ids: string[]) => {
      const at = ids.flatMap((id) => this.#index.get(id) ?? []);
      return [at[0], at[at.length - 1]]
        .map((i) => this.aligned!.file[i])
        .map((m) => this.ownLabel(m.id, m.label))
        .join("–");
    };
    return `Encoding measures ${range(second)} repeat encoding measures ${range(first)}`;
  };
  /** The layout measures that hold a passage's first time. */
  #boxesOf = ({ first }: Passage): number[] => {
    const { matches } = this.aligned!.alignment;
    const { repeated } = this.aligned!;
    const at = new Set(
      first.flatMap((id) => {
        const i = this.#index.get(id);
        return i === undefined ? [] : [repeated.get(i) ?? i];
      }),
    );
    return matches.flatMap((s, i) => (s && at.has(s.measure) ? [i] : []));
  };

  // The passages assigned, each with the file measures that differ from the
  // first time's, and those found but not assigned.
  passageList = $derived.by(() => {
    const { aligned } = this;
    if (!aligned) return [];
    const { file, upload } = aligned;
    const text = (i: number) => upload.slice(file[i].start, file[i].end);
    return aligned.passages.map((passage, k) => {
      const differing: Record<Difference, number[]> = {
        notes: [],
        lyrics: [],
        marks: [],
      };
      passage.second.forEach((id, j) => {
        const [a, b] = [passage.first[j], id].map((m) => this.#index.get(m));
        if (a === undefined || b === undefined) return;
        const difference = differenceOf(text(a), text(b));
        if (difference) differing[difference].push(b);
      });
      return {
        key: passage.second.join(" "),
        text: this.#passageText(passage),
        measures: this.#boxesOf(passage),
        differences: (["notes", "lyrics", "marks"] as const).flatMap((kind) =>
          differing[kind].length
            ? [`other ${kind} in ${labelRanges(this.#named, differing[kind])}`]
            : [],
        ),
        undo: () =>
          (this.passages = aligned.passages.filter((_, j) => j !== k)),
      };
    });
  });
  foundPassages = $derived(
    (this.aligned?.foundPassages ?? []).map((passage) => ({
      key: passage.second.join(" "),
      text: this.#passageText(passage),
      measures: this.#boxesOf(passage),
      assign: () => this.#assign(passage),
    })),
  );
  #assign = (passage: Passage) => {
    const second = new Set(passage.second.map((id) => this.#index.get(id)));
    this.pins = this.pins.filter((p) => !p.slot || !second.has(p.slot.measure));
    this.passages = [...(this.aligned?.passages ?? []), passage];
  };

  /** The passage that puts the file measures `from` to `to` where the
      selected measure and those after it hold theirs; a text when that is not
      possible. */
  repeatFrom = (from: number, to: number): Passage | string => {
    const { aligned, selectedMatch } = this;
    if (!aligned || !selectedMatch) return "";
    const { file, repeated } = aligned;
    const start = selectedMatch.measure;
    if (to < from) return "The last encoding measure stands before the first.";
    if (start + to - from >= from)
      return "The passage is longer than the stretch it repeats.";
    const range = (a: number) =>
      file.slice(a, a + to - from + 1).map((m) => m.id);
    for (let k = from; k <= to; k++)
      if (repeated.has(k))
        return "Some of these encoding measures repeat others.";
    return { first: range(start), second: range(from) };
  };
  /** Assign the passage repeatFrom gives. */
  assignFrom = (from: number, to: number) => {
    const passage = this.repeatFrom(from, to);
    if (typeof passage !== "string") this.#assign(passage);
  };

  // How the file is divided and numbered, beside the pages; shown only.
  comparison = $derived.by(() => {
    const { aligned } = this;
    if (!aligned) return null;
    const { file, layout, upload, repeated } = aligned;
    const read = scoreSegments(upload);
    const parts = read.ok ? read.segments : [];
    const movements = new Set(parts.map((s) => s.mdiv)).size;
    const count = (n: number, word: string) =>
      `${n} ${word}${n === 1 ? "" : "s"}`;
    return {
      file: [
        ...(movements > 1 ? [count(movements, "movement")] : []),
        ...(parts.length > movements ? [count(parts.length, "section")] : []),
        count(file.length, "measure"),
      ].join(", "),
      pages: count(layout.length, "measure"),
      title: parts
        .map((s, i) => `${s.label || `Part ${i + 1}`}: ${s.measures}`)
        .join(" · "),
      // Past a passage taken out, every number differs.
      numbers: repeated.size ? "" : numberingText(aligned, this.#movements),
    };
  });

  // The changes to the file's measures, each with its undo.
  fileChanges = $derived.by(() => {
    const aligned = this.aligned;
    if (!aligned) return [];
    const { file, fileAdded, fileRemoved } = aligned;
    // Neighbouring measures removed are one change.
    const removedRuns: (typeof fileRemoved)[] = [];
    const order = changedFileIds(aligned.fileIds, this.fileEdits.changed);
    let before = -2;
    for (const r of fileRemoved) {
      const at = order.indexOf(r.id);
      if (at === before + 1) removedRuns.at(-1)!.push(r);
      else removedRuns.push([r]);
      before = at;
    }
    return [
      ...this.#changedGroups().map(({ edits, text }) => ({
        key: JSON.stringify(edits[0]),
        undoName:
          edits[0].kind === "divide"
            ? "Take back this split"
            : "Take back this merge",
        icon: "undo" as const,
        text,
        undo: () => this.#undoEdits(edits),
      })),
      ...fileAdded.map((a) => {
        const k = file.findIndex((m) => m.id === a.id);
        const before = file
          .slice(0, k)
          .reverse()
          .find((m) => !this.addedIds.has(m.id));
        return {
          key: a.id,
          undoName: "Remove this empty measure",
          icon: "close" as const,
          text: before
            ? `Empty measure added after encoding measure ${this.ownLabel(before.id, before.label)}`
            : "Empty measure added at the start",
          undo: () => this.editFile(withoutAddedMeasure(this.fileEdits, a.id)),
        };
      }),
      ...removedRuns.map((run) => {
        const [a, b] = [run[0], run[run.length - 1]].map((r) =>
          this.ownLabel(r.id, r.label),
        );
        const ids = new Set(run.map((r) => r.id));
        return {
          key: run[0].id,
          undoName: "Put back into the encoding",
          icon: "undo" as const,
          text:
            run.length === 1
              ? `Encoding measure ${a} removed`
              : `Encoding measures ${a}–${b} removed`,
          undo: () =>
            this.editFile({
              ...this.fileEdits,
              removed: this.fileEdits.removed.filter((id) => !ids.has(id)),
            }),
        };
      }),
    ];
  });

  problems = $derived(
    this.aligned ? alignmentProblems(this.aligned, this.held, this.#named) : [],
  );

  // The fixed layout measures, and whether the selected one is fixed and
  // whether one before it is not.
  fixedBoxes = $derived(this.pins.map((pin) => pin.box));
  selectedFixed = $derived(
    this.selectedBox !== null && this.fixedBoxes.includes(this.selectedBox),
  );
  looseBefore = $derived(
    this.fixedBoxes.filter((box) => box < (this.selectedBox ?? 0)).length <
      (this.selectedBox ?? 0),
  );

  /**
   * Add an empty file measure before or after the one the selected measure
   * holds, fixed to the layout measure at that place.
   */
  addMeasure = (side: "before" | "after") => {
    const { aligned, selectedBox, selectedMatch } = this;
    if (!aligned || selectedBox === null || !selectedMatch) return;
    this.editFile(
      addFileMeasure(
        this.fileEdits,
        aligned.file.map((f) => f.id),
        selectedMatch.measure,
        side,
      ),
    );
    // A multi-measure rest takes one layout measure per part.
    const { measure, part } = selectedMatch;
    const before = side === "before";
    const box = selectedBox - part + (before ? 0 : aligned.file[measure].span);
    if (box < aligned.layout.length)
      this.fix({ measure: before ? measure : measure + 1, part: 0 }, box);
  };

  /** Fix the measure `box`, the selected one by default, to `slot`, dropping
      the fixed links out of order with it. */
  fix = (slot: FileSlot | null, box = this.selectedBox) => {
    if (box === null) return;
    // A file measure chosen for a place of its own repeats none.
    if (slot && this.aligned?.repeated.has(slot.measure)) {
      const { id } = this.aligned.file[slot.measure];
      this.passages = this.aligned.passages.filter(
        (passage) => !passage.second.includes(id),
      );
    }
    this.pins = pinTo(this.pins, box, slot);
  };

  /** Fix the selected measure, or with `before` it and every measure before
      it, to the file measures they hold: later changes do not move them. */
  fixPlaced = (before = false) => {
    const { aligned, selectedBox: box } = this;
    if (!aligned || box === null) return;
    const boxes = before ? Array.from({ length: box + 1 }, (_, i) => i) : [box];
    this.pins = pinPlaced(this.pins, aligned.alignment.matches, boxes);
  };

  /** Let the alignment place the selected measure again. */
  release = () => {
    this.pins = this.pins.filter((pin) => pin.box !== this.selectedBox);
  };

  /** Let the alignment place every measure again. */
  releaseAll = () => {
    this.pins = [];
  };
}
