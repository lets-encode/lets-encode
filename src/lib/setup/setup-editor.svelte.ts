// The working copy of a score definition with its rendering and its staff list,
// wired to each other and to the editor that hosts them.

import type { SetupInput } from "./host.ts";
import { SetupModel } from "./setup-model.svelte.ts";
import { SetupPreview, type StaffLevel } from "./setup-preview.svelte.ts";
import { measureFrameOf } from "./source-frame.ts";
import { StaffListEditor } from "./staff-list.svelte.ts";

export interface SetupEditorHost {
  /** The score to set up; null while it is not loaded. */
  data(): SetupInput | null;
  canEdit(): boolean;
  taskId(): string;
  /** Run inside an effect after each change of the setup: saves a draft. */
  draft(): void;
  /** The measure shown on the page; null for none. */
  measure(): { page: number; zone: number } | null;
  /** The first measure of its movement, by which the sizes are computed. */
  opening(): { page: number; zone: number } | null;
  /** Where the staves of that measure stand on the page (SetupPreviewHost). */
  level(): StaffLevel | null;
  /** The row to render (scoreRowMei); null while a value is invalid. */
  music(): string | null;
  /** The staves are chosen by touch (SetupPreviewHost). */
  touch(): boolean;
  /** The rendering has half the width of a phone (SetupPreviewHost). */
  narrow(): boolean;
  /** The staves were moved, removed or added (StaffListEditor). */
  restaffed(from: (number | null)[]): void;
}

export class SetupEditor {
  /** The form's working copy of the score definition. */
  readonly model: SetupModel;
  readonly preview: SetupPreview;
  readonly staffList: StaffListEditor;
  #host: SetupEditorHost;

  constructor(host: SetupEditorHost) {
    this.#host = host;
    const model = (this.model = new SetupModel({
      canEdit: () => host.canEdit(),
      taskId: () => host.taskId(),
    }));
    const preview = (this.preview = new SetupPreview({
      data: () => host.data(),
      firstMeasure: () => this.firstMeasure,
      sizedBy: () => this.#frameAt(host.opening()),
      staves: () => ({
        count: model.staves.length,
        hidden: model.hiddenStaves,
      }),
      music: () => host.music(),
      level: () => host.level(),
      touch: () => host.touch(),
      narrow: () => host.narrow(),
    }));
    this.staffList = new StaffListEditor(model, (from) => host.restaffed(from));

    // The effects, in this order: the rendering's measuring, the draft, the
    // groups' one-instrument guess, the transpositions from the labels, the
    // rendering and its place in the sheet.
    $effect(() => preview.measureRendering());
    $effect(() => host.draft());
    $effect(() => model.followInstrumentGuess());
    $effect(() => model.fillLabelsOnce());
    $effect(() => preview.render());
    $effect(() => preview.settleSheet());
  }

  /** Run `restore`, which puts back an earlier state of the form. */
  restore = (restore: () => void) => {
    this.staffList.reorder.drop();
    restore();
  };

  #frameAt = (at: { page: number; zone: number } | null) => {
    const pages = this.#host.data()?.model.pages;
    return pages && at && pages[at.page]?.zones[at.zone]
      ? measureFrameOf(pages, at)
      : null;
  };
  /** The measure shown on the page with the staves of its system. */
  firstMeasure = $derived.by(() => this.#frameAt(this.#host.measure()));
}
