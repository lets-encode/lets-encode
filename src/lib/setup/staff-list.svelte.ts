// The score definition editor's staff list: adding, removing and moving staves,
// the groups following each move. Reordering is by a staff's handle, its number
// (HandleReorder).

import { tick } from "svelte";
import { HandleReorder } from "../handle-reorder.svelte.ts";
import type { StaffModel } from "../mei-facsimile.ts";
import { removeStaffFromGroups, StaffMove } from "../staff-groups.ts";
import type { GroupMarking } from "./group-marking.svelte.ts";
import { MAX_STAVES, plainStaff } from "./score-def.ts";
import type { SetupModel } from "./setup-model.svelte.ts";

export class StaffListEditor {
  /** The staff list's element, whose rows the handles reorder. */
  list = $state<HTMLOListElement | null>(null);
  readonly reorder: HandleReorder;
  #model: SetupModel;
  #marking: GroupMarking;
  // The drag, and the steps by key or button that came last, which a further
  // step goes on with.
  #drag: StaffMove | null = null;
  #steps: StaffMove | null = null;
  /** Called before the staff at a place is removed. */
  onremove: ((i: number) => void) | null = null;
  #restaffed: (from: (number | null)[]) => void;

  /** `restaffed` is called after each change of the staves' number or order,
      with the place each staff had before, null for a new one. */
  constructor(
    model: SetupModel,
    marking: GroupMarking,
    restaffed: (from: (number | null)[]) => void = () => {},
  ) {
    this.#model = model;
    this.#marking = marking;
    this.#restaffed = restaffed;
    this.reorder = new HandleReorder({
      rows: () => [
        ...(this.list?.querySelectorAll<HTMLElement>(":scope > .staffrow") ??
          []),
      ],
      scroller: () => {
        let scroller = this.list?.parentElement ?? null;
        while (
          scroller &&
          !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
        )
          scroller = scroller.parentElement;
        return scroller;
      },
      handle: (i) => this.list?.querySelectorAll<HTMLElement>(".staffgrip")[i],
      count: () => this.#model.staves.length,
      keyOf: (i) => String(i),
      move: (from, to) => this.moveStaff(from, to),
      dragMove: (origin, from, to) => {
        // On the row it began on, a drag begins anew.
        if (from === origin || !this.#drag) this.#drag = this.#moveFrom(origin);
        this.#steps = null;
        this.#moveOn(this.#drag, from, to);
      },
    });
  }

  /** Add `staff`, by default a plain one, at `place`, by default below the
      last. */
  addStaff(
    staff: StaffModel = plainStaff(),
    place = this.#model.staves.length,
  ) {
    if (this.#model.staves.length >= MAX_STAVES) return;
    const places = this.#model.staves.map((_, n) => n);
    this.#model.staves = [...this.#model.staves, staff];
    this.#restaffed([...places, null]);
    this.moveStaff(places.length, place);
    this.#steps = null;
  }

  /** The name field of the last staff. */
  lastName = (): HTMLInputElement | null | undefined =>
    [...(this.list?.querySelectorAll(".staffrow") ?? [])]
      .at(-1)
      ?.querySelector("input");
  /** Add a staff below the last one, bring its row into view and put the cursor
      into its name. */
  addToEdit = async () => {
    this.addStaff();
    await tick();
    const name = this.lastName();
    name?.closest(".staffrow")?.scrollIntoView({ block: "nearest" });
    name?.focus({ preventScroll: true });
  };

  // Removing or moving a staff by other means drops a staff picked to move.
  removeStaff(i: number) {
    if (this.#model.staves.length <= 1) return;
    this.reorder.drop();
    this.#steps = null;
    this.onremove?.(i);
    this.#model.groups = removeStaffFromGroups(this.#model.groups, i);
    this.#marking.clearMark();
    const places = this.#model.staves.map((_, n) => n);
    this.#model.staves = this.#model.staves.filter((_, n) => n !== i);
    // The removed staff was the last one shown in the preview.
    if (this.#model.hiddenStaves.length === this.#model.staves.length)
      this.#model.showAllStaves();
    this.#restaffed(places.filter((n) => n !== i));
  }

  moveStaff(from: number, to: number) {
    if (from === to || to < 0 || to >= this.#model.staves.length) return;
    this.reorder.drop();
    const { groups, staves } = this.#model;
    const step = Math.abs(to - from) === 1;
    const move =
      step && this.#steps?.goesOn(groups, staves, from)
        ? this.#steps
        : this.#moveFrom(from);
    this.#moveOn(move, from, to);
    this.#steps = step ? move : null;
  }

  #moveFrom = (origin: number) =>
    new StaffMove(this.#model.groups, this.#model.staves, origin);

  #moveOn(move: StaffMove, from: number, to: number) {
    this.#model.groups = move.to(to);
    this.#marking.clearMark();
    const next = this.#model.staves.map((staff, place) => ({ staff, place }));
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    this.#model.staves = next.map(({ staff }) => staff);
    this.#restaffed(next.map(({ place }) => place));
  }

  handleTitle = (i: number) =>
    this.reorder.picked < 0
      ? "Drag to move this staff. Or click it, then click the staff whose place it takes. The arrow keys move it up and down."
      : this.reorder.picked === i
        ? "Click again to leave this staff where it is."
        : `Click to move staff ${this.reorder.picked + 1} here.`;
}
