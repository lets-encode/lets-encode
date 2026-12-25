// The score definition edited in the score as one unit: the setup, the
// movements with their changes, the encoding's staves, the score as the editing
// surface, the pages beside it, the way through them and the undo history, wired
// to each other and to the page that hosts them.

import type { UnitWork } from "../editor-units.ts";
import type { ProposedMeasure } from "../encoding-proposal.ts";
import type { StepsStart } from "../segment-steps.svelte.ts";
import type { UploadedEncoding } from "../segment-submission.ts";
import { ChangesView } from "./changes-view.svelte.ts";
import { DefinitionStarts } from "./definition-starts.svelte.ts";
import { EncodingStaves } from "./encoding-staves.svelte.ts";
import type { SetupInput } from "./host.ts";
import { ScoreSurface } from "./score-surface.svelte.ts";
import { ScoreWalk } from "./score-walk.svelte.ts";
import type { DefinitionValue } from "./segment-definitions.ts";
import { SetupEditor } from "./setup-editor.svelte.ts";
import { placeText } from "./setup-text.ts";
import { SetupHistory } from "./setup-history.svelte.ts";

/** The page, the score, or both side by side. */
export type Shown = "page" | "both" | "score";

export interface ScoreEditorHost {
  /** The score to define; null while it is not loaded. */
  data(): SetupInput | null;
  canEdit(): boolean;
  /** Whether the piece's staves are fixed (FacsimileTaskData.stavesFixed). */
  stavesFixed(): boolean;
  taskId(): string;
  runner: UnitWork;
  /** Run inside an effect after each edit: keeps a draft. */
  draft?(values: DefinitionValue[]): void;
  /** Close the docked sheet. */
  closeSheet(): void;
}

export class ScoreEditor {
  readonly setup: SetupEditor;
  readonly defs: DefinitionStarts;
  readonly #staves: EncodingStaves;
  readonly surface: ScoreSurface;
  readonly changes: ChangesView;
  readonly walk: ScoreWalk;
  readonly history: SetupHistory;

  /** Constructed during a component's initialisation. */
  constructor(host: ScoreEditorHost) {
    const canEdit = () => host.canEdit();
    const setup: SetupEditor = (this.setup = new SetupEditor({
      data: () => host.data(),
      canEdit,
      taskId: () => host.taskId(),
      draft: () => {
        if (host.draft && this.defs.movements.length)
          host.draft(this.defs.draftValues);
      },
      // Alone the score has a size of its own.
      measure: () => this.#beside(this.changes.at?.at),
      opening: () => this.#beside(this.changes.opening),
      level: () => this.#beside(this.changes.level),
      touch: () => this.changes.pages.coarse,
      narrow: () => !this.names,
      music: () => this.surface.mei,
      restaffed: (from) => this.defs.restaff(from),
    }));
    const { model, staffList } = setup;
    this.defs = new DefinitionStarts(model, {
      pages: () => this.changes.pages.model.pages,
    });
    this.#staves = new EncodingStaves(model, this.defs, staffList, {
      data: () => host.data(),
    });
    this.surface = new ScoreSurface(setup, () => this.defs, {
      headXml: () => host.data()?.model.headXml ?? null,
      canEdit,
      stavesFixed: () => host.stavesFixed(),
      columnAt: (measure, def) => this.#staves.columnAt(measure, def),
      selectedMeasure: () => this.changes.selected?.measure ?? null,
      pageMeasures: () => this.changes.measures,
      names: () => this.names,
    });
    this.walk = new ScoreWalk({
      model: () => host.data()?.model ?? null,
      defs: () => this.defs,
      changes: () => this.changes,
      surface: () => this.surface,
      // Undo changes nothing of another movement.
      opened: () => this.history.reset(),
      showPages: () => (this.#scoreAlone = false),
      closeSheet: () => {
        this.#scoreAlone = false;
        host.closeSheet();
      },
    });
    this.changes = new ChangesView(
      {
        movement: () => this.walk.movement,
        canEdit,
        runner: host.runner,
        taskId: () => host.taskId(),
        hidden: () => this.shown === "score",
      },
      () => this.defs,
      () => setup,
    );
    this.history = new SetupHistory({
      canEdit,
      state: () => this.defs.snapshot(),
      leave: () => this.surface.close(),
      restore: (state) => setup.restore(() => this.defs.restore(state)),
      busy: () => staffList.reorder.dragging !== null || this.surface.dragging,
      show: (edit) => void this.walk.showEdit(edit),
    });
  }

  #beside = <T>(value: T | null | undefined): T | null =>
    this.shown === "score" ? null : (value ?? null);

  // The score alone was asked for.
  #scoreAlone = $state(false);
  /** What is shown side by side. A narrow tool column shows the page alone until
      a measure is selected, or the score alone where that was asked for. */
  shown = $derived.by((): Shown => {
    if (!this.changes.pages.view.narrow) return "both";
    if (this.#scoreAlone) return "score";
    return this.changes.selected ? "both" : "page";
  });
  /** Whether the names of the staves stand before them: beside the page a narrow
      tool column has room for the numbers only. */
  names = $derived.by(
    () => !this.changes.pages.view.narrow || this.shown === "score",
  );
  show = (what: Shown) => {
    this.#scoreAlone = what === "score";
    const { selected, at, pages } = this.changes;
    if (what === "page") pages.ed.select(0, null);
    else if (what === "both" && !selected && at) void this.walk.select(at);
  };

  /** What a change request names for what is open in the score: the page and the
      measure it stands at, and the staff; null for nothing open. Its measure is
      then the one shown. */
  requested(): { page: number; label: string; staff: string } | null {
    const { choice, opening, selectedMeasure } = this.surface;
    if (!choice) return null;
    const measure = "measure" in choice ? choice.measure : opening;
    const place = this.defs.placeAt(measure);
    if (!place) return null;
    if (measure !== selectedMeasure) void this.walk.select(place);
    return {
      page: place.at.page + 1,
      label: place.label,
      staff: placeText(choice, this.setup.model),
    };
  }

  /** The encoding's staves; null in a piece without an uploaded encoding. */
  encoding = $derived.by(() =>
    this.defs.movement !== null ? this.#staves : null,
  );

  /** Take a loaded score, with what the encoding or the transcription has
      (DefinitionStarts.load), and open the movement `steps` leads to. */
  load(
    d: SetupInput,
    from: {
      transcription?: ProposedMeasure[] | null;
      encoding?: UploadedEncoding | null;
      fresh: boolean;
    },
    steps: () => Omit<StepsStart, "steps">,
  ) {
    // A name being typed is entered into the staves it was typed for.
    this.surface.close();
    this.changes.load(d);
    this.defs.load(
      d,
      from.transcription ?? null,
      from.encoding ?? null,
      from.fresh,
    );
    this.history.reset();
    this.walk.load(steps());
  }

  /** The keys of the score and the pages, but those of the score's own signs. */
  keydown = (e: KeyboardEvent) => {
    if (this.history.keydown(e)) return;
    this.changes.pages.keydown(e);
  };
}
