// The way through the score definition task: the piece's segments as steps
// (SegmentSteps), each with its parts, the staves and groups of the movement it
// opens and its pages in the part "Changes"; the open segment and part, and
// what comes next until every part and page was shown.

import { tick, untrack } from "svelte";
import type { SetupPart } from "../components/setup/SetupSteps.svelte";
import type { ParsedFacsimile } from "../mei-facsimile.ts";
import { SegmentSteps, type StepsStart } from "../segment-steps.svelte.ts";
import { segmentScopes, type SegmentScope } from "../zones/segments.ts";
import type { ChangesView } from "./changes-view.svelte.ts";
import type { DefinitionStarts } from "./definition-starts.svelte.ts";
import type { DefinitionPlace } from "./segment-definitions.ts";
import type { SetupEditor } from "./setup-editor.svelte.ts";

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const pageName = (no: number) => `page ${no}`;
const pageNo = (part: string) => Number(part.replace("page ", ""));
const isPage = (part: string) => part.startsWith("page ");
/** The pages of a segment as the parts of its step. */
const pagesOf = (s: SegmentScope) =>
  Array.from({ length: s.pages[1] - s.pages[0] + 1 }, (_, i) =>
    pageName(s.pages[0] + i + 1),
  );

export interface SetupWalkHost {
  /** The loaded score; null before. */
  model(): ParsedFacsimile | null;
  defs(): DefinitionStarts;
  changes(): ChangesView;
  editor(): SetupEditor;
  /** A segment that starts at `measure` was opened. */
  opened(measure: number): void;
  /** Close the docked sheet, so the page is in view. */
  closeSheet(): void;
}

export class SetupWalk {
  readonly steps = new SegmentSteps();
  part = $state<SetupPart>("staves");
  #host: SetupWalkHost;

  constructor(host: SetupWalkHost) {
    this.#host = host;
    // What was shown of the open segment; another one opened shows a part of
    // its own, also where that is the part open before.
    $effect(() => {
      void this.steps.current;
      const { view } = host.changes().pages;
      const shown = !host.model()
        ? []
        : !this.inChanges
          ? [this.part]
          : view.desk
            ? view.shownPages.map((p) => pageName(p + 1))
            : [];
      untrack(() => this.steps.show(shown));
    });
  }

  inChanges = $derived(this.part === "changes");

