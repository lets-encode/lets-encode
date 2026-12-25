// The rendering of the score definition editor: the row of measures of a movement
// (score-row.ts), without the staves hidden in the form. The sheet is measured to
// size the rendering (preview-size.ts) and to put it level with the page beside
// it.

import { tick } from "svelte";
import type { SetupInput } from "./host.ts";
import { SPACER_PREFIX } from "./score-row.ts";
import { loadRow } from "../score-pages.ts";
import { getVerovio, renderPage } from "../verovio-render.ts";
import {
  automaticSize,
  levelOffset,
  scalePerWidth,
  SHEET_PAD,
  type Rendering,
  type SourceRoom,
} from "./preview-size.ts";
import type { FirstMeasure } from "./source-frame.ts";

// Each staff takes at least this height, more on a touch screen; the sheet
// scrolls.
const PITCH = 32;
const TOUCH_PITCH = 40;
// The greatest height of a staff's lines, and beside the page on a phone, where
// the clef, key and time signature of the opening are to be in view together.
const STAFF_MAX = 36;
const STAFF_MAX_NARROW = 22;

// The room at the sheet's top for the button that shows the hidden staves.
const SHOW_ALL_ROOM = 32;

/** The pages' share of the work area's width, kept for the session. */
export const setupPanes = $state({ source: 0.5 });

export interface SetupPreviewHost {
  data: () => SetupInput | null;
  /** The measure shown on the page; null for none. */
  firstMeasure: () => FirstMeasure | null;
  /** The measure the sizes are computed by, where it is not that one. */
  sizedBy: () => FirstMeasure | null;
  /** How many staves the definition has, and the places (0-based) of those
      left out of the rendering. */
  staves: () => { count: number; hidden: number[] };
  /** The row to render; null while a value is invalid. */
  music: () => string | null;
  /** Where the staves of the measure are drawn on the page beside the rendering;
      null while the page is not drawn. */
  level: () => StaffLevel | null;
  /** The staves are chosen by touch. */
  touch: () => boolean;
  /** The rendering has half the width of a phone. */
  narrow: () => boolean;
}

/** The first and last staff of a system on screen: their outer edges, in CSS
    pixels from the top of the sheet. */
export interface StaffLevel {
  top: number;
  bottom: number;
}

export class SetupPreview {
  #host: SetupPreviewHost;
  previewSvg = $state("");
  previewError = $state("");
  sheetEl = $state<HTMLElement | null>(null);
  // The pages' column and the sheet, in CSS pixels.
  facsW = $state(0);
  facsH = $state(0);
  sheetW = $state(0);
  sheetH = $state(0);
  /** The staff pointed at. */
  hoveredStaff = $state<number | null>(null);
  /** The places (0-based) of the staves in the rendering, top to bottom. */
  drawn = $state.raw<number[]>([]);
  #complete = $state(true);
  // The rendering, measured once per render, and the last one with every
  // staff, by which the page keeps its size while staves are hidden.
  rendering = $state.raw<Rendering | null>(null);
  #whole = $state.raw<Rendering | null>(null);

