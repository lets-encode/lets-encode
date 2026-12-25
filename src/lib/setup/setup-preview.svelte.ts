// The score definition editor's preview: the opening of the score with the
// values on screen, rendered as one seed measure so the staves, clefs, key
// signature and meter can be read back before they are submitted. A one-measure
// blank score rather than the full rebuild: a facsimile piece has no measures
// to render before its measure correction runs. A piece with an uploaded
// encoding shows a measure with its music instead. Staves hidden in the form
// are left out of it, and only of it.
//
// The preview's sheet is measured to size the rendering (preview-size.ts), to
// put it level with the source beside it and to place the staff numbers; the
// staves a row of the form or the summary points at are coloured in it.

import { tick } from "svelte";
import type { SetupInput } from "./host.ts";
import { ZOOM_MAX, ZOOM_MIN } from "../components/ZoomLevel.svelte";
import { buildBlankScoreMei, type ScoreDefModel } from "../mei-facsimile.ts";
import { loadSnippet } from "../score-pages.ts";
import { getVerovio, renderPage } from "../verovio-render.ts";
import { fieldAt, type StaffField } from "./preview-fields.ts";
import {
  automaticSize,
  levelOffset,
  scalePerWidth,
  SHEET_PAD,
  type Rendering,
  type SourceRoom,
} from "./preview-size.ts";
import { fitRoom, fittedScale, type FirstMeasure } from "./source-frame.ts";

// On a phone each staff takes at least this height, up to the sheet's width;
// the sheet scrolls.
const PHONE_PITCH = 44;

// The room at the sheet's top for the button that shows the hidden staves.
const SHOW_ALL_ROOM = 32;

/** The source's share of the work area's width in every part, kept for the
    session. */
export const setupPanes = $state({ source: 0.5 });

export interface SetupPreviewHost {
  data: () => SetupInput | null;
  /** The definition to render; null while its values are invalid. */
  definition: () => ScoreDefModel | null;
  /** The source's measure, where the piece has one. */
  firstMeasure: () => FirstMeasure | null;
  /** The measure the sizes are computed by, where it is not the source's. */
  sizedBy: () => FirstMeasure | null;
  /** The page a comment anchor shows whole; null while the first measure is shown. */
  anchorPage: () => number | null;
  /** How many staves the definition has, and the places (0-based) of those
      left out of the rendering. */
  staves: () => { count: number; hidden: number[] };
  /** A measure with its music to render in place of the opening: null while
      a value is invalid, undefined for none. */
  music: () => string | null | undefined;
  /** Whether the staves take the height of a phone (PHONE_PITCH). */
  tall: () => boolean;
  /** Where the staves the preview stands level with are drawn on the page
      beside it; null while the page is not drawn, undefined where the source's
      frame (`firstMeasure`) is shown instead. */
  level: () => StaffLevel | null | undefined;
}

/** The first and last staff of a system on screen: their outer edges, in CSS
    pixels from the top of the preview's sheet. */
export interface StaffLevel {
  top: number;
  bottom: number;
}

const showRow = (e: Event) =>
  (e.currentTarget as HTMLElement).scrollIntoView({ block: "nearest" });

export class SetupPreview {
  #host: SetupPreviewHost;
  previewSvg = $state("");
  previewError = $state("");
  sheetEl = $state<HTMLElement | null>(null);
  // The facsimile box and the sheet inside its border, in CSS pixels.
  facsW = $state(0);
  facsH = $state(0);
  sheetW = $state(0);
  sheetH = $state(0);
  /** The source's scrolling element, and the height of its page's top edge in
      it. */
  sourceEl = $state<HTMLElement | null>(null);
  pageTop = $state(0);
  // The staves a row of the form or the summary points at: hovered, else
  // focused.
  hoveredStaff = $state<number | null>(null);
  focusedStaff = $state<number | null>(null);
  /** The staff picked in the preview, whose row is marked in the panel; coloured
      while no row points at one. */
  pickedStaff = $state<number | null>(null);
  pointedStaff = $derived(
    this.hoveredStaff ?? this.focusedStaff ?? this.pickedStaff,
  );
  /** The places (0-based) of the staves in the rendering, top to bottom. */
  drawn = $state.raw<number[]>([]);
  #complete = $state(true);
  // The rendering, measured once per render, and the last one with every
  // staff, by which the source keeps its size while staves are hidden.
  rendering = $state.raw<Rendering | null>(null);
  #whole = $state.raw<Rendering | null>(null);
  // The staff numbers beside the preview, for orientation: each at the
  // middle of its rendered staff, measured in the sheet's scrolled content,
  // again after every render and every change of the sheet's size.
  staffMarks = $state<number[]>([]);

