// The pages of a movement beside its score in the score definition: the measure
// editor of the repeats and endings (Corrector) with its boxes locked; the
// selected measure; and where its staves stand on the page, which the score is
// drawn level with. A page is shown whole, and a selected measure enlarges it
// there until its staves are as large as those of the score.

import { tick, untrack } from "svelte";
import type { UnitWork } from "../editor-units.ts";
import type { MeasureBox } from "../mei-facsimile.ts";
import { Corrector } from "../zones/corrector.svelte.ts";
import type { CorrectorInput } from "../zones/host.ts";
import { NARROW_TOOL, ZOOM_MAX, ZOOM_MIN } from "../zones/page-view.svelte.ts";
import type { SegmentScope } from "../zones/segments.ts";
import type { DefinitionStarts } from "./definition-starts.svelte.ts";
import type { SetupInput } from "./host.ts";
import type { DefinitionPlace } from "./segment-definitions.ts";
import type { SetupEditor } from "./setup-editor.svelte.ts";
import type { StaffLevel } from "./setup-preview.svelte.ts";
import { changeText, printedKey } from "./setup-text.ts";

// The room left before the system, in CSS pixels.
const LEAD = 24;
// A selected measure enlarges the page only by at least this factor: the one
// system of an orchestral page fills the view as it is.
const ENLARGE_LEAST = 1.25;

export interface ChangesViewHost {
  /** The movement being defined. */
  movement(): SegmentScope | null;
  canEdit(): boolean;
  runner: UnitWork;
  taskId(): string;
  /** The score is shown alone. */
  hidden(): boolean;
}

export class ChangesView {
  /** The pages and their selection. */
  readonly pages: Corrector;
  #host: ChangesViewHost;
  #defs: () => DefinitionStarts;
  #editor: () => SetupEditor;
  #input = $state.raw<CorrectorInput | null>(null);
  // The zoom the page was enlarged to at the selected measure; null while it is
  // not.
  #zoomedTo = $state.raw<number | null>(null);
  // The measure the size of the page was last settled for.
  #placed = $state<number | null>(null);
  // A page is being turned to, or made whole again: what the desk shows meanwhile
  // was not looked at.
  #turning = $state(0);
  /** Where the shown measure's staves stand on the page. */
  level = $state.raw<StaffLevel | null>(null);

