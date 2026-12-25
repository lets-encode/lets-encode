// The undo history of the score definition: one for the staves, the groups and
// the changes of key and time signature of the open segment. It follows the
// entered state: whatever changes at once is one step, a text field's typing up
// to the moment it is left or something else is pressed, a drag once it has
// ended. Undo and redo lead to what they change.

import { tick, untrack } from "svelte";
import { recorded } from "../box-editor-rules.ts";
import type { DefinitionState } from "./definition-starts.svelte.ts";

export interface SetupHistoryHost {
  canEdit(): boolean;
  /** What is entered. */
  state(): DefinitionState;
  /** Leave what is being edited, before a step is taken: what was entered there
      is a step of its own. */
  leave(): void;
  restore(state: DefinitionState): void;
  /** A staff is being dragged. */
  busy(): boolean;
  /** Show what an undo or redo changed. */
  show(edit: EditedPlace): void;
}

/** Where two states differ. */
export type EditedPlace =
  | { part: "staves"; staff: number | null }
  | { part: "groups" }
  | { part: "changes"; measure: number };

/** Where `to` differs from `from`: an edit of the staves may take groups and
    changes along. */
export function editedPlace(
  from: DefinitionState,
  to: DefinitionState,
): EditedPlace | null {
  const text = (value: unknown) => comparable(value ?? null);
  const staves = [from, to].map(({ form }) =>
    form.staves.map(({ value, custom }) => text([value, custom])),
  );
  const staff = staves[1].findIndex((staff, i) => staff !== staves[0][i]);
  if (staff >= 0) return { part: "staves", staff };
  if (
    staves[0].length !== staves[1].length ||
    from.form.keysig !== to.form.keysig ||
    text(from.form.time) !== text(to.form.time)
  )
    return { part: "staves", staff: null };
  const groups = ({ form }: DefinitionState) =>
    text(form.groups.map(({ value }) => value));
  if (groups(from) !== groups(to)) return { part: "groups" };
  const [before, after] = [from, to].map(({ changes }) => new Map(changes));
  const measure = [...before.keys(), ...after.keys()]
    .sort((a, b) => a - b)
    .find((m) => text(before.get(m)) !== text(after.get(m)));
  return measure === undefined ? null : { part: "changes", measure };
}

/** A value as text, whatever the order its properties were set in. */
export const comparable = (value: unknown): string =>
  JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );

const textField = (target: EventTarget | null) =>
  target instanceof HTMLInputElement && target.type === "text";

export class SetupHistory {
  #host: SetupHistoryHost;
  #steps = $state.raw<DefinitionState[]>([]);
  #at = $state(0);
  // The state of the current step as text; null before the first one.
  #current = $state.raw<string | null>(null);
  // Text was entered in the field that has the focus, or had it when it was
  // entered.
  #typing = $state(false);
  #field: EventTarget | null = null;

  /** Constructed during a component's initialisation. */
  constructor(host: SetupHistoryHost) {
    this.#host = host;
    $effect(() => {
      if (!host.canEdit() || host.busy()) return;
      void host.state().key;
      // With what follows from the edit, as the one-instrument guess.
      untrack(() => void tick().then(this.#record));
    });
    $effect(() => {
      const typed = (e: Event) => {
        if (!textField(e.target)) return;
        this.#field = e.target;
        this.#typing = true;
      };
      const left = (e: Event) => {
        if (!textField(e.target)) return;
        this.#typing = false;
        this.#record();
      };
      // A press on a touch screen can leave the focus in the field. It ends the
      // typing before it does anything itself, such as beginning a drag.
      const pressed = (e: Event) => {
        if (!this.#typing || e.target === this.#field) return;
        this.#typing = false;
        this.#record();
      };
      const on = { capture: true };
      document.addEventListener("pointerdown", pressed, on);
      document.addEventListener("click", pressed, on);
      document.addEventListener("input", typed, on);
      document.addEventListener("change", left, on);
      document.addEventListener("focusout", left, on);
      return () => {
        document.removeEventListener("pointerdown", pressed, on);
        document.removeEventListener("click", pressed, on);
        document.removeEventListener("input", typed, on);
        document.removeEventListener("change", left, on);
        document.removeEventListener("focusout", left, on);
      };
    });
  }

  canUndo = $derived.by(
    () =>
      this.#host.canEdit() &&
      (this.#at > 0 ||
        (this.#typing &&
          this.#current !== null &&
          this.#host.state().key !== this.#current)),
  );
  canRedo = $derived.by(
    () => this.#host.canEdit() && this.#at < this.#steps.length - 1,
  );

  /** Start again from the state as it is now, once it has settled. */
  reset() {
    this.#steps = [];
    this.#at = 0;
    this.#current = null;
    this.#typing = false;
    void tick().then(this.#record);
  }

  #record = () => {
    if (this.#typing || !this.#host.canEdit() || this.#host.busy()) return;
    const state = this.#host.state();
    if (state.key === this.#current) return;
    const next = recorded(this.#steps, this.#at, state);
    this.#current = state.key;
    this.#steps = next.history;
    this.#at = next.index;
  };

  undo = () => this.#go(-1);
  redo = () => this.#go(1);
  #go(dir: -1 | 1) {
    if (this.#host.busy()) return;
    this.#host.leave();
    this.#typing = false;
    this.#record();
    const from = this.#steps[this.#at];
    const to = this.#steps[this.#at + dir];
    if (!this.#host.canEdit() || !to) return;
    this.#at += dir;
    this.#current = to.key;
    this.#host.restore(to);
    const edit = editedPlace(from, to);
    if (edit) this.#host.show(edit);
  }

  /** Undo and redo by their keys; whether `e` was one of them. A text field in
      which something was typed keeps them for its own text. */
  keydown(e: KeyboardEvent): boolean {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || !/^[zy]$/i.test(e.key))
      return false;
    const target = e.target as Element;
    if (
      e.defaultPrevented ||
      !this.#host.canEdit() ||
      this.#typing ||
      target.closest("textarea, [contenteditable]")
    )
      return false;
    e.preventDefault();
    if (e.shiftKey || e.key.toLowerCase() === "y") this.redo();
    else this.undo();
    return true;
  }
}
