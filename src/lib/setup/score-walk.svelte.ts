// The way through the score definition edited in the score: the pages of the
// movement as the parts of one step (SegmentSteps); what comes next until every
// page was shown, and the way to a comment, to an undone edit and to what the
// submission is refused for.

import { untrack } from "svelte";
import { byKeyboard } from "../keep-focus.ts";
import type { ParsedFacsimile } from "../mei-facsimile.ts";
import { pagePart, partPage, SegmentSteps } from "../segment-steps.svelte.ts";
import { segmentScopes, type SegmentScope } from "../zones/segments.ts";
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

/** What is done about a problem with a button beside it. */
export interface ScoreFix {
  label: string;
  title?: string;
  go: () => void;
}

export interface ScoreWalkHost {
  /** The loaded score; null before. */
  model(): ParsedFacsimile | null;
  defs(): DefinitionStarts;
  changes(): ChangesView;
  surface(): ScoreSurface;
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
    // The pages of the movement that were shown.
    $effect(() => {
      void this.steps.current;
      const { pages, shownPages } = host.changes();
      const shown = host.model() && pages.view.desk ? shownPages : [];
      untrack(() => this.steps.show(shown.map(pagePart)));
    });
  }

  /** The movement with its measures and pages; null before a load. */
  movement = $derived.by((): SegmentScope | null => {
    const model = this.#host.model();
    const { movements, inForm } = this.#host.defs();
    if (!model || !movements.length) return null;
    const measures = model.pages.reduce((n, page) => n + page.zones.length, 0);
    const [scope] = segmentScopes(
      [
        {
          id: `mdiv-${inForm + 1}`,
          label: "",
          movement: "",
          from: movements[inForm].measure,
          to: movements[inForm + 1]?.measure ?? measures,
        },
      ],
      model.pages,
    );
    return scope;
  });

  /** Take the pages of the loaded movement; with `shown` all count as shown
      where the browser keeps nothing of them. */
  load({
    shown,
    ...start
  }: {
    key: string | null;
    stamp: string;
    shown: boolean;
  }) {
    const { movement } = this;
    if (!movement) return;
    const { id, label, pages } = movement;
    const [first, last] = pages;
    this.steps.load({
      ...start,
      noted: shown ? [id] : [],
      steps: [
        {
          id,
          label,
          parts: Array.from({ length: last - first + 1 }, (_, i) =>
            pagePart(first + i),
          ),
        },
      ],
    });
    void this.#show();
  }

  #missing = $derived.by(() => this.steps.missing(0).map(partPage));

  // The movement from its first page not shown yet; its first page opens at the
  // first measure, beside which the staves are compared.
  async #show() {
    const { movement } = this;
    if (!movement) return;
    this.#host.surface().close();
    const page = this.#missing[0] ?? movement.pages[0];
    const opening =
      page === movement.pages[0]
        ? this.#host.defs().placeAt(movement.from)
        : undefined;
    await this.#host.changes().openPage(page, opening);
  }

  /** Turn to a page (0-based) of the movement and show it whole. */
  goPage = async (page: number) => {
    const changes = this.#host.changes();
    this.#host.showPages();
    changes.pages.ed.clear();
    await changes.showPage(page);
  };

  /** What follows until every page of the movement was shown; null then. */
  next = $derived.by((): ScoreStep | null => {
    const missing = this.#missing;
    if (!missing.length) return null;
    const { page, lastPage, enlarged } = this.#host.changes();
    if (enlarged && missing.includes(page))
      return {
        label: `whole page ${page + 1}`,
        go: () => void this.goPage(page),
      };
    const next = missing.find((p) => p > lastPage) ?? missing[0];
    return { label: pagePart(next), go: () => void this.goPage(next) };
  });

  /** Select a measure and show it. */
  select = async (place: DefinitionPlace) => {
    this.#host.closeSheet();
    await this.#host.changes().select(place);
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

  /** Show the staves, the measure or the page a comment names. */
  showAnchorFor = async (c: {
    page: string;
    measure_start: string;
    body: string;
  }) => {
    this.#host.closeSheet();
    const staves = stavesNamed(c.body);
    if (staves) this.#host.surface().select(staves[0] - 1, staves[1] - 1);
    const { movement } = this;
    const opening = movement && this.#host.defs().placeAt(movement.from);
    if (staves && !c.measure_start && opening)
      await this.#host.changes().select(opening);
    else await this.#host.changes().showAnchorFor(c);
  };

  /** Why the submission is refused; null when it is not. */
  problem = $derived.by(() => this.#host.defs().problems[0] ?? null);
  /** The button beside it: `Show` goes to it, and opens the time signature that
      cannot be read; once a change that changes nothing is shown, `Remove` takes
      it away. Undefined where the choices are open. */
  solve = $derived.by((): ScoreFix | undefined => {
    const { problem } = this;
    const surface = this.#host.surface();
    const place = problem && this.#host.defs().placeAt(problem.measure);
    if (!place) return undefined;
    const { measure } = place;
    const shown = this.#host.changes().selected?.measure === measure;
    const { fix } = problem;
    if (typeof fix === "object") {
      const { choice } = surface;
      if (shown && choice?.kind === "time" && choice.measure === measure)
        return undefined;
      return {
        label: "Show",
        go: async () => {
          const keyboard = byKeyboard();
          await this.select(place);
          if (fix.time === "all")
            surface.openHeading("time", measure, keyboard);
          else surface.openSign("time", fix.time, measure, keyboard);
        },
      };
    }
    if (!shown) return { label: "Show", go: () => void this.select(place) };
    return fix === "remove"
      ? {
          label: "Remove",
          title: "Remove the change. Undo brings it back.",
          go: () => surface.removeChange(measure),
        }
      : undefined;
  });
  /** What the movement holds: "18 staves · 4 groups · 2 changes". */
  counts = $derived.by((): string => {
    const defs = this.#host.defs();
    const i = defs.inForm;
    if (!defs.movements[i]) return "";
    const { staves, groups } = defs.definitionOf(i);
    const changes = defs.changes.filter((c) => c.movement === i).length;
    return [
      count(staves.length, "staff", "staves"),
      groups.length ? count(groups.length, "group") : "",
      changes ? count(changes, "change") : "no changes",
    ]
      .filter(Boolean)
      .join(" · ");
  });
}
