// The way through the score definition task: the piece's segments as steps
// (SegmentSteps), each with its parts, the staves and groups of the movement it
// opens and its pages in the part "Changes"; the open segment and part, and
// what comes next until every part and page was shown.

import { tick, untrack } from "svelte";
import type {
  SetupPart,
  SetupPartState,
} from "../components/setup/SetupSteps.svelte";
import type { ParsedFacsimile } from "../mei-facsimile.ts";
import { SegmentSteps, type StepsStart } from "../segment-steps.svelte.ts";
import {
  segmentAt,
  segmentScopes,
  type SegmentScope,
} from "../zones/segments.ts";
import type { ChangesView } from "./changes-view.svelte.ts";
import type { DefinitionStarts } from "./definition-starts.svelte.ts";
import type { DefinitionPlace } from "./segment-definitions.ts";
import type { SetupEditor } from "./setup-editor.svelte.ts";
import type { EditedPlace } from "./setup-history.svelte.ts";
import { stavesNamed } from "./setup-text.ts";

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const pageName = (no: number) => `page ${no}`;
const pageNo = (part: string) => Number(part.replace("page ", ""));
const isPage = (part: string) => part.startsWith("page ");
/** The pages of a segment as the parts of its step. */
const pagesOf = (s: SegmentScope) =>
  Array.from({ length: s.pages[1] - s.pages[0] + 1 }, (_, i) =>
    pageName(s.pages[0] + i + 1),
  );

/** What comes next. */
export interface SetupStep {
  label: string;
  /** What it is called in a sentence, where the label is no name. */
  name?: string;
  go: () => void;
}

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
      const changes = host.changes();
      const shown = !host.model()
        ? []
        : !this.inChanges
          ? [this.part]
          : changes.pages.view.desk
            ? changes.shownPages.map((p) => pageName(p + 1))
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
    await this.#host.changes().showPage(no - 1);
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
    if (i === this.steps.open) return;
    this.steps.go(i);
    this.#showSegment();
  };

  /** What follows until every part and page of every segment was shown; null
      then. */
  next = $derived.by((): SetupStep | null => {
    if (this.#missing.length) {
      const { lastPage } = this.#host.changes();
      const pages = this.#missingPages;
      const no = pages.find((n) => n > lastPage + 1) ?? pages[0];
      if (this.inChanges && no !== undefined)
        return { label: pageName(no), go: () => void this.goPage(no) };
      const [first] = this.#missing;
      if (first === "staves" || first === "groups")
        return {
          label: first,
          name: `the ${first}`,
          go: () => this.goPart(first),
        };
      return {
        label: "changes",
        name: "the key and time changes",
        go: () => void this.goPage(pages[0]),
      };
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

  /** Show what an undo or redo changed: its part, at the staff or the
      measure. */
  showEdit = async (edit: EditedPlace) => {
    if (edit.part === "changes") {
      const place = this.#host.defs().placeAt(edit.measure);
      const selected = this.#host.changes().selected?.measure;
      if (place && selected !== edit.measure) await this.select(place);
      return;
    }
    if (this.part !== edit.part) this.goPart(edit.part);
    if (edit.part !== "staves") return;
    await tick();
    this.#host.editor().preview.pickedStaff = edit.staff;
  };

  /** The first segment of a movement with music on page `page` (from 1): of the
      open segment's movement if it is one, else of the first; undefined for
      none. */
  #openingOn(page: number): SegmentScope | undefined {
    const { opens } = this.#host.defs();
    const { scopes } = this;
    const openingOf = (i: number) =>
      scopes.findLast((s, k) => k <= i && opens(s.id));
    const found = scopes.flatMap((s, i) =>
      s.pages[0] < page && page <= s.pages[1] + 1 ? [openingOf(i)] : [],
    );
    const own = openingOf(scopes.indexOf(this.segment!));
    return found.includes(own) ? own : found[0];
  }

  /** The segment a comment is about: the one that sets the staves its text names
      (showStaves), else that of its measure or page; null for none. */
  segmentFor = (c: {
    page: string;
    measure_start: string;
    body: string;
  }): SegmentScope | null => {
    const staves = !c.measure_start && stavesNamed(c.body);
    return (
      (staves && this.#openingOn(Number(c.page))) ||
      segmentAt(this.scopes, this.#host.model()?.pages ?? [], c)
    );
  };

  /** Show a staff or a group's staves (from 1), which a request on page `page`
      (from 1) names, in the part that sets them. */
  showStaves = async ([start, end]: [number, number], page: number) => {
    const opening = this.#openingOn(page);
    if (!opening) return;
    this.openSegment(this.scopes.indexOf(opening));
    const { model, marking, preview } = this.#host.editor();
    const group =
      end > start &&
      model.groups.find((g) => g.start === start && g.end === end);
    this.goPart(group ? "groups" : "staves");
    await tick();
    if (group) marking.openGroup = group;
    else preview.pickedStaff = start - 1;
  };

  /** Why the submission is refused. A change just added is not named while it is
      selected and other steps are left. */
  problem = $derived.by(() => {
    const at = this.#host.changes().selected?.measure;
    return (
      this.#host
        .defs()
        .problems.find(
          (p) => !(this.next && p.part === "changes" && p.measure === at),
        ) ?? null
    );
  });
  /** The segments with something the submission is refused for, by their ids. */
  wrong = $derived.by(() => {
    const { problems } = this.#host.defs();
    return this.scopes
      .filter((s) =>
        problems.some((p) => p.measure >= s.from && p.measure < s.to),
      )
      .map(({ id }) => id);
  });

  /** Goes to what the submission is refused for; undefined while it is
      shown. */
  showProblem = $derived.by((): (() => void) | undefined => {
    const defs = this.#host.defs();
    const { problem } = this;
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

  /** What a segment holds, or what of it was not shown yet. */
  content = (id: string): string => {
    const i = this.steps.steps.findIndex((s) => s.id === id);
    if (this.steps.done(i)) return this.#host.defs().summary(id);
    return `${this.steps.missing(i)[0]} not seen yet`;
  };

  /** The parts of the open segment with their counts, whether they were shown
      and whether the submission is refused for one. */
  parts = $derived.by((): SetupPartState[] => {
    const { model } = this.#host.editor();
    const defs = this.#host.defs();
    const { segment } = this;
    const missing = this.#missing;
    const wrong = (part: SetupPart) =>
      !!segment &&
      defs.problems.some(
        (p) =>
          p.part === part &&
          p.measure >= segment.from &&
          p.measure < segment.to,
      );
    const opening = (part: "staves" | "groups", count: number) => ({
      part,
      count,
      shown: !missing.includes(part),
      wrong: wrong(part),
    });
    return [
      ...(this.opens
        ? [
            opening("staves", model.staves.length),
            opening("groups", model.groups.length),
          ]
        : []),
      {
        part: "changes",
        count: defs.changesIn(segment?.id ?? "").length,
        shown: !missing.some(isPage),
        wrong: wrong("changes"),
      },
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
