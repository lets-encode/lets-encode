// The steps of a setup task that covers a piece segment by segment: which
// segment is open and which have been opened. A submission or an approval
// waits until every step was opened. The state is kept in the browser for the
// claim or submission it belongs to, so a reload goes on where it was.

import { readLocalJson, writeLocal } from "./local-store.ts";

export interface SegmentStep {
  /** The segment's xml:id. */
  id: string;
  /** Its name. */
  label: string;
}

/** What the browser keeps per task and person. */
interface Kept {
  /** The claim or submission the steps were opened in. */
  stamp: string;
  opened: string[];
  open: string;
}

export interface StepsStart {
  steps: SegmentStep[];
  /** Where the browser keeps the state; null when the viewer neither edits
      nor reviews the task. */
  key: string | null;
  /** The claim or submission the state belongs to. */
  stamp: string;
  /** The steps a change request names. When there are any and nothing is kept
      for `stamp`, the others count as opened and the first of these opens. */
  noted?: string[];
}

export class SegmentSteps {
  steps = $state.raw<SegmentStep[]>([]);
  /** The open step's index. */
  open = $state(0);
  #opened = $state.raw<string[]>([]);
  #key: string | null = null;
  #stamp = "";

  /** Take a loaded task's steps, with what the browser keeps of them. */
  load({ steps, key, stamp, noted = [] }: StepsStart) {
    this.steps = steps;
    this.#key = key;
    this.#stamp = stamp;
    const kept = key === null ? null : (readLocalJson(key) as Kept | null);
    const known = kept?.stamp === stamp ? kept : null;
    this.#opened =
      known?.opened ??
      (noted.length
        ? steps.map((s) => s.id).filter((id) => !noted.includes(id))
        : []);
    this.go(
      Math.max(
        0,
        steps.findIndex((s) =>
          known ? s.id === known.open : noted.includes(s.id),
        ),
      ),
    );
  }

  current = $derived(this.steps[this.open] ?? null);

  opened = (id: string) => this.#opened.includes(id);

  go(i: number) {
    const step = this.steps[i];
    if (!step) return;
    this.open = i;
    if (!this.opened(step.id)) this.#opened = [...this.#opened, step.id];
    if (this.#key !== null)
      writeLocal(
        this.#key,
        JSON.stringify({
          stamp: this.#stamp,
          opened: this.#opened,
          open: step.id,
        } satisfies Kept),
      );
  }

  /** The index of the next step not opened yet, after the open one and then
      from the first; null when every step was opened. */
  next = $derived.by(() => {
    const n = this.steps.length;
    for (let k = 1; k < n; k++) {
      const i = (this.open + k) % n;
      if (!this.opened(this.steps[i].id)) return i;
    }
    return null;
  });

  /** How many steps were opened. */
  count = $derived(this.steps.filter((s) => this.opened(s.id)).length);
}