  /** The segments with their measures and pages. */
  scopes = $derived.by(() => {
    const model = this.#host.model();
    return model ? segmentScopes(this.#host.defs().segments, model.pages) : [];
  });
  /** The open one. */
  segment = $derived(
    this.scopes.find((s) => s.id === this.steps.current?.id) ?? null,
  );
  /** Whether the open segment is the first of its movement. */
  opens = $derived.by(
    () => !!this.segment && this.#host.defs().opens(this.segment.id),
  );

  /** Take the segments of the loaded score as steps, and open the one the
      browser keeps, else the first. */
  load(start: Omit<StepsStart, "steps">) {
    const defs = this.#host.defs();
    this.steps.load({
      ...start,
      steps: this.scopes.map((s) => ({
        id: s.id,
        label: s.label,
        parts: [
          ...(defs.opens(s.id) ? ["staves", "groups"] : []),
          ...pagesOf(s),
        ],
      })),
    });
    this.#showSegment();
  }

  #missing = $derived.by(() => this.steps.missing(this.steps.open));
  /** The pages of the open segment not shown yet, from 1. */
  #missingPages = $derived(this.#missing.filter(isPage).map(pageNo));

  goPart = (to: SetupPart) => {
    this.part = to;
    const editor = this.#host.editor();
    editor.anchorPage = null;
    if (to !== "changes") editor.goStep(to === "groups" ? 2 : 1);
    this.#host.changes().pages.ed.clear();
  };

  /** Turn to page `no` (from 1) of the open segment. */
  goPage = async (no: number) => {
    this.goPart("changes");
    await tick();
    this.#host.changes().pages.view.showPage(no - 1);
  };

  // The open segment from its start: the staves of the movement it opens until
  // they were shown, else its first page not shown yet.
  #showSegment() {
    const { segment } = this;
    if (!segment) return;
    this.#host.defs().openMovement(segment.from);
    this.#host.opened(segment.from);
    this.goPart(this.#missing.includes("staves") ? "staves" : "changes");
    void this.#host
      .changes()
      .openPage((this.#missingPages[0] ?? segment.pages[0] + 1) - 1);
  }
  openSegment = (i: number) => {
    this.steps.go(i);
    this.#showSegment();
  };

  /** What follows until every part and page of every segment was shown; null
      then. */
  next = $derived.by((): { label: string; go: () => void } | null => {
    if (this.#missing.length) {
      const { lastPage } = this.#host.changes();
      const pages = this.#missingPages;
      const no = pages.find((n) => n > lastPage + 1) ?? pages[0];
      if (this.inChanges && no !== undefined)
        return { label: pageName(no), go: () => void this.goPage(no) };
      const [first] = this.#missing;
      if (first === "staves" || first === "groups")
        return { label: first, go: () => this.goPart(first) };
      return { label: "changes", go: () => void this.goPage(pages[0]) };
    }
    const i = this.steps.next;
    return i === null
      ? null
      : {
          label: this.steps.steps[i].label,
          go: () => this.openSegment(i),
        };
  });

  /** Select a measure of the open segment in the part "Changes" and show it. */
  select = async (place: DefinitionPlace) => {
    if (!this.inChanges) this.goPart("changes");
    this.#host.closeSheet();
    await this.#host.changes().select(place);
  };

  /** Goes to what the submission is refused for; undefined while it is
      shown. */
  showProblem = $derived.by((): (() => void) | undefined => {
    const defs = this.#host.defs();
    const { problem } = defs;
    if (!problem) return undefined;
    const i = this.scopes.findIndex(
      (s) => problem.measure >= s.from && problem.measure < s.to,
    );
    const change =
      problem.part === "changes" ? defs.changeAt(problem.measure) : null;
    const selected = this.#host.changes().selected?.measure;
    if (
      i === this.steps.open &&
      this.part === problem.part &&
      (!change || selected === problem.measure)
    )
      return undefined;
    return () => {
      if (i !== this.steps.open) this.openSegment(i);
      if (change) void this.select(change);
      else this.goPart(problem.part);
    };
  });

  /** What a segment holds, or how many of its pages were shown. */
  content = (id: string): string => {
    const i = this.steps.steps.findIndex((s) => s.id === id);
    if (this.steps.done(i)) return this.#host.defs().summary(id);
    const pages = this.steps.steps[i]?.parts?.filter(isPage) ?? [];
    const left = this.steps.missing(i).filter(isPage);
    return `${pages.length - left.length} of ${count(pages.length, "page")}`;
  };

  /** The parts of the open segment with their counts. */
  parts = $derived.by((): { part: SetupPart; count: number }[] => {
    const { model } = this.#host.editor();
    const changes = this.#host.defs().changesIn(this.segment?.id ?? "").length;
    return [
      ...(this.opens
        ? [
            { part: "staves" as const, count: model.staves.length },
            { part: "groups" as const, count: model.groups.length },
          ]
        : []),
      { part: "changes", count: changes },
    ];
  });

  /** In the part "Changes", the page in view and the number of changes:
      "page 3 of 4 · 1 change"; '' in the others. */
  pageLine = $derived.by(() => {
    const { segment } = this;
    if (!this.inChanges || !segment) return "";
    const [a, b] = segment.pages;
    const n = this.#host.defs().changesIn(segment.id).length;
    return `page ${this.#host.changes().page - a + 1} of ${b - a + 1} · ${n ? count(n, "change") : "no changes"}`;
  });
}