  constructor(
    host: ChangesViewHost,
    defs: () => DefinitionStarts,
    editor: () => SetupEditor,
  ) {
    this.#host = host;
    this.#defs = defs;
    this.#editor = editor;
    const pages = (this.pages = new Corrector({
      data: () => this.#input,
      omr: () => false,
      naming: () => false,
      segment: () => host.movement(),
      canEdit: () => host.canEdit(),
      runner: host.runner,
      taskId: () => host.taskId(),
      services: () => null,
      // No layout is detected or submitted here.
      layoutModel: { name: "", version: "" },
    }));

    // The score follows the page as it is scrolled, zoomed and resized.
    $effect(() => {
      const { view } = pages;
      const { desk } = view;
      if (!desk) return;
      void [view.zoom, view.deskW, view.deskH, view.canvasW.join()];
      void [this.at, view.nearPages, editor().preview.sheetEl];
      void editor().preview.sheetH;
      const measure = () => untrack(() => this.#measureLevel());
      void tick().then(measure);
      desk.addEventListener("scroll", measure, { passive: true });
      return () => desk.removeEventListener("scroll", measure);
    });

    // PageView gives newly loaded pages a size of its own, in an effect before
    // this one.
    $effect(() => {
      void this.#input;
      untrack(() => this.#showWhole());
    });

    // A selected measure enlarges the page there, anew when the pages have more or
    // less room; without one the page is whole again.
    $effect(() => {
      void [this.#selectedMeasure, this.#room];
      untrack(() => {
        if (this.#room !== null) this.#placed = this.#selectedMeasure;
        void (this.selected ? this.#zoomIn() : this.#zoomOut());
      });
    });
  }

  /** The pages that count as shown: not one enlarged at a measure, of which only
      a part is in view, until it is shown whole or at a size of the viewer's
      own. */
  shownPages = $derived.by((): number[] =>
    this.#host.hidden() ||
    this.#turning ||
    this.enlarged ||
    this.#small ||
    (this.selected && this.#placed !== this.#selectedMeasure)
      ? []
      : this.pages.view.shownPages,
  );
  // Beside the score a narrow tool column draws the pages too small to be looked
  // through.
  #small = $derived.by(() => {
    const { view } = this.pages;
    return view.narrow && view.shownW < 0.8 * view.toolW;
  });
  /** The page is enlarged at the selected measure. */
  enlarged = $derived.by((): boolean => {
    const { view } = this.pages;
    return (
      this.#zoomedTo !== null &&
      view.fit === null &&
      view.zoom >= this.#zoomedTo
    );
  });

  /** Take a loaded task's pages; the changes are put on them after it
      (DefinitionStarts.load). */
  load(d: SetupInput & { regions?: MeasureBox[][] }) {
    this.#input = {
      model: d.model,
      imageUrls: d.imageUrls,
      regions: d.regions ?? [],
      instruments: null,
    };
    this.pages.load(this.#input, false);
  }

  /** The selected measure; null for none. */
  selected = $derived.by((): DefinitionPlace | null => {
    const at = this.pages.sel.selectedItem;
    return at && this.#placeOf(at.p, at.z);
  });
  #selectedMeasure = $derived(this.selected?.measure ?? null);
  // The size of the pages' column once it is known how large the staves of the
  // score are, which a page without an image is not measured by; null before.
  #room = $derived.by((): string | null => {
    const { preview } = this.#editor();
    const image = this.#input?.imageUrls[this.at?.at.page ?? 0];
    return (image ? preview.pageWidth : preview.rendering)
      ? `${preview.facsW} ${preview.facsH}`
      : null;
  });

  /** The page in view (0-based). */
  page = $derived.by(() => {
    const { view } = this.pages;
    return (
      view.spreads[view.rowIndex]?.pages[0] ??
      this.#host.movement()?.pages[0] ??
      0
    );
  });

  /** The last page in view (0-based). */
  lastPage = $derived.by(() => {
    const { view } = this.pages;
    return view.spreads[view.rowIndex]?.pages.at(-1) ?? this.page;
  });

  /** The selected measure, else the movement's first on the page in view. */
  at = $derived.by((): DefinitionPlace | null => {
    if (this.selected) return this.selected;
    const movement = this.#host.movement();
    const pages = this.pages.model.pages;
    if (!movement || !pages[this.page]) return null;
    const z = Math.max(0, movement.from - this.measures[0]);
    return pages[this.page].zones[z] ? this.#placeOf(this.page, z) : null;
  });

  /** The measures on the page in view: from, and up to but excluding, to. */
  measures = $derived.by((): [number, number] => {
    const pages = this.pages.model.pages;
    const from = pages
      .slice(0, this.page)
      .reduce((n, page) => n + page.zones.length, 0);
    return [from, from + (pages[this.page]?.zones.length ?? 0)];
  });

  /** The first measure of the movement the shown measure lies in. */
  opening = $derived.by(() => {
    const defs = this.#defs();
    return this.at && defs.movements[defs.movementAt(this.at.measure)].at;
  });

  #placeOf(p: number, z: number): DefinitionPlace {
    const pages = this.pages.model.pages;
    const before = pages
      .slice(0, p)
      .reduce((n, page) => n + page.zones.length, 0);
    return {
      measure: before + z,
      label: pages[p].zones[z].label,
      at: { page: p, zone: z },
    };
  }

  // Per page and measure, what its change changes.
  #texts = $derived.by(
    () =>
      new Map(
        this.#defs().changes.map(({ at, before, after, staves }) => {
          const text = changeText(before, after, staves);
          const { as } = printedKey(after, staves);
          const keyed = after.keysig !== before.keysig;
          return [
            `${at.page} ${at.zone}`,
            {
              text,
              title: `change: ${text}${keyed && as ? `, the key as ${as} is written` : ""}`,
            },
          ];
        }),
      ),
  );
  /** What the change at a measure changes, for its label and its tooltip; null
      for none. */
  text = (p: number, z: number): { text: string; title: string } | null =>
    this.#texts.get(`${p} ${z}`) ?? null;

  /** Select a measure and show it. */
  select = ({ at }: DefinitionPlace) =>
    this.#turnTo(() => {
      const { view, sel } = this.pages;
      if (!view.shownPages.includes(at.page)) view.showPage(at.page);
      sel.showMeasure({ p: at.page, z: at.zone });
    });
  /** Show the page of a comment and select its measure. */
  showAnchorFor = (c: { page: string; measure_start: string }) =>
    this.#turnTo(() => this.pages.sel.showAnchorFor(c));
  async #turnTo(select: () => void) {
    this.#turning++;
    try {
      await tick();
      select();
      await tick();
      // The measure may have been the selected one before.
      if (this.selected) void this.#zoomIn();
    } finally {
      this.#turning--;
    }
  }

  /** The movement was opened: its page `page`, with the measure `place` selected,
      else nothing. */
  async openPage(page: number, place?: DefinitionPlace) {
    this.#turning++;
    this.pages.segmentOpened(page);
    await this.showPage(page);
    if (place) await this.select(place);
    this.#turning--;
  }
  /** Turn to a page (0-based) and show it whole. */
  async showPage(page: number) {
    this.#turning++;
    this.#showWhole();
    await tick();
    this.pages.view.showPage(page);
    this.#turning--;
  }

  // A narrow tool column gives the page its width (PageView).
  #showWhole() {
    this.#zoomedTo = null;
    const { view } = this.pages;
    view.fit = view.narrow ? "width" : "page";
  }
  // The page is shown whole, or in a narrow tool column at its width.
  get #whole() {
    const { view } = this.pages;
    return view.fit === "page" || (view.narrow && view.fit === "width");
  }
  // From the whole page to the size of the score's staves, at the selected
  // measure. At a size of the viewer's own the measure is only brought into view.
  async #zoomIn() {
    const { view, model } = this.pages;
    const { selected } = this;
    if (!selected) return;
    const { page, zone } = selected.at;
    const { pageWidth } = this.#editor().preview;
    const zoom = pageWidth / this.#pageBasis();
    // The staves of a whole orchestra need more in half the width of a phone.
    view.most = Math.max(ZOOM_MAX, zoom);
    const whole = view.narrow ? 1 : view.fitZoom();
    const own = !this.#whole && view.zoom !== this.#zoomedTo;
    if (own || zoom < whole * ENLARGE_LEAST) {
      void view.revealBox(page, model.pages[page].zones[zone].box);
      return;
    }
    view.zoom = this.#zoomedTo = zoom;
    view.fit = null;
    await this.#showSystem();
  }
  async #zoomOut() {
    const { view } = this.pages;
    const enlarged = view.fit === null && view.zoom === this.#zoomedTo;
    this.#zoomedTo = null;
    if (!enlarged) return;
    this.#turning++;
    view.fit = view.narrow ? "width" : "page";
    await tick();
    view.showPage(view.anchor.page);
    this.#turning--;
  }

  // The width of a page at the zoom 1: the desk's inside its padding
  // (ZoneDesk), shared by the pages of a row.
  #pageBasis() {
    const { view } = this.pages;
    const inner = view.deskW - (view.deskW < NARROW_TOOL ? 16 : 48);
    return view.shownView === "double" ? (inner - 4) / 2 : inner;
  }
  /** The zoom of a gesture (zoomGestures). */
  readonly gesture = {
    get: () => this.pages.view.zoom,
    set: (zoom: number) => {
      const { view } = this.pages;
      view.zoom = Math.min(view.most, Math.max(ZOOM_MIN, zoom));
      view.fit = null;
    },
  };

  /** Scroll to the start of the system of the selected measure, in a narrow
      tool column of the measure, where it is out of view, and on to the
      measure. */
  async #showSystem() {
    await tick();
    await new Promise(requestAnimationFrame);
    const { view, model } = this.pages;
    const { firstMeasure, preview } = this.#editor();
    const svg = firstMeasure && view.svgEls[firstMeasure.page];
    if (!svg || !view.desk) return;
    const page = svg.getBoundingClientRect();
    const desk = view.desk.getBoundingClientRect();
    const k = page.height / model.pages[firstMeasure.page].height;
    const left = view.narrow ? firstMeasure.box.ulx * k : 0;
    view.desk.scrollLeft += page.left + left - desk.left - LEAD;
    const { uly, lry } = firstMeasure.anchor;
    // The score has room above its first staff to stand level with this one.
    const top =
      2 * LEAD +
      Math.max(desk.top, preview.sheetEl?.getBoundingClientRect().top ?? 0);
    if (
      page.top + uly * k < top ||
      page.top + Math.min(lry, uly + desk.height / k / 2) * k > desk.bottom
    )
      view.desk.scrollTop += page.top + uly * k - top;
    if (this.selected && !view.narrow)
      void view.revealBox(firstMeasure.page, firstMeasure.box);
  }

  #measureLevel() {
    const { firstMeasure, preview } = this.#editor();
    const svg = firstMeasure && this.pages.view.svgEls[firstMeasure.page];
    const page = firstMeasure && this.pages.model.pages[firstMeasure.page];
    if (!svg || !page || !preview.sheetEl) {
      this.level = null;
      return;
    }
    const box = svg.getBoundingClientRect();
    const top = box.top - preview.sheetEl.getBoundingClientRect().top;
    const k = box.height / page.height;
    this.level = {
      top: top + firstMeasure.anchor.uly * k,
      bottom: top + firstMeasure.anchor.lry * k,
    };
  }
}
