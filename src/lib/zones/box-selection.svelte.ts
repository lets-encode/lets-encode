// The selected box of the active layer as the measure correction uses it:
// its number, the boxes selected with it, stepping from box to box with the
// keyboard focus following, a new box beside it, and the selected measure as
// a comment's or a change request's anchor. In a task limited to one
// segment only the measures of that segment are selected and stepped to.

import { tick } from "svelte";
import type { MeasureBox } from "../mei-facsimile.ts";
import { movedBox } from "../box-geometry.ts";
import type { Layer } from "./edit-pages.ts";
import { stepDivision, type MeasureAt } from "./segments.ts";
import type { ZoneEditor, ZonePages } from "./zone-pages.svelte.ts";
import type { PageView } from "./page-view.svelte.ts";

export interface BoxSelectionHost {
  editor: ZoneEditor;
  model: ZonePages;
  view: PageView;
  /** The layer the pointer edits. */
  tool(): Layer;
  canEdit(): boolean;
  /** The boxes are selected, not edited: no box is drawn, moved, resized
      or deleted. */
  locked(): boolean;
  /** In the repeats and endings, the open segment's measures by their ordinals over
      all pages: from, and up to but excluding, to; null otherwise. */
  scope(): { from: number; to: number } | null;
  /** Page p's boxes changed: re-sort them and record the step. */
  settle(p: number): void;
}

export class BoxSelection {
  #host: BoxSelectionHost;

  constructor(host: BoxSelectionHost) {
    this.#host = host;
  }

  #items = (p: number) => this.#host.model.items(p, this.#host.tool());

