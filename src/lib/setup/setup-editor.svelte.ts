// The score definition editor as one unit: its working copy of the score
// definition, the preview, the group marking and the staff list, wired to each
// other and to the page that hosts it.

import { GroupMarking } from "./group-marking.svelte.ts";
import type { SetupInput } from "./host.ts";
import { SetupModel } from "./setup-model.svelte.ts";
import { SetupPreview, type StaffLevel } from "./setup-preview.svelte.ts";
import type { ScoreDefModel } from "../mei-facsimile.ts";
import { firstMeasureOf, measureFrameOf } from "./source-frame.ts";
import { StaffListEditor } from "./staff-list.svelte.ts";

export interface SetupEditorHost {
  /** The score to set up; null while it is not loaded. */
  data(): SetupInput | null;
  canEdit(): boolean;
  taskId(): string;
  /** A click on a staff picks it for the host instead of marking a group. */
  picking(): boolean;
  pickStaff(i: number): void;
  /** Run inside an effect after each change of the setup: saves a draft. */
  draft?(): void;
  /** The measure the source side shows; absent or null for the source's first
      measure. */
  measure?(): { page: number; zone: number } | null;
  /** What the preview renders in the part "Changes": the definition in force at
      a measure, null while its values are invalid; undefined while the form's
      definition is shown. */
  changeDef?(): ScoreDefModel | null | undefined;
  /** In that part, where the staves of the measure stand on the page
      (SetupPreviewHost). */
  level?(): StaffLevel | null | undefined;
  /** A measure with its music to preview in place of the opening
      (SetupPreviewHost), in a piece with an uploaded encoding. */
  music?(): string | null | undefined;
  /** Whether the preview of the music scrolls (SetupPreviewHost). */
  tall?(): boolean;
  /** The staves were moved, removed or added (StaffListEditor). */
  restaffed?(from: (number | null)[]): void;
}

export class SetupEditor {
  /** The form's working copy of the score definition. */
  readonly model: SetupModel;
  /** The preview of the setup beside the source. */
  readonly preview: SetupPreview;
  readonly marking: GroupMarking;
  readonly staffList: StaffListEditor;
  // The setup's two steps: the staves with the key and time signature, then
  // the groups.
  step = $state<1 | 2>(1);
  // A page shown whole in place of the first measure's; null for the first
  // measure's page, framed on the measure.
  anchorPage = $state<number | null>(null);
  #host: SetupEditorHost;

  constructor(host: SetupEditorHost) {
    this.#host = host;
    const model = (this.model = new SetupModel({
      canEdit: () => host.canEdit(),
      taskId: () => host.taskId(),
    }));
    const preview = (this.preview = new SetupPreview({
      data: () => host.data(),
      definition: () => this.previewDef,
      firstMeasure: () => this.firstMeasure,
      anchorPage: () => this.anchorPage,
      markable: () => this.markable,
      music: () => host.music?.(),
      tall: () => host.tall?.() ?? false,
      level: () => host.level?.(),
    }));
    const marking = (this.marking = new GroupMarking(model, preview, {
      markable: () => this.markable,
      step: () => this.step,
      picking: () => host.picking(),
      pickStaff: (i) => host.pickStaff(i),
    }));
    this.staffList = new StaffListEditor(model, marking, (from) =>
      host.restaffed?.(from),
    );

    // The effects, in this order: the preview's measuring, the draft, the
    // groups' one-instrument guess, the transpositions from the labels, the
    // preview's render, its coloured staves and its staff numbers.
    $effect(() => preview.measureRendering());
    $effect(() => host.draft?.());
    $effect(() => model.followInstrumentGuess());
    $effect(() => model.fillLabelsOnce());
    $effect(() => preview.render());
    $effect(() => preview.lightStaves(marking.lit));
    $effect(() => preview.observeSheet());
  }

  // The source side of the work area: the page of the first measure, or of
  // the measure the host names, framed on the measure and the names in
  // front of its system, the measure outlined (source-frame.ts).
  firstMeasure = $derived.by(() => {
    const pages = this.#host.data()?.model.pages;
    const at = this.#host.measure?.();
    return pages && at && pages[at.page]?.zones[at.zone]
      ? measureFrameOf(pages, at, this.#host.music?.() !== undefined)
      : firstMeasureOf(pages);
  });
  // The definition the preview renders; null while its values are invalid.
  previewDef = $derived.by(() => {
    const change = this.#host.changeDef?.();
    if (change !== undefined) return change;
    return this.model.meterValid && this.model.groupsValid
      ? this.model.scoreDef
      : null;
  });
  shownPage = $derived.by(
    () => this.anchorPage ?? this.firstMeasure?.page ?? 0,
  );
  // Groups are marked in step 2, by the volunteer holding the task, while
  // the form's definition is shown.
  markable = $derived.by(
    () =>
      this.#host.canEdit() &&
      this.step === 2 &&
      this.model.staves.length > 1 &&
      this.#host.changeDef?.() === undefined,
  );

  goStep = (step: 1 | 2) => {
    this.step = step;
    this.marking.clearMark();
  };
}
