// The steps of a setup task that covers a piece segment by segment: which
// segment is open, which have been opened and, where a step has parts (its
// pages, the score definition's staves and groups), which of them were shown. A
// submission or an approval waits until every step is done. The state is kept
// in the browser for the claim or submission it belongs to, so a reload goes on
// where it was.

import { readLocalJson, writeLocal } from "./local-store.ts";

export interface SegmentStep {
  /** The segment's xml:id. */
  id: string;
  /** Its name. */
  label: string;
  /** What has to be shown in it, in order; absent where opening it is enough. */
  parts?: string[];
}

/** A page (0-based) as a part of a step, and back. */
export const pagePart = (p: number) => `page ${p + 1}`;
export const partPage = (part: string) => Number(part.replace("page ", "")) - 1;

/** A part of a step as the browser keeps it. */
const partKey = (id: string, part: string) => `${id} ${part}`;

/** What the browser keeps per task and person. */
interface Kept {
  /** The claim or submission the steps were opened in. */
  stamp: string;
  /** The steps opened and the parts shown (partKey). */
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
      for `stamp`, the others count as opened, every part as shown, and the
      first of these opens. */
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
        ? steps.flatMap(({ id, parts = [] }) => [
            ...(noted.includes(id) ? [] : [id]),
            ...parts.map((part) => partKey(id, part)),
          ])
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

  /** The parts of step `i` not shown yet, in order. */
  missing = (i: number): string[] => {
    const { id, parts = [] } = this.steps[i] ?? { id: "" };
    return parts.filter((part) => !this.opened(partKey(id, part)));
  };
  /** Whether step `i` was opened and all its parts were shown. */
  done = (i: number): boolean =>
    this.opened(this.steps[i]?.id ?? "") && !this.missing(i).length;

  go(i: number) {
    const step = this.steps[i];
    if (!step) return;
    this.open = i;
    this.#mark([step.id]);
  }

  /** Parts of the open step were shown; others than its own are ignored. */
  show(parts: string[]) {
    const missing = this.missing(this.open).filter((p) => parts.includes(p));
    if (missing.length)
      this.#mark(missing.map((part) => partKey(this.current!.id, part)));
  }

  #mark(keys: string[]) {
    const added = keys.filter((key) => !this.opened(key));
    if (added.length) this.#opened = [...this.#opened, ...added];
    if (this.#key !== null && this.current)
      writeLocal(
        this.#key,
        JSON.stringify({
          stamp: this.#stamp,
          opened: this.#opened,
          open: this.current.id,
        } satisfies Kept),
      );
  }

  /** The index of the next step not done yet, after the open one and then
      from the first; null when every other step is done. */
  next = $derived.by(() => {
    const n = this.steps.length;
    for (let k = 1; k < n; k++) {
      const i = (this.open + k) % n;
      if (!this.done(i)) return i;
    }
    return null;
  });

  /** How many steps are done. */
  count = $derived(this.steps.filter((_, i) => this.done(i)).length);
}
