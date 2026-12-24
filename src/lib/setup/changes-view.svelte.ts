// The pages of the open segment in the score definition's part "Changes": the
// measure editor of the repeats and endings (Corrector) with its boxes locked,
// whose undo history holds the changes; the selected measure and the one whose
// key and time signature the preview shows; and where that measure's staves
// stand on the page, which the preview is drawn level with. The part opens with
// the whole page in view, and a selected measure enlarges the page there to the
// size the other parts have. On a phone the page is alone at its width until a
// change is selected, then enlarged at its measure beside the preview.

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
import { changeText } from "./setup-text.ts";

// On a phone, beside the preview: the height a staff takes at least, the share
// of the column's width the measure takes at least, and the room left before
// it, in CSS pixels.
const STAFF_PITCH = 44;
const MEASURE_SHARE = 0.75;
const LEAD = 24;
// Elsewhere a selected measure enlarges the page only by at least this factor:
// the one system of an orchestral page fills the view as it is.
const ENLARGE_LEAST = 1.25;

export interface ChangesViewHost {
  /** The open segment. */
  segment(): SegmentScope | null;
  /** The part "Changes" is open. */
  open(): boolean;
  canEdit(): boolean;
  /** The panel is docked as a sheet below the pages. */
  docked(): boolean;
  runner: UnitWork;
  taskId(): string;
}