  selected = $derived.by(() => this.#host.editor.selected);
  /** The selected measure's number, prefilling a change request; '' for none. */
  selectedLabel = $derived.by(() => {
    const zone =
      this.selected && this.#host.tool() === "measures"
        ? this.#host.model.pages[this.selected.p]?.zones[this.selected.z]
        : undefined;
    return zone ? String(zone.override ?? zone.label) : "";
  });
  // Several boxes of one page and the active layer selected together (by
  // Shift+click, Shift+drag or Select several), as their indices on the
  // selected box's page; empty while one box or none is selected.
  groupZs = $derived.by(() =>
    this.selected
      ? this.#host.editor.group.map((i) =>
          this.#items(this.selected!.p).indexOf(i),
        )
      : [],
  );
  selectedItem = $derived.by(() =>
    this.selected && this.#items(this.selected.p)[this.selected.z]
      ? this.selected
      : null,
  );
  // Each page's first measure as an ordinal over all pages.
  #firsts = $derived.by(() => {
    let n = 0;
    return this.#host.model.pages.map((pg) => {
      const first = n;
      n += pg.zones.length;
      return first;
    });
  });
  /** In the repeats and endings, the places of the open segment's measures in
      order; null otherwise. */
  scoped = $derived.by((): MeasureAt[] | null => {
    const s = this.#host.scope();
    if (!s) return null;
    return this.#host.model.pages
      .flatMap((pg, p) => pg.zones.map((_, z) => ({ p, z })))
      .slice(s.from, s.to);
  });
  // The selected measure's index in `scoped`; -1 for none.
  #scopedAt = $derived.by(() =>
    this.selected && this.scoped
      ? this.scoped.findIndex(
          (a) => a.p === this.selected!.p && a.z === this.selected!.z,
        )
      : -1,
  );
  /** Whether measure p, z can be selected: in a task limited to one
      segment only the segment's, else every one. */
  inScope = (p: number, z: number) => {
    const s = this.#host.scope();
    const i = (this.#firsts[p] ?? 0) + z;
    return !s || (i >= s.from && i < s.to);
  };
  hasPrev = $derived.by(() =>
    this.scoped
      ? this.#scopedAt > 0
      : !!this.selected &&
        (this.selected.z > 0 ||
          this.#host.model.pages
            .slice(0, this.selected.p)
            .some((_, q) => this.#items(q).length > 0)),
  );
  hasNext = $derived.by(() =>
    this.scoped
      ? this.#scopedAt >= 0 && this.#scopedAt < this.scoped.length - 1
      : !!this.selected &&
        (this.selected.z < this.#items(this.selected.p).length - 1 ||
          this.#host.model.pages
            .slice(this.selected.p + 1)
            .some((_, q) => this.#items(this.selected!.p + 1 + q).length > 0)),
  );

  // The division start before and after the selected measure.
  #divisionFrom = (dir: -1 | 1): MeasureAt | null =>
    stepDivision(
      this.#host.model.pages,
      this.selected,
      this.#host.view.spreads[this.#host.view.rowIndex]?.pages[0] ?? 0,
      dir,
    );
  prevDivision = $derived.by(() => this.#divisionFrom(-1));
  nextDivision = $derived.by(() => this.#divisionFrom(1));

  inSelection = (p: number, z: number) =>
    this.#host.editor.inSelection(this.#items(p)[z]);

  // Each page is one tab stop: its selected box, else its first box that
  // can be selected. A and D move from box to box (stepSelection).
  tabStop = (p: number, z: number) =>
    this.inScope(p, z) &&
    z ===
      (this.selected?.p === p
        ? this.selected.z
        : (this.scoped?.find((a) => a.p === p)?.z ?? 0))
      ? 0
      : -1;

  // The anchor a change request opens with: the selected box's page and
  // measure, else the page in view.
  reviewPrefill = () => ({
    page: String(
      (this.selected?.p ??
        this.#host.view.spreads[this.#host.view.rowIndex]?.pages[0] ??
        0) + 1,
    ),
    m1: this.selectedLabel,
    m2: this.selectedLabel,
  });

  // A comment anchor scrolls the desk to its page and selects the measure with
  // the anchored number where the page has one that can be selected.
  showAnchorFor = (c: { page: string; measure_start: string }) => {
    const pages = this.#host.model.pages;
    const p = Number(c.page) - 1;
    if (!Number.isInteger(p) || p < 0 || p >= pages.length) return;
    this.#host.view.showPage(p);
    const z = pages[p].zones.findIndex(
      (zone, z) =>
        (zone.override ?? zone.label) === c.measure_start && this.inScope(p, z),
    );
    this.#host.editor.select(p, z >= 0 ? pages[p].zones[z] : null);
  };
  // A new comment carries the selected measure as its anchor.
  commentAnchor = ():
    | { page: string; measure_start: string; measure_end: string }
    | undefined =>
    this.selected && this.selectedLabel
      ? {
          page: String(this.selected.p + 1),
          measure_start: this.selectedLabel,
          measure_end: this.selectedLabel,
        }
      : undefined;

  /** Select the box before (-1) or after (1) the selected one in reading
      order, across pages, in the repeats and endings within the open segment;
      `reveal` scrolls it into view. Keyboard focus on a box moves with the
      selection. */
  async stepSelection(delta: 1 | -1, reveal = true) {
    const pages = this.#host.model.pages;
    if (!pages.length) return;
    if (this.scoped) {
      const at = this.#scopedAt;
      const to =
        this.scoped[
          at >= 0 ? at + delta : delta > 0 ? 0 : this.scoped.length - 1
        ];
      if (to) this.showMeasure(to, reveal);
      return;
    }
    const selected = this.selected;
    let p =
      selected?.p ??
      this.#host.view.spreads[this.#host.view.rowIndex]?.pages[0] ??
      0;
    let z = selected ? selected.z + delta : delta > 0 ? 0 : -1;
    if (!selected && delta < 0) z = this.#items(p).length - 1;
    while (
      p >= 0 &&
      p < pages.length &&
      (z < 0 || z >= this.#items(p).length)
    ) {
      p += delta;
      if (p < 0 || p >= pages.length) return;
      z = delta > 0 ? 0 : this.#items(p).length - 1;
    }
    if (p < 0 || p >= pages.length) return;
    const focused = (document.activeElement as Element | null)?.closest(
      ".zone, .staff",
    );
    this.#host.editor.selectItems(p, [this.#items(p)[z]]);
    if (reveal) this.#host.view.revealBox(p, this.#items(p)[z]?.box);
    if (focused) this.focusBox(p, z);
  }

  /** Select the division start before (-1) or after (1) the selected
      measure, or the page in view; `reveal` scrolls it into view. */
  stepToDivision(delta: 1 | -1, reveal = true) {
    const to = delta < 0 ? this.prevDivision : this.nextDivision;
    if (to) this.showMeasure(to, reveal);
  }

  /** Select a measure; `reveal` scrolls it into view. Keyboard focus on a
      box moves with the selection. */
  showMeasure(at: MeasureAt, reveal = true) {
    const item = this.#host.model.pages[at.p].zones[at.z];
    const focused = (document.activeElement as Element | null)?.closest(
      ".zone",
    );
    this.#host.editor.selectItems(at.p, [item]);
    if (reveal) this.#host.view.revealBox(at.p, item.box);
    if (focused) this.focusBox(at.p, at.z);
  }

  /** Run `step`. With the boxes locked no measure is added, removed or
      reordered, so where `step` leaves nothing selected (an undo or redo
      does) the measure selected before it is selected again. */
  keepSelection = <R>(step: () => R): R => {
    const at = this.#host.locked() ? this.selectedItem : null;
    const result = step();
    if (at && !this.selected && this.#host.model.pages[at.p]?.zones[at.z])
      this.showMeasure({ p: at.p, z: at.z }, false);
    return result;
  };
  undo = () => this.keepSelection(() => this.#host.editor.undo());
  redo = () => this.keepSelection(() => this.#host.editor.redo());

  /** Focus a page's box once the DOM has caught up. Selecting a box moves
      it to the end of its page's paint order, and the move drops the
      keyboard focus it had. */
  async focusBox(p: number, z: number) {
    await tick();
    this.#host.view.svgEls[p]
      ?.querySelector<SVGElement>(`[data-box="${z}"]`)
      ?.focus({ preventScroll: true });
  }

  // A new box of the active layer without drawing it: the selected box's
  // size beside it (a staff below it, a measure to its right), or without a
  // selection a box in the middle of the first page in view. It is selected
  // and keeps the keyboard focus, for the arrow keys and handles to adjust.
  newBox = () => {
    const pages = this.#host.model.pages;
    const tool = this.#host.tool();
    if (!this.#host.canEdit() || this.#host.locked() || !pages.length) return;
    const p =
      this.selectedItem?.p ??
      this.#host.view.spreads[this.#host.view.rowIndex]?.pages[0] ??
      0;
    const pg = pages[p];
    let box: MeasureBox;
    if (this.selectedItem) {
      const b = this.#items(p)[this.selectedItem.z].box;
      box =
        tool === "measures"
          ? movedBox(b, b.lrx - b.ulx, 0, pg)
          : movedBox(b, 0, (b.lry - b.uly) * 1.5, pg);
    } else {
      // Centred in the page's shown part, no taller than it.
      const v = this.#host.view.shownArea(pg);
      const w = (v.lrx - v.ulx) * (tool === "measures" ? 0.1 : 0.8);
      const h = Math.min(
        v.lry - v.uly,
        pg.height * (tool === "measures" ? 0.15 : 0.03),
      );
      box = {
        ulx: (v.ulx + v.lrx - w) / 2,
        uly: (v.uly + v.lry - h) / 2,
        lrx: (v.ulx + v.lrx + w) / 2,
        lry: (v.uly + v.lry + h) / 2,
      };
    }
    const hadFocus = !!document.activeElement?.closest(".zone, .staff");
    this.#host.editor.select(
      p,
      this.#items(p)[this.#host.model.addBox(p, tool, box)],
    );
    this.#host.settle(p);
    if (hadFocus && this.selected)
      this.focusBox(this.selected.p, this.selected.z);
  };

  // A key on a focused box (ed.boxKeydown). A move can re-sort the page's
  // boxes; the keyboard focus stays on the box. With the boxes locked Enter
  // and Space select the box, with or without Shift, and other keys pass.
  zoneKeydown = (e: KeyboardEvent, p: number, z: number) => {
    const item = this.#items(p)[z];
    if (this.#host.locked()) {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      this.#host.editor.selectItems(p, [item]);
      return;
    }
    if (!this.#host.editor.boxKeydown(e, p, item)) return;
    e.stopPropagation();
    const at = this.#items(p).indexOf(item);
    if (at >= 0) this.focusBox(p, at);
  };
}
