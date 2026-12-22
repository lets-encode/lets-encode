// The steps of the correction of an OMR-prepared piece: the staff boxes, the
// grand-staff boxes, the measures and the instruments, of which a task has one
// or several (LAYOUT_TASK_STEPS). Each step edits one layer; a review is
// approved once every step was opened.

import { untrack } from "svelte";
import { STEP_LAYERS, STEP_NAMES, type Layer } from "./edit-pages.ts";

export type LayoutStep = 1 | 2 | 3 | 4;

/** Why the later steps are closed while the pages carry no boxes. */
export const UNBOXED =
  "The pages have no boxes yet. Detect the layout with Try again, or draw the staff boxes in step 1.";

/** The steps each task of an OMR-prepared piece has, by its locator. A layout
    task names the instruments only where the piece's preparation says so. */
export const LAYOUT_TASK_STEPS: Record<string, LayoutStep[]> = {
  "omr-layout": [1, 2, 3, 4],
  "measure-zones": [3],
  "staff-layout": [1, 2],
  "staff-naming": [4],
};

export interface LayoutStepsHost {
  /** The task's steps in order; empty for a task without any. */
  steps(): LayoutStep[];
}

export class LayoutSteps {
  // The step chosen; the task's first one before any choice.
  #chosen = $state<LayoutStep | null>(null);
  // The step in view when the viewer switched their review to editing.
  editFrom: LayoutStep | null = null;
  stepsSeen = $state<number[]>([]);
  #host: LayoutStepsHost;

  constructor(host: LayoutStepsHost) {
    this.#host = host;
    $effect(() => {
      const step = this.layoutStep;
      if (!this.steps.length) return;
      untrack(() => {
        if (!this.stepsSeen.includes(step))
          this.stepsSeen = [...this.stepsSeen, step];
      });
    });
  }

  steps = $derived.by(() => this.#host.steps());
  get layoutStep(): LayoutStep {
    const { steps } = this;
    return this.#chosen !== null && steps.includes(this.#chosen)
      ? this.#chosen
      : (steps[0] ?? 1);
  }
  set layoutStep(step: LayoutStep) {
    this.#chosen = step;
  }
  // The layer the pointer edits.
  // The instruments step edits no boxes and shows its own view of the staves.
  tool = $derived.by<Layer>(() =>
    this.steps.length
      ? (STEP_LAYERS[this.layoutStep - 1] ?? "staves")
      : "measures",
  );
  step4 = $derived.by(() => this.steps.length > 0 && this.layoutStep === 4);
  lastStep = $derived.by<LayoutStep>(() => this.steps.at(-1) ?? 1);
  // The step after the one in view; null at the last.
  nextStep = $derived.by<LayoutStep | null>(
    () => this.steps[this.steps.indexOf(this.layoutStep) + 1] ?? null,
  );
  // The steps not opened yet; the next of them after the one in view.
  stepsMissing = $derived.by(() =>
    this.steps.filter((n) => !this.stepsSeen.includes(n)),
  );
  nextMissing = $derived(
    this.stepsMissing.find((n) => n > this.layoutStep) ?? this.stepsMissing[0],
  );
  /** A step's number as shown: its place among the task's steps. */
  numberOf = (step: number) => this.steps.indexOf(step as LayoutStep) + 1;
  approveBlock = $derived(
    this.stepsMissing.length
      ? `Open ${this.stepsMissing.map((n) => `step ${this.numberOf(n)} (${STEP_NAMES[n - 1]})`).join(", ")} before approving.`
      : null,
  );
}