export class ChangesView {
  /** The pages, their selection and the undo history of the changes. */
  readonly pages: Corrector;
  #host: ChangesViewHost;
  #defs: () => DefinitionStarts;
  #editor: () => SetupEditor;
  #input = $state.raw<CorrectorInput | null>(null);
  // On a phone, the page is enlarged at a change; a zoom of the viewer's own is
  // left as it is.
  #enlarged = $state(false);
  // Elsewhere the zoom the page was enlarged to at the selected measure; null
  // while it is not.
  #zoomedTo = $state.raw<number | null>(null);
  // A measure is being selected on a page turned to for it, or the pages are
  // laid out anew: what the desk shows meanwhile was not looked at.
  #turning = $state(0);
  #docked = false;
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
      segment: () => host.segment(),
      canEdit: () => host.canEdit(),
      runner: host.runner,
      taskId: () => host.taskId(),
      services: () => null,
      // No layout is detected or submitted here.
      layoutModel: { name: "", version: "" },
    }));

    // The preview follows the page as it is scrolled, zoomed and resized.
    $effect(() => {
      const { view } = pages;
      const { desk } = view;
      if (!host.open() || !desk) return;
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
      void [host.docked(), this.#input];
      if (host.open()) untrack(() => this.#showWhole());
    });

    // A selected measure enlarges the page there; without one the page is whole
    // again. On a phone a selected change does, and without one the page has
    // its width.
    $effect(() => {
      void [host.open(), this.beside, this.#selectedMeasure];
      const docked = host.docked();
      const turned = docked !== this.#docked;
      this.#docked = docked;
      untrack(() => void (turned ? this.#layOut() : this.#showSelected()));
    });
  }

  #showSelected() {
    const { beside } = this;
    if (!this.#host.open()) return;
    if (!this.#host.docked()) {
      void (this.selected ? this.#zoomIn() : this.#zoomOut());
      return;
    }
    if (beside) void this.#enlarge();
    else if (this.#enlarged) this.pages.view.fit = "width";
    this.#enlarged = beside;
  }
  // The panel became a sheet or stands beside the pages again: their size is
  // known a frame after the layout.
  async #layOut() {
    this.#turning++;
    await tick();
    for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
    this.#enlarged = false;
    this.#showSelected();
    await tick();
    this.#turning--;
  }

  /** The pages that count as shown: not one enlarged at a measure, of which only
      a part is in view, until it is shown whole or at a size of the viewer's
      own. */
  shownPages = $derived.by((): number[] => {
    const { view } = this.pages;
    const enlarged = this.#host.docked()
      ? this.#enlarged
      : this.#zoomedTo !== null &&
        view.fit === null &&
        view.zoom >= this.#zoomedTo;
    return this.#turning || enlarged ? [] : view.shownPages;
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
    return at && this.#host.open() ? this.#placeOf(at.p, at.z) : null;
  });
  #selectedMeasure = $derived(this.selected?.measure ?? null);
  /** The change at the selected measure. */
  change = $derived.by(() =>
    this.selected ? this.#defs().changeAt(this.selected.measure) : null,
  );
  /** Whether the preview stands beside the page. */
  beside = $derived.by(() => !this.#host.docked() || this.change !== null);

  /** The page in view (0-based). */
  page = $derived.by(() => {
    const { view } = this.pages;
    return (
      view.spreads[view.rowIndex]?.pages[0] ??
      this.#host.segment()?.pages[0] ??
      0
    );
  });

  /** The last page in view (0-based). */
  lastPage = $derived.by(() => {
    const { view } = this.pages;
    return view.spreads[view.rowIndex]?.pages.at(-1) ?? this.page;
  });

  /** The measure whose key and time signature the preview shows: the selected
      one, else the segment's first on the page in view. */
  at = $derived.by((): DefinitionPlace | null => {
    if (!this.#host.open()) return null;
    if (this.selected) return this.selected;
    const segment = this.#host.segment();
    const pages = this.pages.model.pages;
    if (!segment || !pages[this.page]) return null;
    const first = pages
      .slice(0, this.page)
      .reduce((n, page) => n + page.zones.length, 0);
    const z = Math.max(0, segment.from - first);
    return pages[this.page].zones[z] ? this.#placeOf(this.page, z) : null;
  });

  /** The first measure of the movement the shown measure lies in; null while
      the part is closed. */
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
        this.#defs().changes.map(({ at, before, after }) => [
          `${at.page} ${at.zone}`,
          changeText(before, after),
        ]),
      ),
  );
  /** What the change at a measure changes, for its label; null for none. */
  text = (p: number, z: number): string | null =>
    this.#texts.get(`${p} ${z}`) ?? null;

  /** Select a measure and show it. */
  select = ({ at }: DefinitionPlace) =>
    this.#turnTo(() => {
      const { view, sel } = this.pages;
      if (!view.shownPages.includes(at.page)) view.showPage(at.page);
      sel.showMeasure({ p: at.page, z: at.zone }, !this.#host.docked());
      if (this.#host.docked() && !this.beside)
        void view.revealBox(
          at.page,
          this.pages.model.pages[at.page].zones[at.zone].box,
        );
    });
  /** Show the page of a comment and select its measure. */
  showAnchorFor = (c: { page: string; measure_start: string }) =>
    this.#turnTo(() => this.pages.sel.showAnchorFor(c));
  async #turnTo(select: () => void) {
    this.#turning++;
    try {
      // The part has been opened.
      await tick();
      select();
      await tick();
      // The measure may have been the selected one before.
      if (this.selected && !this.#host.docked()) void this.#zoomIn();
    } finally {
      this.#turning--;
    }
  }
  /** Select the measure before or after the selected one, turning to its
      page. */
  step = (dir: -1 | 1) => void this.pages.sel.stepSelection(dir);

  /** Another segment was opened: its page `page`, nothing selected. */
  async openPage(page: number) {
    this.pages.segmentOpened(page);
    await this.showPage(page);
  }
  /** Turn to a page (0-based) and show it whole. */
  async showPage(page: number) {
    this.#showWhole();
    await tick();
    this.pages.view.showPage(page);
  }

  // The size at which the part opens; a narrow tool column and a phone give the
  // page its width (PageView).
  #showWhole() {
    this.#zoomedTo = null;
    this.pages.view.fit = this.#host.docked() ? "width" : "page";
  }
  // The page is shown whole, or in a narrow tool column at its width.
  get #whole() {
    const { view } = this.pages;
    return view.fit === "page" || (view.narrow && view.fit === "width");
  }
  // From the whole page to the size of the other parts, at the selected
  // measure. At a size of the viewer's own the measure is only brought into view.
  async #zoomIn() {
    const { view, model } = this.pages;
    const { selected } = this;
    if (!selected) return;
    const { page, zone } = selected.at;
    const { pageWidth } = this.#editor().preview;
    const zoom = Math.min(ZOOM_MAX, pageWidth / this.#pageBasis());
    const whole = view.narrow ? 1 : view.fitZoom();
    if (!this.#whole || zoom < whole * ENLARGE_LEAST) {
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
    view.fit = "page";
    await tick();
    view.showPage(view.anchor.page);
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
      view.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
      view.fit = null;
    },
  };

  /** Scroll to the start of the system of the selected measure where it is out
      of view, and on to the measure. */
  async #showSystem() {
    await tick();
    await new Promise(requestAnimationFrame);
    const { view, model } = this.pages;
    const { firstMeasure } = this.#editor();
    const svg = firstMeasure && view.svgEls[firstMeasure.page];
    if (!svg || !view.desk) return;
    const page = svg.getBoundingClientRect();
    const desk = view.desk.getBoundingClientRect();
    const k = page.height / model.pages[firstMeasure.page].height;
    view.desk.scrollLeft += page.left - desk.left - LEAD;
    const { uly, lry } = firstMeasure.anchor;
    if (
      page.top + uly * k < desk.top ||
      page.top + Math.min(lry, uly + desk.height / k / 2) * k > desk.bottom
    )
      view.desk.scrollTop += page.top + uly * k - desk.top - 2 * LEAD;
    if (this.selected) void view.revealBox(firstMeasure.page, firstMeasure.box);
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

  async #enlarge() {
    const { view, model } = this.pages;
    // The page has given room to the preview.
    await tick();
    const { firstMeasure, preview, model: form } = this.#editor();
    if (!firstMeasure || !view.desk) return;
    const { anchor, box, page } = firstMeasure;
    const height = anchor.lry - anchor.uly;
    const { width } = model.pages[page];
    const inner = view.desk.clientWidth - 16;
    // Page pixels to screen pixels: staves and measure at their least size, but
    // no larger than leaves the preview its column.
    const r = preview.rendering;
    const k = Math.min(
      Math.max(
        (STAFF_PITCH * Math.max(1, form.staves.length - 1)) / height,
        (MEASURE_SHARE * inner) / (box.lrx - box.ulx),
      ),
      r && preview.sheetW
        ? (preview.sheetW * (r.bottom - r.top)) / height
        : Infinity,
    );
    view.fit = null;
    view.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, (k * width) / inner));
    await tick();
    await new Promise(requestAnimationFrame);
    const svg = view.svgEls[page];
    if (!svg || !view.desk || !this.beside) return;
    const at = svg.getBoundingClientRect();
    const desk = view.desk.getBoundingClientRect();
    const scale = at.width / width;
    view.desk.scrollLeft += at.left + box.ulx * scale - desk.left - LEAD;
    view.desk.scrollTop += at.top + anchor.uly * scale - desk.top - 2 * LEAD;
  }
}
