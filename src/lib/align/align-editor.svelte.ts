// The encoding alignment as it is edited: the fixed links, the staves
// chosen and the file measure edits, the alignment computed from them, the
// measure selected on the score, and the changes to the file's measures.

import {
  addFileMeasure,
  boxChangesOf,
  fileEditsOf,
  labelRanges,
  passagesOf,
  pinPlaced,
  pinsOf,
  pinTo,
  scoreStavesOf,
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
  differenceOf,
  type Difference,
  type Passage,
} from "../encoding-passages.ts";
import { scoreSegments } from "../mei-segments.ts";
import {
  boxPages,
  movedPins,
  numberedPages,
  type BoxChanges,
} from "./boxes.ts";
import { parseFacsimileMei, type PageModel } from "../mei-facsimile.ts";
import { alignmentProblems } from "./problems.ts";

/** What is aligned: the campaign's score and the uploaded file. */
export type AlignSource = Pick<
  EncodingInput,
  "current" | "corrected" | "upload" | "preparation" | "division"
>;

/** The choices of an alignment, as its record and its draft keep them. */
export type AlignEdits = Pick<
  EncodingInput,
  "pins" | "scoreStaves" | "fileEdits" | "passages" | "pages"
>;

export interface AlignEditorHost {
  /** The scores to align; null while they are not loaded. */
  source(): AlignSource | null;
  canEdit(): boolean;
}

export class AlignEditor {
  // The fixed links, the score staves and the file measure edits chosen.
  pins = $state<Pin[]>([]);
  scoreStaves = $state<(number | null)[] | undefined>();
  fileEdits = $state<FileEdits>({ removed: [], added: [] });
  // The passages written out again, once chosen by hand; undefined: found
  // automatically (findPassages).
  passages = $state<Passage[] | undefined>();
  // The pages with corrected boxes; undefined: the campaign's. And the boxes
  // the loaded record says were corrected.
  pages = $state.raw<PageModel[] | undefined>();
  #recorded = $state.raw<BoxChanges>({ changed: [], removed: [] });
  // The panel's step chosen: 1 the staves, 2 the measures; null before any.
  stepChoice = $state<1 | 2 | null>(null);
  // The measure selected on the score: a layout measure label and, where
  // the viewer knows it, its position among the layout measures.
  selectedMeasure = $state<string | null>(null);
  selectedAt = $state<number | null>(null);
  #host: AlignEditorHost;

  constructor(host: AlignEditorHost) {
    this.#host = host;
  }

  /** Take the choices of an alignment record (`alignment.json`) and the
      pages of the score saved with it. */
  load(record: string | null, saved?: PageModel[]) {
    const own = this.#campaignPages();
    const pages = saved && boxPages(saved);
    this.pages =
      pages && own && JSON.stringify(pages) !== JSON.stringify(own)
        ? pages
        : undefined;
    this.#recorded = boxChangesOf(record);
    this.pins = pinsOf(record);
    this.scoreStaves = scoreStavesOf(record);
    this.fileEdits = fileEditsOf(record);
    const { passages, chosen } = passagesOf(record);
    this.passages = chosen ? passages : undefined;
    this.stepChoice = null;
  }

  /** The choices as plain values. */
  edits(): AlignEdits {
    return {
      pins: $state.snapshot(this.pins),
      scoreStaves: $state.snapshot(this.scoreStaves),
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

  // The file staves used, and whether the automatic map uses every file
  // staff in order: then, without staves chosen, the panel opens on the
  // measures.
  usedStaves = $derived(
    this.aligned?.scoreStaves.filter((s) => s !== null) ?? [],
  );
  step = $derived(
    this.stepChoice ??
      (this.scoreStaves === undefined &&
      this.aligned &&
      this.usedStaves.length === this.aligned.fileStaves.length &&
      this.usedStaves.every((s, i) => s === i + 1)
        ? 2
        : 1),
  );
  // The automatic score staves, for marking the reviewer's changed rows.
  automatic = $derived.by(() =>
    !this.#host.canEdit() &&
    this.step === 1 &&
    this.input &&
    this.scoreStaves !== undefined
      ? alignEncoding({ ...this.input, scoreStaves: undefined }).scoreStaves
      : null,
  );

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

  // The labels several of the file's measures carry.
  #sharedLabels = $derived.by(() => {
    const seen = new Set<string>();
    const shared = new Set<string>();
    for (const { label } of this.aligned?.file ?? [])
      if (seen.has(label)) shared.add(label);
      else seen.add(label);
    return shared;
  });
  /** A file measure's label, with its place in the file before the edits
      where others carry the label too; that place alone without a label. */
  ownLabel = (id: string, label: string) => {
    const place = (this.aligned?.fileIds.indexOf(id) ?? 0) + 1;
    if (!label) return String(place);
    return this.#sharedLabels.has(label) ? `${label} (no. ${place})` : label;
  };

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
        : { removed: [...next.removed, id], added: next.added };
    this.editFile(next);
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
    return `File measures ${range(second)} repeat file measures ${range(first)}`;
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
    const named = file.map((m) => ({
      ...m,
      label: this.ownLabel(m.id, m.label),
    }));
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
            ? [`other ${kind} in ${labelRanges(named, differing[kind])}`]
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
    if (to < from) return "The last file measure stands before the first.";
    if (start + to - from >= from)
      return "The passage is longer than the stretch it repeats.";
    const range = (a: number) =>
      file.slice(a, a + to - from + 1).map((m) => m.id);
    for (let k = from; k <= to; k++)
      if (repeated.has(k)) return "Some of these file measures repeat others.";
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
    const numbered = aligned.alignment.matches.flatMap((slot, i) =>
      slot?.part === 0 &&
      file[slot.measure].label &&
      layout[i].label !== file[slot.measure].label
        ? [i]
        : [],
    );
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
      numbers:
        numbered.length && !repeated.size
          ? `Numbered differently: ${labelRanges(layout, numbered)}`
          : "",
    };
  });

  // The changes to the file's measures, each with its undo.
  fileChanges = $derived.by(() => {
    const aligned = this.aligned;
    if (!aligned) return [];
    const { file, fileAdded, fileRemoved } = aligned;
    // Neighbouring measures removed are one change.
    const removedRuns: (typeof fileRemoved)[] = [];
    let before = -2;
    for (const r of fileRemoved) {
      const at = aligned.fileIds.indexOf(r.id);
      if (at === before + 1) removedRuns.at(-1)!.push(r);
      else removedRuns.push([r]);
      before = at;
    }
    return [
      ...fileAdded.map((a) => {
        const k = file.findIndex((m) => m.id === a.id);
        const before = file
          .slice(0, k)
          .reverse()
          .find((m) => !this.addedIds.has(m.id));
        return {
          key: a.id,
          added: true,
          text: before
            ? `Empty measure added after file measure ${this.ownLabel(before.id, before.label)}`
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
          added: false,
          text:
            run.length === 1
              ? `File measure ${a} removed`
              : `File measures ${a}–${b} removed`,
          undo: () =>
            this.editFile({
              removed: this.fileEdits.removed.filter((id) => !ids.has(id)),
              added: this.fileEdits.added,
            }),
        };
      }),
    ];
  });

  problems = $derived(
    this.aligned ? alignmentProblems(this.aligned, this.held) : [],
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