  #pitch = $derived.by(() => (this.#host.touch() ? TOUCH_PITCH : PITCH));
  #most = $derived.by(() =>
    this.#host.narrow() ? STAFF_MAX_NARROW : STAFF_MAX,
  );
  #height = $derived(Math.max(0, this.sheetH - SHEET_PAD.y));
  #source = $derived.by((): SourceRoom | null => {
    const frame = this.#host.sizedBy() ?? this.#host.firstMeasure();
    const data = this.#host.data();
    return frame &&
      data?.imageUrls[frame.page] &&
      this.facsW &&
      this.facsH &&
      this.sheetH
      ? {
          frame,
          pageWidth: data.model.pages[frame.page].width,
          width: this.facsW,
          // A line of buttons stands below the sheet.
          height: Math.min(this.facsH, this.sheetH),
        }
      : null;
  });
  #sizeOf = (r: Rendering, source: SourceRoom | null, height = this.#height) =>
    automaticSize(
      r,
      { width: Infinity, height },
      source,
      this.#pitch,
      this.#most,
    );
  // The automatic size with every staff shown.
  #auto = $derived.by(() =>
    this.#whole && this.#height
      ? this.#sizeOf(this.#whole, this.#source)
      : null,
  );

  /** The width of the page in CSS pixels at which its staves are as large as
      those of the rendering; 0 while it is not known. */
  pageWidth = $derived.by(() =>
    this.#source && this.#auto ? this.#auto.scale * this.#source.pageWidth : 0,
  );

  /** The number of staves hidden. */
  hiddenCount = $derived.by(() => this.#host.staves().hidden.length);

  // The width at which the staves are as large as on the page as it is drawn;
  // null while that is not known.
  #levelWidth = $derived.by(() => {
    const page = this.#host.level();
    const frame = this.#host.firstMeasure();
    const r = this.rendering;
    if (!page || !frame || !r) return null;
    const { uly, lry } = frame.anchor;
    return (page.bottom - page.top) / (lry - uly) / scalePerWidth(r, frame);
  });
  /** Whether the rendering stands level with the page: not while a staff is
      hidden, or the staves of both are too unlike in size, and only while the page
      draws them at a size at which they can be edited, not much smaller than the
      rendering's own. */
  levelled = $derived.by(() => {
    const width = this.#levelWidth;
    const r = this.rendering;
    const auto = this.#auto;
    if (!width || !r || !auto?.level || !this.#complete) return false;
    const pitch = ((r.lastTop - r.top) * width) / Math.max(1, r.count - 1);
    const height = r.staffHeight * width;
    return (
      width >= 0.6 * auto.width &&
      (r.count === 1
        ? height >= 0.5 * this.#most
        : pitch >= 0.9 * this.#pitch) &&
      height <= 1.5 * this.#most
    );
  });

  previewSize = $derived.by(() => {
    const r = this.rendering;
    const auto = this.#auto;
    const page = this.#host.level();
    if (!r || !auto) return null;
    if (this.levelled && page) {
      const width = this.#levelWidth!;
      // Half the way to the next staff is a staff's own above and below it, and
      // has to be in view.
      const band =
        ((r.lastTop - r.top) / Math.max(1, r.count - 1) - r.staffHeight) / 2;
      const several = r.count > 1;
      return {
        width: Math.floor(width),
        offset: Math.round(
          levelOffset(
            several ? { ...r, aspect: r.bottom + band } : r,
            width,
            this.#height,
            page.top,
            several ? band : undefined,
          ),
        ),
      };
    }
    // By itself: its automatic size, from beside the first staff of the page on
    // where it has the room; with staves hidden it stands below the button that
    // shows all again.
    if (this.#complete)
      return {
        width: Math.floor(auto.width),
        offset: Math.round(
          page
            ? Math.max(0, levelOffset(r, auto.width, this.#height, page.top))
            : Math.min(
                auto.offset,
                Math.max(0, this.#height - auto.width * r.aspect),
              ),
        ),
      };
    const height = this.#height - SHOW_ALL_ROOM;
    const { width } = this.#sizeOf(r, null, height);
    return {
      width: Math.floor(width),
      offset: Math.round(
        SHOW_ALL_ROOM + Math.max(0, height - width * r.aspect) / 2,
      ),
    };
  });

  constructor(host: SetupPreviewHost) {
    this.#host = host;
  }

  // The staves of the first rendered measure, in staff order.
  staffEls = () => [
    ...(this.sheetEl
      ?.querySelector("g.measure")
      ?.querySelectorAll<SVGGElement>(
        `:scope > g.staff:not([id^="${SPACER_PREFIX}"])`,
      ) ?? []),
  ];
  /** The top of the row's spacer staff in the viewport, up to which the
      rendering is shown; null before the first rendering. */
  spacerTop = (): number | null => {
    const spacer = this.sheetEl?.querySelector(
      `g.staff[id^="${SPACER_PREFIX}"]`,
    );
    const line = [...(spacer?.children ?? [])].find(
      (c) => c.tagName === "path",
    );
    return line?.getBoundingClientRect().top ?? null;
  };

  // Each rendered staff's lines, in viewport coordinates.
  staffLines = () =>
    this.staffEls().map((g) => {
      let top = Infinity;
      let bottom = -Infinity;
      for (const line of g.children) {
        if (line.tagName !== "path") continue;
        const r = line.getBoundingClientRect();
        top = Math.min(top, r.top);
        bottom = Math.max(bottom, r.bottom);
      }
      return { top, bottom };
    });

  // The staff at the top of the sheet's view and its height there, before a
  // rendering with other staves takes the place of this one.
  #held: { n: number; y: number } | null = null;
  #hold() {
    const top = this.sheetEl?.getBoundingClientRect().top ?? 0;
    const i = this.staffLines().findIndex((l) => l.bottom > top);
    this.#held =
      i < 0
        ? null
        : { n: this.drawn[i] ?? i, y: this.staffLines()[i].top - top };
  }
  // Scrolls a sheet that is not level with the page to the held staff, or the
  // next one shown.
  #restore() {
    const held = this.#held;
    this.#held = null;
    if (!held || !this.sheetEl || this.levelled) return;
    const i = this.drawn.findIndex((n) => n >= held.n);
    const line = this.staffLines()[i < 0 ? this.drawn.length - 1 : i];
    const top = this.sheetEl.getBoundingClientRect().top;
    if (line) this.sheetEl.scrollTop += line.top - top - held.y;
  }

  /** Run inside an `$effect`: measures the rendering after each render, and once
      a sheet out of view is shown. */
  measureRendering() {
    void [this.previewSvg, this.sheetW > 0];
    void tick().then(() => {
      const svg = this.sheetEl?.querySelector("svg");
      const box = svg?.getBoundingClientRect();
      const vb = svg?.viewBox.baseVal;
      const lines = this.staffLines();
      const first = lines[0];
      const last = lines[lines.length - 1];
      if (!box?.width || !box.height || !vb?.width || !vb.height) return;
      if (!first || !(last.bottom > first.top)) return;
      // The drawing is fitted into the element's box and centred in it, so
      // where the box is cut to the sheet's height it is narrower than the
      // box.
      const scale = Math.min(box.width / vb.width, box.height / vb.height);
      const w = vb.width * scale;
      const top = box.top + (box.height - vb.height * scale) / 2;
      this.rendering = {
        top: (first.top - top) / w,
        lastTop: (last.top - top) / w,
        bottom: (last.bottom - top) / w,
        count: lines.length,
        aspect: ((this.spacerTop() ?? top + vb.height * scale) - top) / w,
        staffHeight: Math.max(...lines.map((l) => l.bottom - l.top)) / w,
      };
      if (this.#complete) this.#whole = this.rendering;
      void tick().then(() => this.#restore());
    });
  }

  /** Run inside an `$effect`: renders the row while its values are valid. */
  render() {
    const mei = this.#host.music();
    if (!mei) return;
    const { count, hidden } = this.#host.staves();
    let dropped = false;
    getVerovio()
      .then((tk) => {
        if (dropped) return;
        if (!loadRow(tk, mei))
          throw new Error("the score could not be rendered.");
        const svg = renderPage(tk, 1);
        this.#hold();
        this.previewSvg = svg;
        this.drawn = Array.from({ length: count }, (_, i) => i).filter(
          (i) => !hidden.includes(i),
        );
        this.#complete = !hidden.length;
        this.previewError = "";
      })
      .catch((e: Error) => {
        if (!dropped) this.previewError = `No preview: ${e.message}`;
      });
    return () => (dropped = true);
  }

  /** Run inside an `$effect`: level with the page the rendering moves with it
      (previewSize), not by the sheet's own scrolling. */
  settleSheet() {
    void [this.previewSvg, this.previewSize];
    if (this.levelled && this.sheetEl) this.sheetEl.scrollTop = 0;
  }
}