  // One zoom for the source and the preview: the source's page as a share of
  // the width of its pane, or without a source the preview as a share of its
  // sheet. A fit computes it: "width" is 1, "page" the automatic size.
  #ownZoom = $state(1);
  fit = $state<"width" | "page" | null>("page");
  /** Counts up to bring the source's frame back into place. */
  refits = $state(0);

  #room = $derived({
    width: Math.max(0, this.sheetW - SHEET_PAD.x),
    height: Math.max(0, this.sheetH - SHEET_PAD.y),
  });
  #source = $derived.by((): SourceRoom | null => {
    const frame = this.#host.sizedBy() ?? this.#host.firstMeasure();
    const data = this.#host.data();
    return frame && data?.imageUrls[frame.page] && this.facsW && this.facsH
      ? {
          frame,
          pageWidth: data.model.pages[frame.page].width,
          width: this.facsW,
          height: this.facsH,
        }
      : null;
  });
  #sizeOf = (r: Rendering, source: SourceRoom | null, room = this.#room) =>
    automaticSize(r, room, source, this.#host.tall() ? PHONE_PITCH : 0);
  // The automatic size with every staff shown.
  #auto = $derived.by(() =>
    this.#whole && this.#room.width && this.#room.height
      ? this.#sizeOf(this.#whole, this.#source)
      : null,
  );
  // The width that is the zoom 1.
  #basis = $derived.by(() =>
    this.#source
      ? fitRoom(this.#source.width, this.#source.height).width
      : this.#room.width,
  );
  /** The zoom of the automatic size. */
  fitZoom = $derived.by(() => {
    const auto = this.#auto;
    if (!auto || !this.#basis) return 1;
    return (
      (this.#source ? auto.scale * this.#source.pageWidth : auto.width) /
      this.#basis
    );
  });
  /** The largest zoom: beyond that of the other viewers where the automatic
      size is close to it, as on a page of many small systems. */
  mostZoom = $derived(Math.max(ZOOM_MAX / 100, 3 * this.fitZoom));
  get zoom(): number {
    return this.fit === "page"
      ? this.fitZoom
      : this.fit === "width"
        ? 1
        : this.#ownZoom;
  }
  set zoom(zoom: number) {
    this.#ownZoom = Math.min(this.mostZoom, Math.max(ZOOM_MIN / 100, zoom));
  }
  /** The zoom of a gesture (zoomGestures). */
  readonly gesture = {
    get: () => this.zoom,
    set: (zoom: number) => {
      this.zoom = zoom;
      this.fit = null;
    },
  };

  /** The width of the source's page in CSS pixels; 0 while it is not known. */
  pageWidth = $derived.by(() =>
    this.#source && this.#auto ? this.zoom * this.#basis : 0,
  );

  /** The scale of the source in CSS pixels per image pixel: that of the framed
      measure's page, or of a comment anchor's page shown whole. */
  sourceScale = $derived.by(() => {
    const source = this.#source;
    if (!source) return 0;
    const at = this.#host.anchorPage();
    if (at === null)
      return this.#auto
        ? (this.zoom * this.#basis) / source.pageWidth
        : fittedScale(source.frame.frame, source.width, source.height);
    const { width, height } = this.#host.data()!.model.pages[at];
    return (
      (fittedScale(
        { ulx: 0, uly: 0, lrx: width, lry: height },
        source.width,
        source.height,
      ) *
        this.zoom) /
      this.fitZoom
    );
  });
  /** Whether the source starts at its pane's left edge, as beside a preview of
      its staves. */
  sourceFlush = $derived.by(
    () => !!this.#auto?.level && this.#host.anchorPage() === null,
  );
  /** The source's frame with the height the preview's staves take. */
  sourceFrame = $derived.by(() => {
    const at = this.#host.firstMeasure();
    if (!at) return null;
    const r = this.#whole;
    return r && this.#auto?.level
      ? {
          ...at.frame,
          lry: Math.max(
            at.frame.lry,
            at.anchor.uly +
              (r.bottom - r.top + r.staffHeight) / scalePerWidth(r, at),
          ),
        }
      : at.frame;
  });

  /** The number of staves hidden in the preview. */
  hiddenCount = $derived.by(() => this.#host.staves().hidden.length);

  /** Whether the preview stands level with the source: not while a staff is
      hidden, another page is shown, or the staves of both are too unlike in
      size. */
  levelled = $derived.by(
    () =>
      this.#complete &&
      !!this.#auto?.level &&
      this.#host.anchorPage() === null &&
      this.#host.level() !== null,
  );

  previewSize = $derived.by(() => {
    const r = this.rendering;
    const auto = this.#auto;
    const source = this.#source;
    if (!r || !auto) return null;
    // In the part "Changes" the page beside the preview has its own zoom.
    const page = this.#host.level();
    const frame = this.#host.firstMeasure();
    const { anchor } = frame ?? {};
    const scale =
      page && anchor
        ? (page.bottom - page.top) / (anchor.lry - anchor.uly)
        : this.sourceScale;
    if (this.levelled && source && frame && anchor) {
      const width = scale / scalePerWidth(r, frame);
      const top = page ? page.top : this.pageTop + anchor.uly * scale;
      return {
        width: Math.floor(width),
        offset: Math.round(levelOffset(r, width, this.#room.height, top)),
      };
    }
    // By itself: its automatic size, zoomed as the page is; with staves hidden
    // it stands below the button that shows all again.
    const least = this.#complete ? 0 : SHOW_ALL_ROOM;
    const height = this.#room.height - least;
    const own = this.#complete
      ? auto
      : this.#sizeOf(r, null, { ...this.#room, height });
    // The pages' images may differ in size, their widths on screen do not.
    const pageWidth =
      page && frame && this.#host.data()!.model.pages[frame.page].width * scale;
    const width =
      own.width *
      (pageWidth && source && auto.scale
        ? pageWidth / (auto.scale * source.pageWidth)
        : this.zoom / this.fitZoom);
    const room = Math.max(0, height - width * r.aspect);
    return {
      width: Math.floor(width),
      offset: Math.round(
        this.#complete ? Math.min(own.offset, room) : least + room / 2,
      ),
    };
  });

  constructor(host: SetupPreviewHost) {
    this.#host = host;
  }

  // The rendered measure's staves are in staff order.
  staffEls = () => [
    ...(this.sheetEl?.querySelectorAll<SVGGElement>("g.measure > g.staff") ??
      []),
  ];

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
  // Scrolls a sheet that is not level with the source to the held staff, or the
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

  /** Run inside an `$effect`: measures the rendering after each render. */
  measureRendering() {
    void this.previewSvg;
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
        aspect: vb.height / vb.width,
        staffHeight: Math.max(...lines.map((l) => l.bottom - l.top)) / w,
      };
      if (this.#complete) this.#whole = this.rendering;
      void tick().then(() => this.#restore());
    });
  }

  /** Run inside an `$effect`: renders the values on screen while they are
      valid. */
  render() {
    const music = this.#host.music();
    const def = music === undefined ? this.#host.definition() : null;
    const data = this.#host.data();
    if (!data || !(def || music)) return;
    const mei = music || buildBlankScoreMei(data.model.headXml, def!);
    const { count, hidden } = this.#host.staves();
    let dropped = false;
    getVerovio()
      .then((tk) => {
        if (dropped) return;
        if (!loadSnippet(tk, mei))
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

  /** Run inside an `$effect`: colours the staves in `range` (1-based). */
  lightStaves(range: { start: number; end: number } | null) {
    void this.previewSvg;
    this.staffEls().forEach((g, i) => {
      const n = (this.drawn[i] ?? i) + 1;
      g.classList.toggle(
        "pointed",
        !!range && n >= range.start && n <= range.end,
      );
    });
  }

  placeStaffMarks() {
    const el = this.sheetEl;
    if (!el) return;
    const top = el.getBoundingClientRect().top - el.scrollTop;
    this.staffMarks = this.staffEls().map((g) => {
      const box = g.getBoundingClientRect();
      return (box.top + box.bottom) / 2 - top;
    });
  }

  /** Run inside an `$effect`: places the staff numbers after every render and
      resize of the sheet. */
  observeSheet() {
    void this.previewSvg;
    void this.previewSize;
    const el = this.sheetEl;
    if (!el) return;
    // Level with the source it moves with it (previewSize), not by its own
    // scrolling.
    if (this.levelled) el.scrollTop = 0;
    const place = () => this.placeStaffMarks();
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    const svg = el.querySelector("svg");
    if (svg) observer.observe(svg);
    return () => observer.disconnect();
  }

  // The place (0-based) of the staff at a height: a staff's target is the band
  // of the preview's full width nearest its middle.
  staffAt(y: number): number | null {
    let best: number | null = null;
    let distance = Infinity;
    this.staffEls().forEach((g, i) => {
      const box = g.getBoundingClientRect();
      const d = Math.abs(y - (box.top + box.bottom) / 2);
      if (d < distance) {
        distance = d;
        best = this.drawn[i] ?? i;
      }
    });
    return best;
  }

  /** The staff at a place in the viewport and which of its fields stands there;
      null field for the music. */
  fieldAt(
    x: number,
    y: number,
  ): {
    staff: number;
    field: StaffField | null;
  } | null {
    const staff = this.staffAt(y);
    const g = this.staffEls()[this.drawn.indexOf(staff ?? -1)];
    const line = [...(g?.children ?? [])].find((c) => c.tagName === "path");
    if (staff === null || !line) return null;
    // The first of a kind is the one at the staff's opening.
    const box = (kind: string) =>
      g.querySelector(kind)?.getBoundingClientRect();
    return {
      staff,
      field: fieldAt(x, line.getBoundingClientRect().left, {
        clef: box(".clef"),
        key: box(".keySig"),
        meter: box(".meterSig"),
      }),
    };
  }

  /** Attached to the row of staff `i`: scrolls to it when the staff is picked
      in the preview. */
  rowOf = (i: number) => (row: HTMLElement) => {
    if (this.pickedStaff === i) row.scrollIntoView({ block: "nearest" });
  };

  /** The handlers that make a row point at staff `i`; a staff picked in the
      preview gives way to the row that takes the focus. A row reached with Tab
      or by a click into a text field comes wholly into view. */
  pointAt = (i: number) => ({
    onmouseenter: () => (this.hoveredStaff = i),
    onmouseleave: () => (this.hoveredStaff = null),
    onfocusin: () => {
      this.focusedStaff = i;
      if (this.pickedStaff !== null) this.pickedStaff = i;
    },
    onfocusout: (e: FocusEvent) => {
      const row = e.currentTarget as HTMLElement;
      if (!row.contains(e.relatedTarget as Node | null))
        this.focusedStaff = null;
    },
    onkeyup: (e: KeyboardEvent) => {
      if (e.key === "Tab") showRow(e);
    },
    onclick: (e: MouseEvent) => {
      if (e.target instanceof HTMLInputElement) showRow(e);
    },
  });
}
