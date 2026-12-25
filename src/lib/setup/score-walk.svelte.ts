// The way through the score definition edited in the score: the movements as
// steps (SegmentSteps), each with its pages; what comes next until every page
// was shown, and the way to a comment, to an undone edit and to what the
// submission is refused for.

import { untrack } from "svelte";
import type { ParsedFacsimile } from "../mei-facsimile.ts";
import {
  pagePart,
  partPage,
  SegmentSteps,
  type StepsStart,
} from "../segment-steps.svelte.ts";
import {
  segmentAt,
  segmentScopes,
  type SegmentScope,
} from "../zones/segments.ts";
import type { ChangesView } from "./changes-view.svelte.ts";
import type { DefinitionStarts } from "./definition-starts.svelte.ts";
import type { ScoreSurface } from "./score-surface.svelte.ts";
import type { DefinitionPlace } from "./segment-definitions.ts";
import type { EditedPlace } from "./setup-history.svelte.ts";
import { stavesNamed } from "./setup-text.ts";

const count = (n: number, one: string, more = `${one}s`) =>
  `${n} ${n === 1 ? one : more}`;

/** What comes next. */
export interface ScoreStep {
  label: string;
  go: () => void;
}

export interface ScoreWalkHost {
  /** The loaded score; null before. */
  model(): ParsedFacsimile | null;
  defs(): DefinitionStarts;
  changes(): ChangesView;
  surface(): ScoreSurface;
  /** Another movement was opened. */
  opened(): void;
  /** Leave the view that shows the score alone. */
  showPages(): void;
  /** Close the docked sheet and leave that view, so the page and the score are in
      view. */
  closeSheet(): void;
}

export class ScoreWalk {
  readonly steps = new SegmentSteps();
  readonly #host: ScoreWalkHost;

  constructor(host: ScoreWalkHost) {
    this.#host = host;
    // The pages of the open movement that were shown.
    $effect(() => {
      void this.steps.current;
      const { pages, shownPages } = host.changes();
      const shown = host.model() && pages.view.desk ? shownPages : [];
      untrack(() => this.steps.show(shown.map(pagePart)));
    });
  }

  /** The movements with their measures and pages. */
  scopes = $derived.by((): SegmentScope[] => {
    const model = this.#host.model();
    const { movements, nameOf } = this.#host.defs();
    if (!model) return [];
    const measures = model.pages.reduce((n, page) => n + page.zones.length, 0);
    return segmentScopes(
      movements.map(({ measure }, i) => ({
        id: `mdiv-${i + 1}`,
        label: nameOf(i),
        movement: "",
        from: measure,
        to: movements[i + 1]?.measure ?? measures,
      })),
      model.pages,
    );
  });
  /** The open one. */
  movement = $derived(
    this.scopes.find((s) => s.id === this.steps.current?.id) ?? null,
  );

  /** Take the movements of the loaded score as steps, and open the one the
      browser keeps, else the first. */
  load(start: Omit<StepsStart, "steps">) {
    this.steps.load({
      ...start,
      steps: this.scopes.map(({ id, label, pages: [first, last] }) => ({
        id,
        label,
        parts: Array.from({ length: last - first + 1 }, (_, i) =>
          pagePart(first + i),
        ),
      })),
    });
    void this.#show();
  }

  #missing = $derived.by(() =>
    this.steps.missing(this.steps.open).map(partPage),
  );

  // The open movement at `place`, else from its first page not shown yet; its
  // first page opens at the first measure, beside which the staves are compared.
  async #show(place?: DefinitionPlace) {
    const { movement } = this;
    if (!movement) return;
    const defs = this.#host.defs();
    this.#host.surface().close();
    defs.openMovement(movement.from);
    this.#host.opened();
    const page = place?.at.page ?? this.#missing[0] ?? movement.pages[0];
    const opening =
      page === movement.pages[0] ? defs.placeAt(movement.from) : undefined;
    await this.#host.changes().openPage(page, place ?? opening);
  }
  open = async (i: number, place?: DefinitionPlace) => {
    if (i === this.steps.open || !this.steps.steps[i]) return;
    this.steps.go(i);
    await this.#show(place);
  };

  /** Turn to a page (0-based) of the open movement and show it whole. */
  goPage = async (page: number) => {
    const changes = this.#host.changes();
    this.#host.showPages();
    changes.pages.ed.clear();
    await changes.showPage(page);
  };

  /** What follows until every page of every movement was shown; null then. */
  next = $derived.by((): ScoreStep | null => {
    const missing = this.#missing;
    if (missing.length) {
      const { page, lastPage, enlarged } = this.#host.changes();
      if (enlarged && missing.includes(page))
        return {
          label: `whole page ${page + 1}`,
          go: () => void this.goPage(page),
        };
      const next = missing.find((p) => p > lastPage) ?? missing[0];
      return { label: pagePart(next), go: () => void this.goPage(next) };
    }
    const i = this.steps.next;
    return i === null
      ? null
      : {
          label: this.steps.steps[i].label,
          go: () => {
            this.#host.showPages();
            void this.open(i);
          },
        };
  });

  /** Select a measure and show it, in its movement. */
  select = async (place: DefinitionPlace) => {
    this.#host.closeSheet();
    const i = this.scopes.findIndex(
      (s) => place.measure >= s.from && place.measure < s.to,
    );
    if (i !== this.steps.open) await this.open(i, place);
    else await this.#host.changes().select(place);
  };

  /** Show what an undo or redo changed. */
  showEdit = async (edit: EditedPlace) => {
    if (edit.part === "changes") {
      const place = this.#host.defs().placeAt(edit.measure);
      const { selected } = this.#host.changes();
      if (place && selected?.measure !== edit.measure) await this.select(place);
    } else if (edit.part === "staves" && edit.staff !== null)
      this.#host.surface().select(edit.staff);
  };

  /** The movement a comment is about: with staves named, one with music on its
      page, the open one if it is; else that of its measure or page. */
  movementFor = (c: {
    page: string;
    measure_start: string;
    body: string;
  }): SegmentScope | null => {
    const page = Number(c.page) - 1;
    const on = (s: SegmentScope | null) =>
      !!s && s.pages[0] <= page && page <= s.pages[1];
    if (!c.measure_start && stavesNamed(c.body)) {
      if (on(this.movement)) return this.movement;
      const found = this.scopes.find(on);
      if (found) return found;
    }
    return segmentAt(this.scopes, this.#host.model()?.pages ?? [], c);
  };
  /** Show the staves, the measure or the page a comment names. */
  showAnchorFor = async (c: {
    page: string;
    measure_start: string;
    body: string;
  }) => {
    const movement = this.movementFor(c);
    this.#host.closeSheet();
    if (movement) await this.open(this.scopes.indexOf(movement));
    const staves = stavesNamed(c.body);
    if (staves) this.#host.surface().select(staves[0] - 1, staves[1] - 1);
    const opening = movement && this.#host.defs().placeAt(movement.from);
    if (staves && !c.measure_start && opening)
      await this.#host.changes().select(opening);
    else await this.#host.changes().showAnchorFor(c);
  };

  /** Why the submission is refused; null when it is not. */
  problem = $derived.by(() => this.#host.defs().problems[0] ?? null);
  /** Goes to it; undefined while it is shown. */
  showProblem = $derived.by((): (() => void) | undefined => {
    const { problem } = this;
    const place = problem && this.#host.defs().placeAt(problem.measure);
    if (!place || this.#host.changes().selected?.measure === place.measure)
      return undefined;
    return () => void this.select(place);
  });
  /** The movements the submission is refused for, by their ids. */
  wrong = $derived.by(() =>
    this.scopes
      .filter((s) =>
        this.#host
          .defs()
          .problems.some((p) => p.measure >= s.from && p.measure < s.to),
      )
      .map(({ id }) => id),
  );

  /** What a movement holds, or which page of it was not shown yet. */
  content = (id: string): string => {
    const i = this.steps.steps.findIndex((s) => s.id === id);
    return this.steps.done(i)
      ? this.#countsOf(i).filter(Boolean).join(" · ")
      : `${this.steps.missing(i)[0]} not seen yet`;
  };
  /** What the open movement holds: "18 staves · 4 groups · 2 changes". */
  counts = $derived.by(() =>
    this.#countsOf(this.steps.open).filter(Boolean).join(" · "),
  );
  #countsOf(i: number): string[] {
    const defs = this.#host.defs();
    if (!defs.movements[i]) return [];
    const { staves, groups } = defs.definitionOf(i);
    const changes = defs.changes.filter((c) => c.movement === i).length;
    return [
      count(staves.length, "staff", "staves"),
      groups.length ? count(groups.length, "group") : "",
      changes ? count(changes, "change") : "no changes",
    ];
  }
}
